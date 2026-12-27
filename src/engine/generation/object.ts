import type { ObjectPoint } from '../masks/objectSelection.ts'
import { sampleMap, unpack, type Raster } from '../masks/raster.ts'
import type { Mask } from './selection.ts'

export const pointLimit = 24
export type PointTool = 'point-add' | 'point-remove'
export function isPointTool(tool: string | null): tool is PointTool {
  return tool === 'point-add' || tool === 'point-remove'
}

export type ObjectMark = {
  mode: 'object'
  points: readonly ObjectPoint[]
  raster: Raster | null
  // In a background replacement the mask describes what will be replaced.
  // A positive SAM point identifies foreground to keep out of that mask.
  protect?: true
}

export function checkObject(raster: Raster) {
  if (raster.planes !== 1 || !raster.w || !raster.h || Math.max(raster.w, raster.h) > 1024)
    throw Error('点选物件返回的选区尺寸无效')
  // unpack() caches by object identity. Validate a temporary key so that
  // undo retains only the original compressed raster, not every full mask.
  if (!unpack({ ...raster }).some((v) => v >= 128)) throw Error('没有选到物件，请点在物件内部')
}

function combineObject(mask: Mask, raster: Raster, protect: boolean) {
  const { width, height, alpha } = mask
  const at = sampleMap(unpack({ ...raster }), raster.w, raster.h, width, height)
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i++) {
      const v = at(x, y)
      if (v <= 5) continue
      const cover = v >= 250 ? 255 : Math.round(v)
      // Model the union of protected foregrounds. Applying the same soft
      // prediction again must not erode translucent edges a second time.
      alpha[i] = protect ? Math.min(alpha[i], 255 - cover) : Math.max(alpha[i], cover)
    }
}

export function includeObject(mask: Mask, raster: Raster) {
  combineObject(mask, raster, false)
}

export function protectObject(mask: Mask, raster: Raster) {
  combineObject(mask, raster, true)
}

type Hint = readonly ObjectPoint[]
type Frame = { points: Hint }
type Hooks = {
  detect: (points: Hint, signal: AbortSignal) => Promise<Raster>
  pending: (points?: Hint) => void
  accept: (mark: ObjectMark) => void
  fail: (error: unknown) => void
}

// One decoder call at a time. Each accepted click remains individually
// undoable. Unsent hints use the previous click's complete, immutable list.
// A quick undo only retires the pending hint. The ongoing image encoding
// may still populate its cache for the user's next click.
export function createObjectQueue({ detect, pending, accept, fail }: Hooks) {
  let waiting: Frame[] = []
  let active: AbortController | undefined
  function state() {
    pending(waiting.at(-1)?.points)
  }
  async function run() {
    if (active || !waiting.length) return
    const item = waiting[0]
    const controller = new AbortController()
    active = controller
    try {
      const raster = await detect(item.points, controller.signal)
      if (active !== controller || waiting[0] !== item) return
      checkObject(raster)
      waiting.shift()
      accept({ mode: 'object', points: item.points, raster })
      state()
    } catch (e) {
      if (active !== controller || waiting[0] !== item) return
      // Later predictions depend on the failed point. Preserve the last
      // committed selection and let the user continue with any other tool.
      waiting = []
      state()
      fail(e)
    } finally {
      if (active === controller) {
        active = undefined
        void run()
      }
    }
  }
  return {
    get busy() {
      return waiting.length > 0
    },
    add(previous: Hint, point: ObjectPoint, room: number) {
      const points = waiting.at(-1)?.points ?? previous
      if (waiting.length >= room) throw Error('选区操作已达上限，请撤销或还原选区。')
      if (
        ![point.x, point.y].every((n) => Number.isFinite(n) && n >= 0 && n <= 1) ||
        typeof point.positive !== 'boolean'
      )
        throw Error('请在照片内点击物件。')
      if (!points.length && !point.positive) throw Error('请先在物件内部加一个点。')
      if (points.length >= pointLimit) throw Error('已用完 24 个点。可用画笔补选、擦除或重新点选。')
      const last = points.at(-1)
      if (last && last.positive === point.positive && last.x === point.x && last.y === point.y) return false
      waiting.push({ points: [...points, { ...point }] })
      state()
      void run()
      return true
    },
    undo() {
      if (!waiting.length) return false
      waiting.pop()
      state()
      return true
    },
    cancel() {
      waiting = []
      state()
    },
    // Called when the photo, mode or dialog disappears. No state callbacks
    // are allowed after this point, even for non-abortable providers.
    release() {
      waiting = []
      const old = active
      active = undefined
      old?.abort()
    },
  }
}
