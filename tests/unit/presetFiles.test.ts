import { strict as assert } from 'node:assert'
import test from 'node:test'
import { looks, type Preset } from '../../src/core/model.ts'
import {
  parsePresetFile,
  presetFileLimit,
  presetFileName,
  readPresetFile,
  serializePreset,
  uniquePresetName,
} from '../../src/core/presetFiles.ts'
import { parseCube } from '../../src/engine/lut.ts'

const crs = 'http://ns.adobe.com/camera-raw-settings/1.0/'
const rdf = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'
const wrap = (props: string, children = '') =>
  '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="' +
  rdf +
  '">' +
  '<rdf:Description xmlns:crs="' +
  crs +
  '" rdf:about="" ' +
  props +
  '>' +
  children +
  '</rdf:Description></rdf:RDF></x:xmpmeta>'
const xmp = (text: string) => parsePresetFile('晨曦.XMP', text)
const native = (preset: unknown) =>
  parsePresetFile('preset.islook', JSON.stringify({ format: 'ImageStride', version: 2, preset }))
const base = { name: '湖畔', values: { exposure: 0.25 } }

test('超清和频率参数可往返，禁止项目素材与超范围数值写入文件', () => {
  const preset = {
    name: '分区',
    values: {},
    detail: { strength: 50, regions: { face: 45, body: 72, background: 0 } },
    portrait: { neutralGray: 50, frequency: 25, lowFrequency: 10, highFrequency: -12 },
  }
  assert.deepEqual(parsePresetFile('test.islook', serializePreset(preset)).preset, preset)
  assert.throws(() =>
    native({ ...preset, detail: { strength: 50, regions: { face: 10, body: 55, background: 105 } } }),
  )
  assert.throws(() => native({ ...preset, detail: { strength: 4, preview: {} } }))
  assert.throws(() => native({ ...preset, portrait: { lowFrequency: -1 } }))
  assert.throws(() => native({ ...preset, backdropImage: { payload: 'abc' } }))
  assert.throws(() => native({ ...preset, background: { mode: 'image', image: { payload: 'abc' } } }))
})

test('XMP 按命名空间读取属性、数值节点和多语言标题，保留显式零，优先使用新版曝光', () => {
  const body = wrap(
    'crs:Exposure="-1" crs:Exposure2012="+0.37" crs:Contrast2012="+24" crs:Highlights2012="-17" ' +
      'crs:Shadows2012="31" crs:Whites2012="0" crs:Blacks2012="-28" crs:IncrementalTemperature="13" crs:IncrementalTint="-6" ' +
      'crs:Vibrance="+9" crs:PostCropVignetteAmount="-21" crs:Sharpness="35" crs:GrainAmount="8"',
    '<crs:Name><rdf:Alt><rdf:li xml:lang="de-DE">Titel</rdf:li>' +
      '<rdf:li xml:lang="x-default">晴天 &amp; &#x96ea;</rdf:li></rdf:Alt></crs:Name>' +
      '<crs:Saturation> -5 </crs:Saturation>',
  )
  const preset = xmp(
    '\uFEFF<?xml version="1.0" encoding="UTF-8"?><?xpacket begin="\uFEFF" id="Test"?>' +
      body.replaceAll('crs:', 'cam:').replace('xmlns:crs', 'xmlns:cam') +
      '<?xpacket end="w"?>',
  )
  assert.equal(preset.xmp, true)
  assert.equal(preset.preset.name, '晴天 & 雪')
  assert.deepEqual(preset.preset.values, {
    exposure: 0.37,
    contrast: 24,
    highlights: -17,
    shadows: 31,
    whites: 0,
    blacks: -28,
    temp: 13,
    tint: -6,
    saturation: -5,
    vibrance: 9,
    sharpness: 35,
    vignette: 21,
    grain: 8,
  })
  assert.deepEqual(preset.skipped, [])
})

