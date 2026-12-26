import assert from 'node:assert/strict'
import test from 'node:test'
import type { Preset } from '../../src/core/model.ts'
import { developDefaults } from '../../src/engine/develop/settings.ts'
import { defaultRegion } from '../../src/engine/masks/semantic.ts'
import { missingModelNotes } from '../../src/features/presets/modelNotes.ts'

const base: Preset = { name: '测试', values: {} }
test('预设中的 AI 降噪缺失时只提示所选网络会自动回退，包含经典调整并不要求额外选择', () => {
  for (const model of ['drunet', 'denoise'] as const) {
    const p: Preset = { ...base, develop: { ...developDefaults, neural: 40, model } }
    const notes = missingModelNotes(p, [model])
    assert.match(notes.short, /经典降噪/)
    assert.match(notes.details, /AI 降噪自动改用经典降噪/)
    assert.doesNotMatch(notes.details, /跳过|选区|祛瑕/)
    assert.doesNotMatch(missingModelNotes(p, ['face']).details, /降噪/)
  }
})

test('仅混合祛瑕允许经典修补，纯 AI 和缺少人像定位需区分', () => {
  const hybrid: Preset = { ...base, portrait: { acne: 26 }, repair: { mode: 'hybrid', protect: true } }
  const fallback = missingModelNotes(hybrid, ['abpn', 'face'])
  assert.match(fallback.short, /混合祛瑕/)
  assert.match(fallback.details, /已定位的人脸/)
  assert.match(fallback.details, /无法计算的步骤会跳过/)
  const pure = missingModelNotes({ ...hybrid, repair: { mode: 'neural', protect: true } }, ['abpn'])
  assert.doesNotMatch(pure.details, /经典/)
  assert.match(pure.details, /跳过/)
  assert.doesNotMatch(missingModelNotes({ ...hybrid, portrait: { acne: 0 } }, ['abpn']).short, /经典/)
})

test('提示仅针对本张能复用选区的效果，可与经典降噪和混合祛瑕并存', () => {
  const p: Preset = {
    ...base,
    portrait: { spots: 15 },
    repair: { mode: 'hybrid', protect: true },
    develop: { ...developDefaults, neural: 38 },
    garment: { wrinkles: 42 },
  }
  const fallback = missingModelNotes(p, ['denoise', 'abpn', 'segment'])
  assert.match(fallback.details, /经典降噪.+混合祛瑕.+可复用本张/)
  assert.match(fallback.short, /可复用已有选区/)
  assert.match(
    missingModelNotes({ ...base, semantic: [defaultRegion] }, ['segment']).details,
    /已有的相应选区/,
  )
  assert.doesNotMatch(missingModelNotes(base, ['segment']).details, /复用/)
  assert.doesNotMatch(missingModelNotes(p, ['pose-heavy']).details, /复用|经典/)
})
