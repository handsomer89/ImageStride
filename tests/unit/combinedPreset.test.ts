import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  blank,
  modified,
  scaledPreset,
  transform,
  type Edit,
  type Photo,
  type Preset,
} from '../../src/core/model.ts'
import { serializePreset, parsePresetFile } from '../../src/core/presetFiles.ts'
import {
  captureOmissions,
  capturePreset,
  presetIncludes,
  selectPresetParts,
} from '../../src/core/presets/capture.ts'
import { parseCode, parsePack, serializePack, shareCode } from '../../src/core/presets/exchange.ts'
import { emptyShelf, kindOf, partOf, stack, userItems, visibleItems } from '../../src/core/presets/library.ts'
import { hasSingleLeft, portraitPresetGroups } from '../../src/core/presets/sections.ts'
import { xmpExport } from '../../src/core/presets/xmpExport.ts'
import { lensDefaults } from '../../src/engine/depth/lens.ts'
import { developDefaults } from '../../src/engine/develop/settings.ts'
import { defaultFinish } from '../../src/engine/finishing/settings.ts'
import { guardDefaults } from '../../src/engine/guard/mask.ts'
import { lightingPreset } from '../../src/engine/lighting/settings.ts'
import { parseCube } from '../../src/engine/lut.ts'
import { backgroundDefaults } from '../../src/engine/masks/backdrop.ts'
import { pack } from '../../src/engine/masks/raster.ts'
import { defaultRegion, localRetouchKeys } from '../../src/engine/masks/semantic.ts'
import { faceArea } from '../../src/engine/matching/alignment.ts'
import { legacyLinked, pairs, portraitKeys, type Point } from '../../src/engine/portrait/types.ts'

function face(x: number): Point[] {
  const points = Array.from({ length: 478 }, () => ({ x, y: 0.4 }))
  points[234].x -= 0.08
  points[454].x += 0.08
  points[10].y -= 0.1
  points[152].y += 0.1
  return points
}
const map = pack(2, 1, 2, Uint8Array.of(24, 4, 255, 255))
const mask = pack(2, 1, 1, Uint8Array.of(0, 255))
const lut = parseCube('LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1')
const name = '整套'
const native = (preset: Preset) => parsePresetFile('demo.islook', serializePreset(preset)).preset

function wedding(): Edit {
  const faces = [face(0.28), face(0.72)]
  const bodies = [[{ x: 0.28, y: 0.42 }], [{ x: 0.72, y: 0.42 }]]
  const edit = blank()
  edit.values = { ...edit.values, exposure: 0.28, tint: 4, smooth: 9, even: 8 }
  edit.individuals = faces.map((row, i) => ({
    ...faceArea(row, 1.5)!,
    smooth: i ? 0 : 25,
    even: i ? 10 : 23,
    brighten: i ? 5 : 15,
  }))
  edit.portrait = {
    values: {
      acne: 39,
      spots: 21,
      skinRedness: 11,
      skinYellow: 14,
      skinBalance: 6,
      skinLift: 4,
      jaw: 5,
      smile: 7,
      forehead: 11,
      waist: 12,
      arms: 15,
      armsRight: 0,
    },
    people: { 0: { jaw: 17, acne: 19 }, 1: { acne: 0, slimFace: 18, skinRedness: 26, foreheadRight: 0 } },
    bodies: { 0: { arms: 6 }, 1: { waist: 0, arms: 3, armsRight: 8 } },
    manual: [],
    landmarks: { faces, bodies },
  }
  edit.repair = {
    mode: 'classic',
    protect: true,
    people: { 1: { mode: 'hybrid', protect: false } },
    patches: [],
  }
  edit.complexion = { strength: 26, texture: 61, people: { 1: { strength: 0, texture: 39 } }, patches: [] }
  edit.garment = {
    map,
    custom: mask,
    manual: true,
    divider: { from: 'right', position: 0.53 },
    range: 'light',
    upperFine: 33,
    white: 24,
    brightness: -8,
    lint: 16,
  }
  edit.semantic = {
    map,
    layers: [
      { ...defaultRegion, bits: 2, exposure: 0.1, custom: mask },
      { ...defaultRegion, bits: 8, enabled: false, tint: 28 },
    ],
  }
  edit.guard = { ...guardDefaults, matte: mask, freeze: mask }
  edit.finish = defaultFinish()
  edit.finish.grade.shadows.saturation = 9
  edit.develop = { ...developDefaults, model: 'drunet', neural: 33, colorNoise: 11 }
  edit.mixer = Array.from({ length: 8 }, (_, i) => ({ hue: i, sat: 0, lum: 0 }))
  edit.curves = {
    rgb: [
      [0, 4],
      [255, 254],
    ],
  }
  edit.lut = { ...lut, libraryId: 'private-id' }
  edit.lens = { ...lensDefaults, depth: mask, matte: mask, paint: mask, plane: 62, point: { x: 0.2, y: 0.5 } }
  edit.lighting = { ...lightingPreset('window', true), depth: mask, matte: mask }
  edit.background = { ...backgroundDefaults, quality: 'matte', matte: mask }
  edit.detail = { model: 'quick', strength: 38 }
  edit.spots.push({ x: 0.5, y: 0.2, r: 0.3 })
  edit.crop = { x: 0.12, y: 0.2, w: 0.6, h: 0.6 }
  return edit
}