test('XMP 曲线按通道保留控制点，HSL 正确映射八种色段，未知内容以字段名提示', () => {
  const result = xmp(
    wrap(
      'crs:HueAdjustmentOrange="+12" crs:LuminanceAdjustmentAqua="-26" crs:SaturationAdjustmentMagenta="42" ' +
        'crs:Texture="22" crs:CameraProfile="Adobe Color" crs:RawFileName="private.NEF"',
      '<crs:ToneCurvePV2012><rdf:Seq><rdf:li>0, 7</rdf:li><rdf:li>83,111</rdf:li><rdf:li>255,255</rdf:li></rdf:Seq></crs:ToneCurvePV2012>' +
        '<crs:ToneCurvePV2012Red><rdf:Seq><rdf:li>0,0</rdf:li><rdf:li>255,235</rdf:li></rdf:Seq></crs:ToneCurvePV2012Red>' +
        '<crs:MaskGroupBasedCorrections><rdf:Description crs:Exposure2012="4.0"/></crs:MaskGroupBasedCorrections>',
    ),
  )
  assert.equal(result.preset.name, '晨曦')
  assert.equal(result.preset.mixer?.length, 8)
  assert.deepEqual(result.preset.mixer?.[1], { hue: 12, sat: 0, lum: 0 })
  assert.equal(result.preset.mixer?.[4].lum, -26)
  assert.equal(result.preset.mixer?.[7].sat, 42)
  assert.deepEqual(result.preset.curves, {
    rgb: [
      [0, 7],
      [83, 111],
      [255, 255],
    ],
    red: [
      [0, 0],
      [255, 235],
    ],
  })
  assert.equal(result.preset.develop?.texture, 22)
  assert.deepEqual(result.skipped, ['CameraProfile', 'MaskGroupBasedCorrections'])
  assert.deepEqual(result.preset.values, {})
  assert.equal(JSON.stringify(result).includes('private.NEF'), false)
})

test('白平衡近似、黑白转换和超界限制均有提示', () => {
  const result = xmp(
    wrap(
      'crs:WhiteBalance="Custom" crs:Temperature="5500" crs:Tint="145" crs:Exposure2012="-8" crs:ConvertToGrayscale="True"',
    ),
  )
  assert.deepEqual(result.preset.values, { exposure: -5, tint: 100, temp: 0, saturation: -100 })
  assert.match(result.notes.join(''), /5500 K/)
  assert.match(result.notes.join(''), /边界/)
  assert.match(result.notes.join(''), /黑白/)
  assert.equal(xmp(wrap('crs:Temperature="2000"')).preset.values.temp, -100)
  assert.equal(xmp(wrap('crs:Temperature="50000"')).preset.values.temp, 100)
  assert.equal(xmp(wrap('crs:Temperature="-25"')).preset.values.temp, -25)
  assert.equal(xmp(wrap('crs:Exposure="0" crs:Contrast="0"')).preset.values.contrast, 0)
})

test('拒绝无内容、无效 XML、未知命名空间、错误数值和递归结构', () => {
  const valid = wrap('crs:Contrast2012="1"')
  for (const text of [
    '',
    'hello',
    '<x/>',
    wrap('crs:Name="只有标题"'),
    valid.replace(crs, 'urn:other'),
    valid + valid,
    valid.slice(0, -1),
    valid.replace('</rdf:RDF>', '</rdf:List>'),
    wrap('crs:Temperature="1000"'),
    wrap('crs:Exposure2012="NaN"'),
    wrap('crs:Contrast2012="1xxx"'),
    wrap('crs:Exposure2012="1" crs:Exposure2012="0"'),
    wrap('crs:Exposure2012="1"', '<crs:Exposure2012>2</crs:Exposure2012>'),
    wrap(
      'crs:HueAdjustmentRed="1"',
      '<crs:ToneCurvePV2012><rdf:Seq><rdf:li>999,0</rdf:li></rdf:Seq></crs:ToneCurvePV2012>',
    ),
    wrap('crs:Contrast="1"', '<item>'.repeat(40) + '</item>'.repeat(40)),
    wrap('crs:Contrast="1"', '<item/>'.repeat(4500)),
  ])
    assert.throws(() => xmp(text))
})

test('拒绝外部实体、处理指令、执行标签、事件属性和实体编码的脚本', () => {
  const good = wrap('crs:Exposure="1"')
  for (const text of [
    '<!DOCTYPE x [<!ENTITY foo SYSTEM "file:///test">]>' + good,
    '<?xml-stylesheet href="x"?>' + good,
    wrap('crs:Exposure="1"', '<script>bad()</script>'),
    wrap('crs:Exposure="1" onclick="bad()"'),
    wrap('crs:Exposure="1"', '<crs:Name>&#60;script&#62;</crs:Name>'),
    wrap('crs:Exposure="1" crs:Name="&unknown;"'),
    wrap('crs:Exposure="1"', '<![CDATA[test]]>'),
  ])
    assert.throws(() => xmp(text))
})

