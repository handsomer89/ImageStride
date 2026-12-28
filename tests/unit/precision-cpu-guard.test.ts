import assert from 'node:assert/strict'
import test from 'node:test'
import { blank, type Edit } from '../../src/core/model.ts'
import { guardDefaults, reshape, type GuardEdit } from '../../src/engine/guard/index.ts'
import { pack } from '../../src/engine/masks/raster.ts'
import { valuesFor } from '../../src/engine/portrait/settings.ts'
import { renderCpu, unsupportedEdit } from '../../src/engine/precision/cpu.ts'
import type { LinearSurface } from '../../src/engine/precision/surface.ts'
import { mesh } from '../fixtures/portrait.ts'

const width = 256, height = 256
const at = (x: number, y: number) => 3 * (y * width + x)
const warps = [{ x: 38 / width, y: 162 / height, dx: 16 / width, dy: 0, r: 58 / width }]

function fixture() {
  const data = new Uint16Array(width * height * 3)
  const mask = new Uint8Array(width * height)
  const input = new ImageData(width, height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x
      const inside = x >= 38 && x < 218 && y >= 12 && y < 244
      const line = (x >= 30 && x < 33) || (y >= 157 && y < 160)
      const rgb = inside ? [210 + x % 8, 116 + y % 9, 50] : line ? [32, 49, 56] : [183, 196, 215]
      input.data.set([...rgb, 255], 4 * i)
      data.set(rgb.map((v, c) => v * 257 + 42 + c), 3 * i)
      if (inside) mask[i] = 255
    }
  }
  const frame: LinearSurface = { width, height, data, transfer: 'srgb', scale: 1 }
  const guard: GuardEdit = { ...guardDefaults, automatic: true, matte: pack(width, height, 1, mask) }
  return { frame, guard, input }
}

test('automatic guard holds the wall and reconstructs the hidden rail in original RGB16', () => {
  const { frame, guard } = fixture()
  const edit = { ...blank(), guard, warps }
  const out = renderCpu(frame, edit, 0, 11)
  const get = (data: Uint16Array, x: number, y: number) => data.slice(at(x, y), at(x, y) + 3)
  assert.deepEqual(get(out.data, 31, 162), get(frame.data, 31, 162))
  assert.deepEqual(get(out.data, 41, 158), get(frame.data, 24, 158))
  assert.deepEqual(get(out.data, 41, 162), get(frame.data, 24, 162))
  const free = renderCpu(frame, { ...edit, guard: undefined }, 0)
  assert.notDeepEqual(get(free.data, 31, 162), get(out.data, 31, 162))
  assert.deepEqual(renderCpu(frame, { ...edit, guard: { ...guard, manual: false } }, 0), free)
  const freeze = pack(1, 1, 1, Uint8Array.of(255))
  assert.deepEqual(renderCpu(frame, { ...edit, guard: { ...guard, freeze } }, 0).data, frame.data)
})

test('guarded portrait then guarded drag retains the unmoved plate and tracks the shifted outline', () => {
  const { frame, guard, input } = fixture()
  // Compare identical 8-bit inputs promoted to RGB16. Keep the first test's
  // sub-byte offsets out of the comparison at the classifier thresholds.
  for (let i = 0; i < frame.data.length; i++) frame.data[i] -= 42 + i % 3
  const original = frame.data.slice()
  const p = { values: { slimFace: 90, slimFaceRight: 90 }, people: {}, bodies: {}, manual: [],
    landmarks: { faces: [mesh()], bodies: [] } }
  const faces = [{ points: p.landmarks.faces[0], params: valuesFor(p, { face: 0 }) }]
  const coarse = pack(32, 32, 1, Uint8Array.from({ length: 1024 }, (_, i) =>
    i % 32 === 4 ? 104 : i % 32 > 4 && i % 32 < 27 ? 255 : 0))
  for (const settings of [guard, { ...guard, manual: false }, { ...guard, strength: 47, range: 22 },
    { ...guard, matte: coarse }]) {
    const edit: Edit = { ...blank(), portrait: p, guard: settings, warps }
    assert.equal(unsupportedEdit(edit), undefined)
    const out = renderCpu(frame, edit, 0, 7)
    assert.deepEqual(out, renderCpu(frame, edit, 0, 1))
    const legacy = reshape(input, faces, [], warps, settings)
    let changed = 0, max = 0
    for (let i = 0; i < out.data.length; i++) {
      const c = i % 3
      if (out.data[i] !== original[i]) changed++
      max = Math.max(max, Math.abs(out.data[i] / 257 - legacy.data[4 * Math.floor(i / 3) + c]))
    }
    assert.ok(changed > 100)
    assert.ok(max <= 1.01, 'legacy deviation ' + max)
    assert.deepEqual(frame.data, original)
  }
})

test('guarded foreground carries sub-byte variation through both warps', () => {
  const { frame, guard } = fixture()
  const middle = 127 * 257
  for (let i = 0; i < frame.data.length; i++) frame.data[i] = middle - 120 + (i % 241)
  const edit: Edit = {
    ...blank(), warps, guard,
    portrait: { values: { slimFace: 78 }, people: {}, bodies: {}, manual: [],
      landmarks: { faces: [mesh()], bodies: [] } },
  }
  const out = renderCpu(frame, edit, 0, 1)
  assert.deepEqual(out, renderCpu(frame, edit, 0, 64))
  const changed = new Set<number>()
  for (let i = 0; i < frame.data.length; i++) {
    if (frame.data[i] === out.data[i]) continue
    assert.equal(Math.round(out.data[i] / 257), 127)
    changed.add(out.data[i])
  }
  assert.ok(changed.size > 150, String(changed.size))
})

test('damaged, unknown and multichannel guard maps never produce an unprotected render', () => {
  const { frame, guard } = fixture()
  for (const bad of [{ ...guard, future: true }, { ...guard, freeze: pack(1, 1, 2, Uint8Array.of(0, 0)) }]) {
    assert.equal(unsupportedEdit({ ...blank(), guard: bad, warps }), 'guard')
  }
  const corrupt = { ...guard, matte: { ...guard.matte, payload: 'invalid!' } }
  assert.throws(() => renderCpu(frame, { ...blank(), guard: corrupt, warps }, 0))
})