test('一套配方同时覆盖十六组效果，分享只携带参数，选用任一组后仍能独立再次分享', async () => {
  const source = wedding()
  const p = capturePreset(source, name)
  assert.equal(kindOf(p), 'full')
  const sections = presetIncludes(p)
  assert.equal(sections.length, 16)
  assert.deepEqual(p.garment, { range: 'light', upperFine: 33, white: 24, brightness: -8, lint: 16 })
  assert.deepEqual(p.semantic, [{ ...defaultRegion, bits: 2, exposure: 0.1 }])
  assert.equal(p.softExposure, true)
  assert.equal(p.values.smooth, 9)
  assert.equal(p.portrait?.jaw, 5)
  assert.equal(p.portrait?.foreheadRight, 11)
  assert.equal(p.portrait?.armsRight, 0)
  assert.equal(p.portrait?.skinRedness, 11)
  assert.deepEqual(p.repair, { mode: 'classic', protect: true })
  assert.deepEqual(p.complexion, { strength: 26, texture: 61 })
  assert.ok(captureOmissions(source).includes('单人调整'))
  assert.ok(captureOmissions(source).includes('衣物手动分界'))
  assert.deepEqual(selectPresetParts(p, sections), p)
  assert.deepEqual(selectPresetParts(p, []), { name, values: {} })
  for (const section of sections) {
    const partial = selectPresetParts(p, [section])
    assert.deepEqual(presetIncludes(partial), [section])
    assert.deepEqual(native(partial), partial)
  }
  const entries = [{ folder: '婚宴', preset: p }]
  const pack = await serializePack(entries)
  assert.doesNotMatch(
    pack,
    /landmarks|private-id|libraryId|point"|divider|custom|patches|people|bodies|individuals|freeze|payload|thumb|crop|map"|image"|pause/i,
  )
  assert.deepEqual(await parsePack(pack), entries)
  assert.deepEqual(await parseCode(await shareCode(entries)), entries)
  assert.deepEqual(await parseCode(await shareCode(p)), [{ preset: p }])
  assert.ok(xmpExport(p).skipped.includes('衣物调整'))
  source.finish!.grade.shadows.saturation = 18
  source.portrait!.values.acne = 58
  source.garment!.white = 65
  assert.equal(p.finish!.grade.shadows.saturation, 9)
  assert.equal(p.portrait!.acne, 39)
  assert.equal(p.garment!.white, 24)
})

test('手选人物后按该人实际数值提炼，保留明确零值、双侧覆盖、姿态与祛瑕模式，未选人物不混入', () => {
  const edit = wedding()
  const p = capturePreset(edit, name, { person: 1, body: 1, aspect: 1.5 })
  assert.equal(p.values.smooth, 0)
  assert.equal(p.values.even, 10)
  assert.equal(p.values.brighten, 5)
  assert.equal(p.portrait?.jaw, 5)
  assert.equal(p.portrait?.acne, 0)
  assert.equal(p.portrait?.spots, 21)
  assert.equal(p.portrait?.skinRedness, 26)
  assert.equal(p.portrait?.forehead, 11)
  assert.equal(p.portrait?.foreheadRight, 0)
  assert.equal(p.portrait?.waist, 0)
  assert.equal(p.portrait?.arms, 3)
  assert.equal(p.portrait?.armsRight, 8)
  assert.deepEqual(p.complexion, { strength: 0, texture: 39 })
  assert.deepEqual(p.repair, { mode: 'hybrid', protect: false })
  assert.deepEqual(native(p), p)
  assert.equal(capturePreset(edit, name, { body: 0 }).portrait?.armsRight, 6)
  assert.equal(capturePreset(edit, name, { person: 1 }).portrait?.waist, 12)
  assert.deepEqual(capturePreset(edit, name, { person: 42, body: 99 }), capturePreset(edit, name))
  assert.ok(captureOmissions(edit, { person: 1, body: 1 }).includes('其他人的单独调整'))
})

