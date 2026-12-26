import assert from 'node:assert/strict'
import test from 'node:test'
import { parsePresetFile, serializePreset } from '../../src/core/presetFiles.ts'
import { defaultFinish } from '../../src/engine/finishing/index.ts'

function read(params: string, children = '') {
  return parsePresetFile(
    'Grade.xmp',
    '<rdf:Description xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" ' +
      params +
      '>' +
      children +
      '</rdf:Description>',
  )
}

test('XMP 旧分离色调按混合 100 导入，阴影与高光同时保留', () => {
  const imported = read(
    'crs:SplitToningShadowHue="211" crs:SplitToningShadowSaturation="35" crs:SplitToningHighlightHue="42" crs:SplitToningHighlightSaturation="19" crs:SplitToningBalance="-6"',
  )
  const { grade } = imported.preset.finish!
  assert.equal(grade.blend, 100)
  assert.equal(grade.balance, -6)
  assert.deepEqual(grade.shadows, { hue: 211, saturation: 35, luminance: 0 })
  assert.deepEqual(grade.highlights, { hue: 42, saturation: 19, luminance: 0 })
  assert.deepEqual(imported.skipped, [])
  assert.ok(imported.notes.some((s) => s.includes('后调色')))
})
test('XMP 颜色分级保留四个色轮、显式零和阴影校准，ISLOOK 往返不变', () => {
  const imported = read(
    'crs:SplitToningShadowHue="199" crs:ColorGradeShadowLum="-9" crs:ColorGradeMidtoneHue="8" crs:ColorGradeMidtoneSat="+22" crs:ColorGradeMidtoneLum="+3" crs:SplitToningHighlightSaturation="9" crs:ColorGradeHighlightLum="17" crs:ColorGradeGlobalHue="0" crs:ColorGradeGlobalSat="8" crs:ColorGradeGlobalLum="+7" crs:ColorGradeBlending="0" crs:ShadowTint="+13" crs:RedHue="-11" crs:BlueHue="-12" crs:BlueSaturation="+46" crs:GreenSaturation="-55" crs:CameraProfile="X"',
    '<crs:RedSaturation>+18</crs:RedSaturation><crs:GreenHue>3</crs:GreenHue>',
  )
  const { grade, calibration } = imported.preset.finish!
  assert.deepEqual(grade, {
    shadows: { hue: 199, saturation: 0, luminance: -9 },
    midtones: { hue: 8, saturation: 22, luminance: 3 },
    highlights: { hue: 0, saturation: 9, luminance: 17 },
    global: { hue: 0, saturation: 8, luminance: 7 },
    blend: 0,
    balance: 0,
  })
  assert.deepEqual(calibration, {
    shadowTint: 13,
    red: { hue: -11, saturation: 18 },
    green: { hue: 3, saturation: -55 },
    blue: { hue: -12, saturation: 46 },
  })
  assert.deepEqual(imported.skipped, ['CameraProfile'])
  assert.deepEqual(parsePresetFile('Grade.islook', serializePreset(imported.preset)).preset, imported.preset)
})
test('XMP 中性默认不覆盖后调色，边界需提示，保留基础曝光与蓝色 HSL', () => {
  const neutral = read(
    'crs:Exposure2012="0.31" crs:SplitToningShadowHue="224" crs:ColorGradeBlending="50" crs:RedHue="0"',
  )
  assert.equal(neutral.preset.finish, undefined)
  assert.deepEqual(neutral.preset.values, { exposure: 0.31 })
  const adjusted = read(
    'crs:BlueHue="350" crs:HueAdjustmentBlue="-23" crs:ColorGradeMidtoneSat="120" crs:ColorGradeMidtoneHue="480" crs:SplitToningBalance="-260"',
  )
  assert.equal(adjusted.preset.finish!.calibration.blue.hue, 100)
  assert.equal(adjusted.preset.mixer![5].hue, -23)
  assert.equal(adjusted.preset.finish!.grade.midtones.hue, 360)
  assert.equal(adjusted.preset.finish!.grade.midtones.saturation, 100)
  assert.equal(adjusted.preset.finish!.grade.balance, -100)
  assert.equal(adjusted.preset.finish!.grade.blend, 50)
  assert.deepEqual(adjusted.preset.finish!.post, defaultFinish().post)
  assert.ok(adjusted.notes.some((s) => s.includes('边界')))
  assert.throws(() => read('crs:ColorGradeMidtoneHue="NaN"'), /数值/)
  assert.throws(() => read('crs:Exposure2012="0.12" crs:BlueHue="7"', '<crs:BlueHue>2</crs:BlueHue>'), /重复/)
})
