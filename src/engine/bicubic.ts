// One Catmull-Rom baseline for both the 2x review pane and full-resolution
// export. Each output stripe reads at most four rows of horizontal samples.
// Keep RGB premultiplied between passes to avoid darkening transparent edges.
export type Box = { x: number; y: number; w: number; h: number }
const clamp = (x: number, n: number) => Math.min(n - 1, Math.max(0, x))
export function cubicRows(input: ImageData, box: Box) {
  const { data, width, height } = input
  const stride = box.w * 8
  const rows = Array.from({ length: 4 }, () => new Float32Array(stride))
  const indices = [-1, -1, -1, -1]
  function row(index: number) {
    const y = clamp(index, height)
    const slot = y & 3
    const line = rows[slot]
    if (indices[slot] === y) return line
    indices[slot] = y
    for (let j = 0; j < 2 * box.w; j++) {
      const p = box.x + (j >> 1),
        d = j % 2 ? 1 : -1
      const a = 4 * (width * y + clamp(p - d, width)),
        b = 4 * (width * y + p)
      const c = 4 * (width * y + clamp(p + d, width)),
        e = 4 * (width * y + clamp(p + 2 * d, width))
      const wa = -9 * data[a + 3],
        wb = 111 * data[b + 3],
        wc = 29 * data[c + 3],
        we = -3 * data[e + 3]
      line[4 * j + 3] = (wa + wb + wc + we) / 128
      for (let k = 0; k < 3; k++)
        line[4 * j + k] = (wa * data[a + k] + wb * data[b + k] + wc * data[c + k] + we * data[e + k]) / 128
    }
    return line
  }
  return (out: ImageData, start: number) => {
    if (out.width !== 2 * box.w || start < 0 || out.height + start > 2 * box.h) throw Error('放大区域无效')
    for (let j = 0; j < out.height; j++) {
      const y = j + start,
        p = box.y + (y >> 1),
        d = y % 2 ? 1 : -1
      const a = row(p - d),
        b = row(p),
        c = row(p + d),
        e = row(p + 2 * d)
      const values = out.data
      for (let i = 0; i < stride; i += 4) {
        const alpha = -9 * a[i + 3] + 111 * b[i + 3] + 29 * c[i + 3] - 3 * e[i + 3]
        const offset = j * stride + i
        values[offset + 3] = alpha / 128
        if (values[offset + 3])
          for (let k = i; k < i + 3; k++)
            values[j * stride + k] = (-9 * a[k] + 111 * b[k] + 29 * c[k] - 3 * e[k]) / alpha
      }
    }
  }
}
export function classicCrop(source: HTMLCanvasElement, box: Box, output: HTMLCanvasElement) {
  const left = Math.max(0, box.x - 2),
    top = Math.max(0, box.y - 2)
  const right = Math.min(source.width, box.x + box.w + 2),
    bottom = Math.min(source.height, box.y + box.h + 2)
  const src = source.getContext('2d')!.getImageData(left, top, right - left, bottom - top)
  const tile = new ImageData(box.w * 2, box.h * 2)
  cubicRows(src, { ...box, x: box.x - left, y: box.y - top })(tile, 0)
  output.getContext('2d')!.putImageData(tile, 0, 0)
}
export async function classicResize(
  input: HTMLCanvasElement,
  signal: AbortSignal,
  progress?: (done: number, total: number) => void,
) {
  const { width: w, height: h } = input
  const output = document.createElement('canvas')
  output.width = w * 2
  output.height = h * 2
  const ctx = output.getContext('2d')!
  const paint = cubicRows(input.getContext('2d')!.getImageData(0, 0, w, h), { x: 0, y: 0, w, h })
  const size = 128
  let last = performance.now()
  for (let y = 0; y < h * 2; y += size) {
    signal.throwIfAborted()
    const rows = ctx.createImageData(2 * w, Math.min(size, h * 2 - y))
    paint(rows, y)
    ctx.putImageData(rows, 0, y)
    progress?.(y + rows.height, h * 2)
    if (performance.now() - last > 24) {
      await new Promise((resolve) => setTimeout(resolve, 0))
      last = performance.now()
    }
  }
  signal.throwIfAborted()
  return output
}