test('共享预设不携带私人图层、背景与蒙版，只启用手工选择时跳过来源图设置', () => {
  const source = blank()
  source.background = { ...backgroundDefaults, quality: 'matte', mode: 'image', image: mask, matte: mask }
  source.layers = [{ name: 'private image' } as never]
  source.healing = [{} as never]
  source.warps = [{} as never]
  source.local = {} as never
  source.lut = { ...lut, enabled: false }
  source.mixer = Array.from({ length: 8 }, () => ({ hue: 0, sat: 0, lum: 0 }))
  source.curves = {
    rgb: [
      [0, 0],
      [255, 255],
    ],
  }
  source.guard = { ...guardDefaults, enabled: false, matte: mask }
  source.garment = { map, brightness: 0 }
  source.finish = defaultFinish()
  source.develop = { ...developDefaults }
  assert.deepEqual(capturePreset(source, name), { name, values: {} })
  assert.throws(() => native(capturePreset(source, name)), /可用的调整/)
  const missing = captureOmissions(source)
  for (const part of ['创意图层', '自定义背景图', '手动液化', '局部渐变', '点修和手动修补'])
    assert.ok(missing.includes(part))
})

test('衣物选区只留本图，组合与强度按人像侧缩放，显式零值可独立保留', () => {
  const p = capturePreset(wedding(), name)
  const before = structuredClone(p)
  const stackAt = (strength: number) => stack({ preset: p, strength: 100 }, { preset: p, strength })!
  assert.deepEqual(JSON.parse(JSON.stringify(stackAt(100))), p)
  assert.deepEqual(stackAt(50).garment, { range: 'light', upperFine: 17, white: 12, brightness: -4, lint: 8 })
  assert.equal(stackAt(0).garment, undefined)
  assert.equal(stackAt(50).semantic?.[0].opacity, 100)
  assert.equal(stackAt(50).values.exposure, 0.28)
  assert.equal(stackAt(50).guard?.strength, 100)
  const zero = { name, values: {}, garment: { wrinkles: 0 } }
  assert.equal(kindOf(zero), 'portrait')
  assert.deepEqual(native(zero), zero)
  assert.equal(partOf(p, 'color')?.garment, undefined)
  assert.deepEqual(partOf(p, 'portrait')?.garment, p.garment)
  assert.deepEqual(scaledPreset(p, Number.NaN), { name, values: {} })
  assert.deepEqual(scaledPreset(p, 180), scaledPreset(p, 100))
  assert.deepEqual(before, p)
  const local = {
    ...blank(),
    garment: { map, custom: mask, brightness: -12, divider: { from: 'top' as const, position: 0.4 } },
  }
  assert.ok(modified(local))
  const rotated = transform({ edit: local, width: 20, height: 10 } as Photo, true)
  assert.equal(rotated.garment?.divider?.from, 'right')
  assert.equal(rotated.garment?.map.h, 2)
  assert.equal(rotated.garment?.custom?.h, 2)
})

test('按实际效果检索用户自定义名称和同一整套配方，支持多个关键词同时缩小结果', () => {
  const p = capturePreset(wedding(), name)
  const shelf = emptyShelf()
  const entries = userItems([p, { name: '夕阳', values: { temp: 3 } }], shelf)
  for (const query of [
    '体型 姿态 瘦腰',
    '身形',
    '眼睛',
    '人脸优化 微笑',
    '肤色 减淡泛红 降噪',
    '衣物精修 衣物明暗',
    '头发',
    '全效果 体态',
    '去细毛',
    '背景保护',
    '调色细节',
  ]) {
    const matches = visibleItems('mine', entries, shelf, 'all', query)
    if (query === '眼睛') assert.equal(matches.length, 0)
    else
      assert.deepEqual(
        matches.map((x) => x.preset.name),
        [name],
        query,
      )
  }
})

test('新版范围、分区去皱与清理项接受端点，拒绝出界参数、照片定位和图片数据', () => {
  const p: Preset = {
    name,
    values: {},
    garment: {
      range: 'dark',
      upperFine: 100,
      lowerCoarse: 36,
      dust: 52,
      lint: 48,
      sweat: 33,
      brightness: -100,
      saturation: 100,
    },
  }
  assert.deepEqual(native(p), p)
  for (const garment of [
    null,
    {},
    [],
    { range: 'all' },
    { range: 'invalid', white: 15 },
    { dust: 1.5 },
    { texture: -1 },
    { dark: 101 },
    { sweat: '100' },
    { wrinkles: 30, custom: mask },
    { wrinkles: 40, manual: true },
    { divider: { from: 'top' }, white: 21 },
    { map, white: 1 },
  ]) {
    assert.throws(() => native({ ...p, garment } as Preset))
  }
})

