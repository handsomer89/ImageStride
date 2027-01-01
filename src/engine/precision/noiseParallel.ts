import type { Edit } from '../../core/model.ts'
import { afterDetails, hasDetails, type DevelopSettings } from '../develop/settings.ts'
import { developBlock, developMargin, developPrecision, type TileScratch } from './noise.ts'
import type { LinearSurface } from './surface.ts'

export type TileJob = { input: LinearSurface; settings: DevelopSettings }

export function runTile({ input, settings }: TileJob, scratch: TileScratch) {
  return developPrecision(input, settings, Math.max(input.width, input.height), scratch).data
}

// Give each worker at least two blocks, leaving CPU time for interaction.
// Each owns just one transferable RGB16 tile and its reusable scratch.
export async function parallelDevelop(
  input: LinearSurface, edit: Edit, cores: number, create: () => Worker,
) {
  const { width, height } = input
  const settings = edit.develop
  const lanes = Math.min(4, Math.floor(cores / 2), Math.floor(width * height / (2 * developBlock ** 2)))
  if (!(lanes >= 2) || !settings || settings.neural || !hasDetails(settings)) return

  const margin = developMargin(settings)
  const edge = developBlock + 2 * margin
  if (!Number.isSafeInteger(edge) || edge < developBlock || edge > 640) return
  const filters = settings
  const columns = Math.ceil(width / developBlock)
  const count = columns * Math.ceil(height / developBlock)
  const completed = new Uint8Array(count)
  const data = new Uint16Array(input.data.length)
  const buffer = () => new Uint16Array(edge * edge * 3)
  function tile(id: number, pixels: Uint16Array) {
    const x = (id % columns) * developBlock, y = Math.floor(id / columns) * developBlock
    const left = Math.max(0, x - margin), top = Math.max(0, y - margin)
    const w = Math.min(width, x + developBlock + margin) - left
    const h = Math.min(height, y + developBlock + margin) - top
    for (let row = 0; row < h; row++) {
      const i = 3 * ((row + top) * width + left)
      pixels.set(input.data.subarray(i, i + w * 3), row * w * 3)
    }
    const job: TileJob = { input: { ...input, data: pixels.subarray(0, w * h * 3), width: w, height: h }, settings: filters }
    function commit(result: Uint16Array) {
      const length = Math.min(width - x, developBlock) * 3
      for (let row = y; row < Math.min(height, y + developBlock); row++) {
        const i = 3 * ((row - top) * w + x - left)
        data.set(result.subarray(i, i + length), 3 * (row * width + x))
      }
      completed[id] = 1
    }
    return { job, commit }
  }

  let next = 0
  async function processTiles() {
    const worker = create()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      let pixels = buffer()
      while (next < count) {
        const { job, commit } = tile(next++, pixels)
        const expected = job.input.data.length
        const result = await new Promise<Uint16Array>((resolve, reject) => {
          const fail = () => reject(Error('Tile worker failed'))
          worker.onerror = event => { event.preventDefault(); fail() }
          worker.onmessageerror = fail
          worker.onmessage = event => resolve(event.data)
          timer = setTimeout(fail, 15_000)
          worker.postMessage(job, [pixels.buffer])
        })
        clearTimeout(timer)
        if (!(result instanceof Uint16Array) || result.length !== expected ||
          result.buffer.byteLength !== edge * edge * 6) return
        commit(result)
        pixels = new Uint16Array(result.buffer as ArrayBuffer)
      }
    } finally {
      clearTimeout(timer)
      worker.terminate()
    }
  }
  // A blocked or failed child loses at most its current tile. Finish any
  // missing tiles from the immutable source, never from partial results.
  await Promise.allSettled(Array.from({ length: lanes }, processTiles))
  if (completed.includes(0)) {
    const pixels = buffer(), scratch: TileScratch = {}
    for (let id = 0; id < count; id++) {
      if (completed[id]) continue
      const { job, commit } = tile(id, pixels)
      commit(runTile(job, scratch))
    }
  }
  return { input: { ...input, data }, edit: { ...edit, develop: afterDetails(settings) } }
}
