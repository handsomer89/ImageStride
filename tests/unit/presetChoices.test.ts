import assert from 'node:assert/strict'
import test from 'node:test'
import { blank, scaledPreset, type Preset } from '../../src/core/model.ts'
import { capturePreset } from '../../src/core/presets/capture.ts'
import { hasSingleLeft, portraitPresetGroups } from '../../src/core/presets/sections.ts'
import { defaultRegion, type RegionLayer } from '../../src/engine/masks/semantic.ts'
import { pack } from '../../src/engine/masks/raster.ts'
import { selectPortrait } from '../../src/engine/portrait/settings.ts'
import { type PortraitEdit } from '../../src/engine/portrait/types.ts'
import { portraitChoices, regionChoices, selectRegions } from '../../src/features/presets/choiceGroups.ts'

const portrait: PortraitEdit = {
  values: { acne: 37, forehead: 13, eyeSize: 25, eyeSizeRight: 0, smile: 14, teeth: 8, lipGloss: 4 },
  people: {},
  bodies: {},
  landmarks: { faces: [], bodies: [] },
  manual: ['acne', 'forehead', 'darkCircles'],
}
test('完整人像选项显示旧式左右联动，单独保存左项后调整强度不会带回右项', () => {
  const selection = portraitChoices(portrait)
  assert.ok(selection.active.includes('foreheadRight'))
  assert.equal(selection.values.foreheadRight, 13)
  assert.ok(selection.active.includes('eyeSizeRight'))
  assert.ok(!selection.active.includes('darkCircles') && selection.available.includes('darkCircles'))
  const checked = selectPortrait(selection.values, ['forehead', 'eyeSizeRight'])
  assert.deepEqual(checked, { forehead: 13, eyeSizeRight: 0 })
  const preset: Preset = { name: '只取一边', values: {}, portrait: checked }
  if (hasSingleLeft(checked)) preset.independentSides = true
  assert.deepEqual(scaledPreset(preset, 50).portrait, { forehead: 7, eyeSizeRight: 0 })
  assert.equal(portrait.values.foreheadRight, undefined)
})

test('保存预设仅展示当前来源的数据，保留指定人物的零值和分组边界', () => {
  const current: Preset = {
    name: '人物',
    values: {},
    portrait: { acne: 0, oilControl: 7, teeth: 20, smile: 15, lipGloss: 8 },
  }
  const selection = portraitChoices(portrait, current)
  assert.ok(selection.active.includes('acne'))
  assert.ok(!selection.active.includes('forehead') && !selection.active.includes('eyeSizeRight'))
  const groups = Object.fromEntries(
    portraitPresetGroups.map(({ title, keys }) => [title, keys.filter((k) => selection.active.includes(k))]),
  )
  assert.deepEqual(groups.瑕疵, ['acne'])
  assert.deepEqual(groups.皮肤调整, ['oilControl'])
  assert.deepEqual(groups.牙齿, ['teeth'])
  assert.deepEqual(groups.表情, ['smile'])
  assert.deepEqual(groups.自然妆容, ['lipGloss'])
  assert.deepEqual(groups.面部重塑, [])
})

test('按原图层编号保留重名区域、反选、局部精修和顺序，关闭或空层不进入整套已调', () => {
  const edit = blank()
  const custom = pack(1, 1, 1, new Uint8Array([255]))
  const layers: RegionLayer[] = [
    { ...defaultRegion, bits: 2, hairTexture: 42, custom },
    { ...defaultRegion, bits: 4, enabled: false, exposure: 0.7 },
    { ...defaultRegion, bits: 2, temp: -11, exposure: 0.5 },
    { ...defaultRegion, bits: 4, bodyEven: 25, opacity: 71 },
    { ...defaultRegion, bits: 1, invert: true, feather: 12, hairGloss: 14 },
    { ...defaultRegion, bits: 2, hairTexture: 42, opacity: 0 },
    { ...defaultRegion, bits: 16 },
  ]
  edit.semantic = { map: custom, layers }
  const before = structuredClone(edit)
  const sync = regionChoices(layers)
  const choices = regionChoices(layers, true)
  assert.equal(sync.length, 7)
  assert.match(sync[1].summary, /已关闭/)
  assert.deepEqual(
    choices.map(({ index }) => index),
    [0, 2, 3, 4],
  )
  assert.equal(choices[0].target, choices[1].target)
  assert.match(choices[0].summary, /发丝质感 42/)
  assert.match(choices[1].summary, /曝光 \+0.5.+色温 -11/)
  assert.match(choices[2].summary, /身体匀肤 25.+不透明度 71%/)
  assert.match(choices[3].target, /反选/)
  const all = choices.map(({ index }) => index)
  assert.deepEqual(selectRegions(choices, all), capturePreset(edit, '整套').semantic)
  assert.deepEqual(selectRegions(choices, [3, 0, 3, 1]), [choices[0].settings, choices[2].settings])
  assert.equal(selectRegions(choices, []), undefined)
  assert.equal(selectRegions(choices, [1, 5, 6]), undefined)
  assert.doesNotMatch(JSON.stringify(choices), /custom|payload|map/)
  assert.deepEqual(edit, before)
})
