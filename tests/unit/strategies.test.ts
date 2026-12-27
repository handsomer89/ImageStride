import { strict as assert } from 'node:assert'
import test from 'node:test'
import { manifest, resolveIds } from '../../desktop/models/manifest.cjs'
import {
  cleanPreferences,
  preferenceModels,
  presetPreferences,
  resolveChoice,
  strategies,
} from '../../src/core/strategies.ts'
import { detailFor, scaledDetail } from '../../src/engine/masks/detail.ts'
import { validRequest } from '../../desktop/ai/client.cjs'
import type { ModelId } from '../../src/platform/modelTypes.ts'

const quality = presetPreferences()
const light = presetPreferences(true)
const all = () => true
const none = () => false
const only =
  (...ids: ModelId[]) =>
  (id: ModelId) =>
    ids.includes(id)

test('each feature has explicit independent default and speed choices with complete dependencies', () => {
  assert.equal(new Set(strategies.map((s) => s.name)).size, strategies.length)
  for (const f of strategies) {
    assert.equal(quality[f.name], f.choices[0].id)
    assert.equal(f.choices.length, new Set(f.choices.map((c) => c.id)).size)
    assert.ok(f.choices.some((c) => c.id === light[f.name]))
    for (const c of f.choices) {
      assert.deepEqual(new Set(resolveIds(c.requires)), new Set(c.requires))
      const changed = { ...quality, [f.name]: c.id }
      assert.equal(resolveChoice(f.name, changed, all).active, c)
      assert.deepEqual(cleanPreferences(changed), changed)
    }
  }
  assert.equal(quality.noise, 'drunet')
  assert.equal(quality.upscale, 'detail')
  assert.equal(quality.depth, 'depth-full')
  assert.equal(quality.texture, 'frequency')
  const recommended = preferenceModels(quality)
  assert.equal(recommended.length, new Set(recommended).size)
  assert.deepEqual(new Set(resolveIds(recommended)), new Set(recommended))
  assert.ok(recommended.includes('sface'))
  assert.ok(!preferenceModels(light).includes('sface'))
  // Click selection is a single opt-in model, separate from the switchable strategies.
  const assigned = new Set(strategies.flatMap((f) => f.choices.flatMap((c) => c.requires)))
  const standalone = manifest.filter((m) => !assigned.has(m.id)).map((m) => m.id)
  assert.deepEqual(standalone, ['sam-encoder', 'sam-decoder'])
  for (const ids of [recommended, preferenceModels(light)]) {
    assert.ok(!ids.some((id) => standalone.includes(id)))
  }
})
test('prefer the stored choice, fall back only within its feature and resume it when the download completes', () => {
  assert.equal(resolveChoice('faces', quality, only('face')).active?.id, 'base')
  assert.equal(resolveChoice('faces', quality, only('yunet')).active, undefined)
  assert.equal(resolveChoice('pose', quality, only('pose-lite')).active?.id, 'lite')
  assert.equal(resolveChoice('noise', quality, none).active?.id, 'manual')
  assert.equal(resolveChoice('upscale', quality, none).active?.id, 'bicubic')
  assert.equal(resolveChoice('noise', quality, only('denoise')).active?.id, 'denoise')
  assert.equal(resolveChoice('noise', quality, only('denoise')).selected.id, 'drunet')
  assert.equal(resolveChoice('noise', quality, all).active?.id, 'drunet')
  assert.equal(resolveChoice('noise', light, all).active?.id, 'manual')
  assert.equal(resolveChoice('depth', quality, only('depth')).active?.id, 'depth')
  assert.equal(resolveChoice('upscale', quality, only('quick')).active?.id, 'quick')
  assert.equal(resolveChoice('cutout', quality, only('segment')).active?.id, 'semantic')
  assert.deepEqual(resolveChoice('repair', quality, only('abpn')).missing, ['face'])
  assert.deepEqual(cleanPreferences(null), quality)
  assert.deepEqual(
    cleanPreferences(JSON.parse('{"noise":"quick","url":"arbitrary","__proto__":{"depth":"x"}}')),
    quality,
  )
  assert.throws(() => resolveChoice('__proto__', quality, all))
})
test('model preferences survive preset intensity scaling and retain compatibility with 0.4', () => {
  assert.deepEqual(detailFor('detail'), { strength: 65 })
  assert.deepEqual(detailFor('bicubic'), { strength: 0, model: 'bicubic' })
  const quick = detailFor('quick')
  assert.equal(quick.strength, 35)
  const scaled = scaledDetail(quick, 50)
  assert.equal(scaled.model, 'quick')
  assert.equal(scaled.strength, 18)
})
test('the inference bridge cannot substitute another task, a file path or an unlisted model', () => {
  const base = {
    width: 112,
    height: 112,
    rgba: new Uint8ClampedArray(112 * 112 * 4),
    strength: 65,
    gpu: true,
  }
  for (const [task, allowed] of Object.entries({
    identity: ['sface'],
    depth: ['depth-full', 'depth'],
    detail: ['quick', 'detail'],
    denoise: ['denoise', 'drunet'],
    faces: ['yunet'],
  })) {
    for (const variant of [
      ...manifest.map((m) => m.id),
      '../model.onnx',
      'https://example.com/w',
      'constructor',
      0,
      null,
    ])
      assert.equal(
        validRequest({ ...base, task, variant }),
        allowed.includes(variant),
        task + ' → ' + variant,
      )
  }
  for (const rect of [
    { x: -1, y: 0, w: 4, h: 4 },
    { x: 0, y: 0, w: 113, h: 1 },
    { x: 1, y: 1, w: 1, h: 0 },
    { x: 0.5, y: 1, w: 1, h: 1 },
  ]) {
    assert.ok(!validRequest({ ...base, task: 'denoise', rect }))
  }
})
