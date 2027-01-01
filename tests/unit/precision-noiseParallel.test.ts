import assert from 'node:assert/strict'
import test from 'node:test'
import { blank } from '../../src/core/model.ts'
import { developDefaults } from '../../src/engine/develop/settings.ts'
import { developPrecision, type TileScratch } from '../../src/engine/precision/noise.ts'
import { parallelDevelop, runTile, type TileJob } from '../../src/engine/precision/noiseParallel.ts'
import type { LinearSurface } from '../../src/engine/precision/surface.ts'

const edit = { ...blank(), develop: { ...developDefaults, luminance: 78, colorNoise: 83, colorSmoothness: 100,
  blotches: 64, texture: 25, brightDetail: 65, amount: 32, profile: { kind: 'portrait' as const, amount: 77 },
  fbdd: 1, recover: true as const } }

function image(width = 2433, height = 1451): LinearSurface {
  const data = new Uint16Array(3 * width * height)
  for (let i = 0; i < data.length; i++)
    data[i] = ((Math.imul(i, 97831) >>> 7) & 511) + Math.floor(62876 * (Math.floor(i / 3) % width) / width)
  return { width, height, data, scale: 2, protect: true }
}

test('small frames, fewer than four cores, absent filters and unconsumed AI stay on the original route', async () => {
  const unexpected = () => { throw Error('unexpected dispatch') }
  const source = image()
  assert.equal(await parallelDevelop(image(1023, 1024), edit, 12, unexpected), undefined)
  assert.equal(await parallelDevelop(source, edit, 3, unexpected), undefined)
  assert.equal(await parallelDevelop(source, blank(), 12, unexpected), undefined)
  const ai = { ...edit, develop: { ...edit.develop, neural: 32 } }
  assert.equal(await parallelDevelop(source, ai, 12, unexpected), undefined)
})

// The Node test substitutes only the event queue. Transfer ownership and
// the pixel filters on both sides use the production path.
test('two bounded tile buffers match serial development at every sample and release after a partial failure', async () => {
  const source = image()
  const original = source.data.slice()
  const expected = developPrecision(source, edit.develop)
  for (const failAfter of [Infinity, 3]) {
    let started = 0, stopped = 0, completed = 0, active = 0, peak = 0, maxBytes = 0
    function create() {
      started++
      const scratch: TileScratch = {}
      const worker = {
        onmessage: null as null | ((event: { data: Uint16Array }) => void),
        postMessage(message: TileJob, transfer: ArrayBuffer[]) {
          peak = Math.max(peak, ++active)
          maxBytes = Math.max(maxBytes, transfer[0].byteLength)
          const packet = structuredClone(message, { transfer })
          setImmediate(() => {
            active--
            if (!worker.onmessage) return
            const result = ++completed > failAfter ? new Uint16Array(0) : runTile(packet, scratch)
            worker.onmessage({ data: structuredClone(result, { transfer: [result.buffer] }) })
          })
        },
        terminate() { stopped++ },
      }
      return worker as unknown as Worker
    }
    const output = await parallelDevelop(source, edit, 4, create)
    assert.ok(output)
    assert.deepEqual([started, stopped, peak], [2, 2, 2])
    assert.ok(maxBytes < 2 * 1024 * 1024)
    assert.equal(completed, failAfter === Infinity ? 15 : 5)
    assert.deepEqual(output.input, expected)
    assert.deepEqual(source.data, original)
    assert.deepEqual(output.edit.develop.profile, edit.develop.profile)
    assert.equal(output.edit.develop.recover, true)
    assert.equal(output.edit.develop.fbdd, 1)
    assert.equal(output.edit.develop.amount, 0)
    assert.equal(output.edit.develop.luminance, 0)
    assert.equal(output.edit.develop.blotches, undefined)
  }
})