test('预设口令允许整组小型配方，解压长度仍有硬上限，大包可使用文件往返', async () => {
  const p = capturePreset(wedding(), name)
  const entries = [{ folder: '练习', preset: p }]
  const bytes = async () => Buffer.byteLength(await serializePack(entries), 'utf8')
  while ((await bytes()) < 33000) entries.push(entries[0])
  assert.deepEqual(await parseCode(await shareCode(entries)), entries)
  while ((await bytes()) <= 65536) entries.push(entries[0])
  assert.deepEqual(await parsePack(await serializePack(entries)), entries)
  await assert.rejects(shareCode(entries), /内容较大/)
})

test('保存与同步的八个人像分组覆盖每个可用参数恰好一次，包括左右和新增肤色项', () => {
  const keys = portraitPresetGroups.flatMap((group) => group.keys)
  assert.deepEqual([...keys].sort(), [...portraitKeys].sort())
  assert.equal(new Set(keys).size, portraitKeys.length)
  assert.ok(portraitPresetGroups.every((group) => group.keys.length > 0))
  const where = (k: (typeof keys)[number]) =>
    portraitPresetGroups.find((group) => group.keys.includes(k))?.title
  assert.equal(where('acne'), '瑕疵')
  assert.equal(where('skinRedness'), '皮肤调整')
  assert.equal(where('eyeSizeRight'), '面部重塑')
  assert.equal(where('gumCoverRight'), '表情')
  assert.equal(where('toothTone'), '牙齿')
  assert.equal(where('irisLight'), '眼睛')
  assert.equal(where('lipColor'), '自然妆容')
  assert.equal(where('upperArmRight'), '全身美型')
  for (const [left, right] of Object.entries(pairs))
    assert.equal(where(left as (typeof keys)[number]), where(right))
})

test('仅保存左侧后缩放、组合、分组、分享和再次应用均不修改右侧，旧单值预设仍然联动', async () => {
  for (const k of legacyLinked) {
    const right = pairs[k]!
    const original: Preset = { name, values: { temp: 5 }, portrait: { [k]: 34 }, independentSides: true }
    assert.equal(hasSingleLeft(original.portrait), true)
    assert.deepEqual(native(original), original)
    const half = scaledPreset(original, 50)
    assert.deepEqual(half.portrait, { [k]: 17 })
    assert.equal(scaledPreset(half, 60).portrait?.[right], undefined)
    assert.equal(partOf(original, 'color')?.independentSides, undefined)
    const source = { preset: original, strength: 100 }
    const combo = stack(source, source)!
    assert.deepEqual(native(combo), original)
    const selected = selectPresetParts(original, presetIncludes(original))
    assert.deepEqual(selected, original)
    assert.equal(selectPresetParts(original, ['基础调色']).independentSides, undefined)
    assert.deepEqual(await parseCode(await shareCode(original)), [{ preset: original }])
    const legacy = native({ ...original, independentSides: undefined })
    assert.equal(scaledPreset(legacy, 50).portrait?.[right], 17)
    const complete = { [k]: 34, [right]: 0 }
    assert.equal(hasSingleLeft(complete), false)
    assert.throws(() => native({ ...original, portrait: complete }))
  }
  assert.throws(() => native({ name, values: { smooth: 7 }, independentSides: true }))
})

test('发丝、身体皮肤和衣物换色随整套保存，局部强度只缩放一次并剔除笔画', () => {
  const edit = blank()
  edit.semantic = {
    map,
    layers: [
      { ...defaultRegion, bits: 2, hairTexture: 28, hairGloss: 35, custom: mask },
      { ...defaultRegion, bits: 4, bodySmooth: 30, bodyEven: 23, bodyBright: 7 },
    ],
  }
  edit.garment = { map, dye: 72, dyeHue: 359 }
  const preset = native(capturePreset(edit, name))
  assert.equal(preset.semantic?.length, 2)
  assert.equal('custom' in preset.semantic![0], false)
  const half = scaledPreset(preset, 50)
  assert.equal(half.semantic?.[0].hairGloss, 35)
  assert.equal(half.semantic?.[1].bodyEven, 23)
  assert.equal(half.semantic?.[0].opacity, 50)
  assert.deepEqual(half.garment, { dye: 36, dyeHue: 359 })
  const shelf = emptyShelf()
  const entries = userItems([preset], shelf)
  assert.equal(visibleItems('mine', entries, shelf, 'all', '发丝质感 身体匀肤 换色').length, 1)
  for (const key of localRetouchKeys)
    for (const value of [-1, 0.5, 101, '12', mask])
      assert.throws(() => native({ ...preset, semantic: [{ ...defaultRegion, [key]: value }] }))
  assert.throws(() => native({ ...preset, garment: { dyeHue: 221 } }))
  assert.throws(() => native({ ...preset, garment: { dye: 71, dyeHue: 360 } }))
})
