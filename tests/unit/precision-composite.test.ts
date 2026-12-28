import assert from 'node:assert/strict'
import test from 'node:test'
import { blank, type Edit } from '../../src/core/model.ts'
import { blendLayer } from '../../src/engine/precision/composite.ts'
import { renderCpu, unsupportedEdit } from '../../src/engine/precision/cpu.ts'
import { renderPrecision } from '../../src/engine/precision/pipeline.ts'
import { developDefaults } from '../../src/engine/develop/settings.ts'
import { createLayer } from '../../src/engine/layers.ts'
import { lightingPreset } from '../../src/engine/lighting/settings.ts'
import type { LinearSurface } from '../../src/engine/precision/surface.ts'

function ramp(): LinearSurface {
  return { width: 257, height: 96, scale: 1, transfer: 'srgb',
    data: Uint16Array.from({ length: 257 * 96 * 3 }, (_, i) => (i * 11 + 1741) % 65536) }
}

test('all ten layer modes blend only covered RGB16 samples including sub-byte detail', () => {
  const layer = createLayer('text')
  for (const blend of ['source-over', 'multiply', 'screen', 'overlay', 'soft-light', 'hard-light',
    'darken', 'lighten', 'difference', 'luminosity'] as const) {
    const edit = { ...blank(), layers: [{ ...layer, blend }] }
    assert.equal(unsupportedEdit(edit), undefined)
    assert.throws(() => renderCpu(ramp(), edit, 0), /layers/)
    const data = Uint16Array.of(1, 2, 3, 10101, 26899, 57013, 65534, 121, 8675)
    const patch = { width: 2, height: 1, data: Uint8ClampedArray.of(255, 1, 1, 0, 250, 106, 13, 127) } as ImageData
    blendLayer({ width: 3, height: 1, data }, { x: 0, y: 0, blend, patch })
    assert.deepEqual([...data.slice(0, 3), ...data.slice(6)], [1, 2, 3, 65534, 121, 8675])
    assert.notDeepEqual([...data.slice(3, 6)], [10101, 26899, 57013])
    assert.ok(data.slice(3, 6).some(v => v % 257))
    if (blend === 'source-over') assert.equal(data[3], Math.round(10101 + (250 * 257 - 10101) * 127 / 255))
  }
})

test('stamp, spot and healing preserve full donor precision, including after warp and between strips', () => {
  const input = ramp(), original = input.data.slice()
  const edit = blank()
  edit.healing = [{ mode: 'clone', points: [{ x: .5, y: .5 }], source: { x: .5 - 31 / 257, y: .5 },
    radius: .1, feather: .2, opacity: 1 }]
  const copy = renderCpu(input, edit, 0, 1)
  const i = (48 * 257 + 128) * 3
  assert.deepEqual(copy.data.slice(i, i + 3), original.slice(i - 93, i - 90))
  assert.deepEqual(copy.data.slice(0, 1024), original.slice(0, 1024))
  edit.spots = [{ x: .22, y: .25, r: .05 }]
  edit.healing.push({ ...edit.healing[0], mode: 'remove', source: null, points: [{ x: .8, y: .5 }] })
  const stationary = renderCpu(input, edit, 0)
  assert.notDeepEqual(stationary.data, copy.data)
  edit.warps.push({ x: .35, y: .5, dx: .1, dy: .04, r: .115 })
  const repaired = renderCpu(input, edit, 0)
  assert.notDeepEqual(repaired.data, stationary.data)
  assert.notDeepEqual(repaired.data, copy.data)
  assert.deepEqual(repaired.data.slice(0, 1024), original.slice(0, 1024))
  assert.deepEqual(input.data, original)
  assert.deepEqual(renderCpu(input, edit, 127, 1), renderCpu(input, edit, 127, 17))
})

test('combined development, grain, lighting, orientation, healing, crop and resize select complete CPU replay', async () => {
  const input = ramp()
  const edit: Edit = { ...blank(), rotation: 1, mirror: true,
    develop: { ...developDefaults, colorNoise: 35, amount: 23 },
    lighting: lightingPreset('fill'), crop: { x: .1, y: .1, w: .75, h: .7 },
    spots: [{ x: .5, y: .5, r: .12 }] }
  edit.values.grain = 4
  const reference = renderCpu(input, edit, 125, 1)
  const { image, backend } = await renderPrecision(input, edit, 125)
  assert.equal(backend.kind, 'cpu')
  assert.deepEqual(reference, image)
  for (const step of [{ spots: [] }, { lighting: undefined }, { develop: undefined }]) {
    assert.notDeepEqual(renderCpu(input, { ...edit, ...step }, 125, 7).data, image.data)
  }
})