const testLut = parseCube(
  'LUT_3D_SIZE 2\n1 1 1\n0 1 1\n1 0 1\n0 0 1\n1 1 0\n0 1 0\n1 0 0\n0 0 0',
  '暖黄.cube',
)
const region = {
  bits: 12,
  invert: false,
  enabled: true,
  exposure: 0.35,
  temp: -12,
  tint: 33,
  contrast: 0,
  saturation: 45,
  opacity: 60,
  feather: 2,
}
const backdrop = {
  quality: 'matte',
  mode: 'solid',
  color: '#123456',
  second: '#abcDEF',
  angle: 12,
  edge: -15,
  softness: 12,
  clean: 69,
  blur: 25,
} as const

test('ISLOOK 往返保存所有支持参数，不带本地 LUT 库标识', () => {
  const p: Preset = {
    ...base,
    mixer: Array.from({ length: 8 }, (_, i) => ({ hue: i, sat: -i || 0, lum: 0 })),
    curves: {
      blue: [
        [0, 9],
        [251, 245],
      ],
    },
    portrait: { acne: 34, eyeSize: 57, eyeSizeRight: 0, waist: -22 },
    repair: { mode: 'hybrid', protect: true },
    complexion: { strength: 68, texture: 43 },
    semantic: [region],
    background: backdrop,
    lut: { ...testLut, libraryId: 'local-device-id' },
  }
  const text = serializePreset(p)
  assert.equal(text.includes('local-device-id'), false)
  const restored = parsePresetFile('saved.ISLOOK', text)
  assert.equal(restored.xmp, false)
  assert.deepEqual(restored.preset, { ...p, lut: testLut })
  assert.equal(p.lut?.libraryId, 'local-device-id')
  for (const look of looks)
    assert.deepEqual(parsePresetFile('saved.islook', serializePreset(look)).preset, look)
})

test('ISLOOK 严格校验键、类型、区间、曲线、蒙版结构和 LUT 完整性', () => {
  for (const value of [
    null,
    [],
    { ...base, values: {} },
    { ...base, values: { contrast: '25' } },
    { ...base, values: { exposure: 5.01 } },
    { ...base, values: { exposure: 0.123 } },
    { ...base, values: { sharpness: -2 } },
    { ...base, mixer: [{}] },
    {
      ...base,
      curves: {
        red: [
          [0, 0],
          [0, 42],
        ],
      },
    },
    {
      ...base,
      curves: {
        unknown: [
          [0, 0],
          [255, 255],
        ],
      },
    },
    { ...base, portrait: { acne: -4 } },
    { ...base, portrait: { jaw: 999 } },
    { ...base, repair: { mode: 'bad', protect: true } },
    { ...base, complexion: { strength: -4, texture: 50 } },
    { ...base, background: { ...backdrop, color: 'red' } },
    { ...base, semantic: [{ ...region, bits: 0 }] },
    { ...base, semantic: Array(9).fill(region) },
    { ...base, lut: { ...testLut, libraryId: 'foo' } },
    { ...base, lut: { ...testLut, data: 'cube1.Incomplete' } },
  ])
    assert.throws(() => native(value))
  assert.throws(() => parsePresetFile('saved.islook', '{"format":"ImageStride","version":2,"preset":{}}'))
  assert.throws(() => parsePresetFile('saved.islook', JSON.stringify({ format: 'ImageStride', version: 1, preset: base })), /版本/)
  assert.throws(() => parsePresetFile('saved.islook', '{'))
})

test('原生预设拒绝文件路径、外链、人物坐标和笔刷蒙版，安全固定扩展名', () => {
  for (const fields of [
    { name: '../draft' },
    { name: 'javascript:x' },
    { name: 'https://bad.io' },
    { name: '<script>' },
    { layers: [{ src: 'data:image/png;base64,x' }] },
    { crop: { x: 12, y: 30 } },
    { portrait: { landmarks: { faces: [] } } },
    { background: { ...backdrop, matte: { payload: 'photo' } } },
    { semantic: [{ ...region, custom: { payload: 'abc' } }] },
    { repair: { mode: 'classic', protect: true, patches: [] } },
    { complexion: { strength: 7, texture: 2, people: {} } },
    { original: 'C:\\client\\a.nef' },
    { values: JSON.parse('{"__proto__":{"x":1}}') },
  ]) {
    const p = { ...base, ...fields }
    assert.throws(() => native(p))
    assert.throws(() => serializePreset(p as Preset))
  }
  assert.equal(presetFileName({ ...base, name: 'CON.jpg' }), 'ImageStride-CON-jpg.islook')
  assert.equal(uniquePresetName('湖畔', [base, { ...base, name: '湖畔 (2)' }]), '湖畔 (3)')
})

