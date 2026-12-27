import { replayStroke, type Area } from './replay.ts'
import { validHealing, type HealingStroke } from './stroke.ts'

type UndoTile = { length: number; area?: Area; data?: Uint8ClampedArray }
export type HealingFrame = {
  raw: ImageData
  before: ImageData
  result: ImageData
  version: number
  dirty?: Area
}
function copy(image: ImageData) {
  const out = new ImageData(image.width, image.height)
  out.data.set(image.data)
  return out
}
function rows(
  src: Uint8ClampedArray,
  from: number,
  readStride: number,
  dst: Uint8ClampedArray,
  to: number,
  writeStride: number,
  rect: Area,
) {
  const width = rect.w * 4
  for (let y = 0; y < rect.h; y++) {
    dst.set(src.subarray(from, from + width), to)
    from += readStride
    to += writeStride
  }
}
function merge(a?: Area, b?: Area): Area | undefined {
  if (!a || !b) return a ?? b
  const x = Math.min(a.x, b.x),
    y = Math.min(a.y, b.y)
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y }
}
function same(a: HealingStroke[], b: HealingStroke[], length: number) {
  for (let i = 0; i < length; i++) if (a[i] !== b[i]) return false
  return true
}

// A short-lived, dialog-only renderer. The two working buffers are reused
// across edits. A frame is valid until the next update, not a history entry.
// Export always starts at the original and uses the same replayStroke function.
export function createHealingPreview(
  raw: ImageData,
  initial: HealingStroke[] = [],
  budget = 16 * 1024 * 1024,
) {
  const stride = 4 * raw.width
  const start = (r: Area) => r.y * stride + 4 * r.x
  let active: HealingStroke[] = []
  let frame: HealingFrame = { raw, before: raw, result: raw, version: 0 }
  let before = raw,
    result = raw
  let last: Area | undefined
  const journal: UndoTile[] = []
  let used = 0

  function reset() {
    before = result = raw
    last = undefined
    journal.length = 0
    used = 0
  }
  function sync(from: ImageData, to: ImageData, area?: Area) {
    if (area) rows(from.data, start(area), stride, to.data, start(area), stride, area)
  }
  function keepPrevious(length: number) {
    const bytes = last && length > 1 ? last.w * last.h * 4 : 0
    while (journal.length && (used + bytes > budget || journal.length >= 80))
      used -= journal.shift()!.data?.byteLength ?? 0
    if (bytes > budget) return
    const tile: UndoTile = { length, area: last }
    if (bytes && last) {
      tile.data = new Uint8ClampedArray(bytes)
      rows(before.data, start(last), stride, tile.data, 0, last.w * 4, last)
      used += bytes
    }
    journal.push(tile)
  }
  function append(stroke: HealingStroke, length: number) {
    if (!length) result = copy(raw)
    else {
      keepPrevious(length)
      if (before === raw) before = copy(raw)
      sync(result, before, last)
    }
    last = replayStroke(result, stroke)
  }
  function rollback(length: number) {
    const tile = journal.at(-1)
    if (!tile || tile.length !== length) return false
    journal.pop()
    sync(before, result, last)
    if (length === 1) sync(raw, before, tile.area)
    else if (tile.data && tile.area) {
      used -= tile.data.byteLength
      rows(tile.data, 0, tile.area.w * 4, before.data, start(tile.area), stride, tile.area)
    }
    last = tile.area
    return true
  }
  function update(next: HealingStroke[]) {
    if (!validHealing(next)) next = []
    const n = active.length,
      m = next.length,
      oldArea = last
    let dirty: Area | undefined
    if (n === m && same(active, next, n)) return frame
    if (!m) reset()
    else if (m === n + 1 && same(active, next, n)) {
      append(next[n], n)
      dirty = last
    } else if (m === n && same(active, next, n - 1)) {
      const old = last
      sync(before, result, old)
      last = replayStroke(result, next[m - 1])
      dirty = merge(old, last)
    } else if (m === n - 1 && same(active, next, m) && rollback(m)) {
      // The preceding stroke is already visible in the old 'before' buffer.
      dirty = oldArea
    } else {
      // Reopen, clear/undo or a patch larger than the cache budget.
      reset()
      for (let i = 0; i < m; i++) append(next[i], i)
    }
    active = next.slice()
    frame = { raw, before, result, version: frame.version + 1, dirty }
    return frame
  }
  update(initial)
  return { current: () => frame, update }
}
