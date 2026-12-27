import { tileGrid } from './grid.mjs'
import { invalidateNoise, readPreview } from './preview.mjs'

// End at a tile's last output pixel. The next packet then needs only one
// repeated tile to reproduce the cross-fade, including the same float sums.
// At most 7 tiles per axis: 512 + 6 * 384 = 2816 (compact: 1920).
function spans({ segments }) {
  const result = []
  let start = 0
  for (let i = 0; ; i += 6) {
    const final = i + 7 >= segments.length
    // A non-final span includes the leading 64 pixels of the seventh tile.
    const last = final ? segments.at(-1) : segments[i + 5]
    const end = last.origin + last.end
    result.push({ start, size: end - start })
    if (final) return result
    start = end
  }
}

export function exportWindows(width, height, compact) {
  const axes = tileGrid(width, height, undefined, compact)
  const columns = spans(axes.xs)
  const windows = []
  for (const row of spans(axes.ys)) {
    for (const col of columns) {
      const rect = { x: col.start, y: row.start, w: col.size, h: row.size }
      const { box, xs, ys } = tileGrid(width, height, rect, compact)
      windows.push({ rect, box, tiles: xs.segments.length * ys.segments.length })
    }
  }
  return windows
}

// Commit each row only after the last packet that samples its ORIGINAL
// pixels has been read. Account for the actual reflected footprint rather
// than guessing a fixed margin at the bottom/right edges. The next column
// can consume the current result directly. Across rows copy only the short
// overlap, so a small pending strip never retains an entire backing buffer.
function scheduleWrite(context, windows, pending, index, output) {
  const { x, y, w, h } = windows[index].rect
  let rows = h
  for (let j = windows.length - 1; j > index && rows; j--) {
    const { box } = windows[j]
    if (box.x >= x + w || box.x + box.w <= x || box.y >= y + rows || box.y + box.h <= y) continue
    const from = Math.max(0, box.y - y)
    let image = output
    if (from) {
      image = context.createImageData(w, rows - from)
      image.data.set(output.data.subarray(from * w * 4, rows * w * 4))
    }
    pending[j].push({ image, x, y: y + from, rows: rows - from })
    rows = from
  }
  if (rows) context.putImageData(output, x, y, 0, 0, w, rows)
}

// The caller owns this disposable decode. Never pass the editor's cached
// preview here. A cancelled or failed export discards the private canvas.
export async function streamDenoise(canvas, model, compact, runPacket, { signal, progress } = {}) {
  signal?.throwIfAborted()
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw Error('降噪原片无法读取')
  const windows = exportWindows(canvas.width, canvas.height, compact)
  const pending = windows.map(() => [])
  const total = windows.reduce((sum, job) => sum + job.tiles, 0)
  let completed = 0
  let reported = 0
  function report(done) {
    if (!progress || signal?.aborted || done <= reported) return
    reported = done
    progress(done, total)
  }
  try {
    for (const [index, { rect, tiles }] of windows.entries()) {
      const packet = readPreview(canvas, rect, model, compact, signal)
      signal?.throwIfAborted()
      for (const { image, x, y, rows } of pending[index])
        context.putImageData(image, x, y, 0, 0, image.width, rows)
      pending[index].length = 0
      const start = completed
      const tick = (done) => {
        // A DirectML retry on CPU may restart at tile one. Commit completion
        // only after the output has been validated and written successfully.
        if (done < tiles) report(start + done)
      }
      const output = await runPacket(packet, rect, progress && tick)
      signal?.throwIfAborted()
      if (output.width !== rect.w || output.height !== rect.h || output.data.length !== rect.w * rect.h * 4)
        throw Error('AI 降噪输出尺寸错误')
      scheduleWrite(context, windows, pending, index, output)
      completed += tiles
      report(completed)
      signal?.throwIfAborted()
    }
  } finally {
    invalidateNoise(canvas)
  }
}
