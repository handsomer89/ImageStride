import type { Edit } from '../../core/model.ts'
import { developDefaults, hasMicro, hasNoise, type DevelopSettings } from '../develop/settings.ts'
import { developBlock, developMargin, developPrecision, type TileScratch } from './noise.ts'
import type { LinearSurface } from './surface.ts'

export type TileJob = { input: LinearSurface; settings: DevelopSettings }

export function runTile({ input, settings }: TileJob, scratch: TileScratch) {
  return developPrecision(input, settings, Math.max(input.width, input.height), scratch).data
}

// Only the export / original-inspection worker enters this path. Two lanes
// process one tile each. The parent owns the source and one RGB16 destination,
// just as in serial development. No shared memory or cross-origin flags.
export async function parallelDevelop(
  input: LinearSurface, edit: Edit, cores: number, create: () => Worker,
) {
  const { width, height } = input
  const settings = edit.develop
  if (!(cores >= 4) || width * height < 3_500_000 || !settings || settings.neural ||
    !(hasNoise(settings) || hasMicro(settings) || settings.blotches)) return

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

  let next = 0, remaining = count
  const workers: Worker[] = []
  const timers: ReturnType<typeof setTimeout>[] = []
  // At most one transferred buffer per worker. On an error, including a
  // blocked child Worker, retire both and complete only missing tiles here.
  try {
    await new Promise<void>((resolve, reject) => {
      for (let lane = 0; lane < 2; lane++) {
        const worker = create()
        workers.push(worker)
        const fail = () => reject(Error('Tile worker failed'))
        worker.onerror = event => { event.preventDefault(); fail() }
        worker.onmessageerror = fail
        function send(pixels: Uint16Array) {
          if (next === count) return
          const { job, commit } = tile(next++, pixels)
          const expected = job.input.data.length
          worker.onmessage = ({ data: result }) => {
            clearTimeout(timers[lane])
            if (!(result instanceof Uint16Array) || result.length !== expected ||
              result.buffer.byteLength !== edge * edge * 6) return fail()
            try {
              commit(result)
              if (!--remaining) resolve()
              else send(new Uint16Array(result.buffer))
            } catch { fail() }
          }
          timers[lane] = setTimeout(fail, 15_000)
          worker.postMessage(job, [pixels.buffer])
        }
        send(buffer())
      }
    })
  } catch {
    // The immutable source and completion map are still authoritative.
  } finally {
    for (const id of timers) clearTimeout(id)
    for (const worker of workers) {
      worker.onmessage = worker.onmessageerror = worker.onerror = null
      worker.terminate()
    }
  }
  if (remaining) {
    const pixels = buffer(), scratch: TileScratch = {}
    for (let id = 0; id < count; id++) {
      if (completed[id]) continue
      const { job, commit } = tile(id, pixels)
      commit(runTile(job, scratch))
    }
  }
  // Camera variant, RAW tone and highlight roll-off are still pending.
  const { profile, recover, fbdd, model } = settings
  return { input: { ...input, data }, edit: { ...edit, develop: { ...developDefaults, profile, recover, fbdd, model } } }
}