test('文件入口校验后缀、字节上限、UTF-8，重命名不覆盖原预设', async () => {
  const name = '雨'.repeat(20)
  const adjusted = uniquePresetName(name, [{ ...base, name }])
  assert.equal(adjusted.length, 20)
  assert.match(adjusted, / \(2\)$/)
  await assert.rejects(readPresetFile({ size: presetFileLimit + 1 } as File), /1 MiB/)
  await assert.rejects(readPresetFile(new File([new Uint8Array([255, 254])], 'bad.xmp')), /UTF-8/)
  await assert.rejects(readPresetFile(new File(['x'], 'example.js')), /XMP|xmp/)
  const file = new File([serializePreset(base)], 'my.ISLOOK')
  assert.deepEqual((await readPresetFile(file)).preset, base)
})
test('XMP 导入亮度颜色降噪、细节、锐化、纹理、清晰度和去雾，忽略厂商 AI 数据', () => {
  const result = xmp(
    wrap(
      'crs:LuminanceSmoothing="25" crs:LuminanceNoiseReductionDetail="60" crs:LuminanceNoiseReductionContrast="11" crs:ColorNoiseReduction="34" crs:ColorNoiseReductionDetail="56" crs:ColorNoiseReductionSmoothness="48" crs:Sharpness="122" crs:SharpenRadius="1.4" crs:SharpenEdgeMasking="43" crs:SharpenDetail="14" crs:Texture="15" crs:Clarity2012="34" crs:Dehaze="-8" crs:DenoiseVersion="1"',
    ),
  )
  assert.deepEqual(result.preset.develop, {
    fbdd: 0,
    neural: 0,
    luminance: 25,
    luminanceDetail: 60,
    luminanceContrast: 11,
    colorNoise: 34,
    colorDetail: 56,
    colorSmoothness: 48,
    amount: 122,
    radius: 1.4,
    masking: 43,
    sharpenDetail: 14,
    texture: 15,
    clarity: 34,
    dehaze: -8,
  })
  assert.deepEqual(result.skipped, ['DenoiseVersion'])
  assert.equal(result.preset.values.sharpness, undefined)
})
test('新的细节、镜头、液化保护和灯光预设只保存参数，拒绝私有像素、未知模型与无效灯型', async () => {
  const { lightingPreset } = await import('../../src/engine/lighting/settings.ts')
  const { lensDefaults } = await import('../../src/engine/depth/lens.ts')
  const { guardDefaults } = await import('../../src/engine/guard/mask.ts')
  const { developDefaults } = await import('../../src/engine/develop/settings.ts')
  const preset = {
    ...base,
    values: {},
    guard: guardDefaults,
    lens: lensDefaults,
    lighting: lightingPreset('window', true),
    develop: { ...developDefaults, neural: 60, model: 'drunet' as const },
    detail: { strength: 35, model: 'quick' as const },
  }
  const text = serializePreset(preset)
  assert.deepEqual(parsePresetFile('recipe.islook', text).preset, preset)
  for (const key of ['lighting', 'guard', 'lens', 'develop', 'detail'] as const) {
    assert.throws(() => native({ ...preset, [key]: { ...preset[key], depth: { payload: 'private' } } }))
  }
  assert.throws(() => native({ ...preset, develop: { ...preset.develop, model: 'C:/unknown.onnx' } }))
  assert.throws(() => native({ ...preset, detail: { ...preset.detail, model: 'drunet' } }))
  assert.throws(() => native({ ...preset, lighting: { ...preset.lighting, lights: [] } }))
  assert.throws(() => native({ ...preset, guard: { ...preset.guard, range: 105 } }))
  assert.throws(() => native({ ...preset, lens: { ...preset.lens, aperture: 'movie' } }))
})
