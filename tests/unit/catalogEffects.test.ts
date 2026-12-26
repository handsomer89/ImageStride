import assert from 'node:assert/strict'
import test from 'node:test'
import { blank, copyValues, scaledPreset, type Preset } from '../../src/core/model.ts'
import { capturePreset, presetIncludes, selectPresetParts } from '../../src/core/presets/capture.ts'
import { lookGroups } from '../../src/core/presets/catalog.ts'
import { emptyShelf, kindOf, visibleItems } from '../../src/core/presets/library.ts'
import { parsePresetFile, serializePreset } from '../../src/core/presetFiles.ts'
import { hasGarment } from '../../src/engine/garment/settings.ts'
import { pack } from '../../src/engine/masks/raster.ts'
import { hasRegion } from '../../src/engine/masks/semantic.ts'
import { changePortrait } from '../../src/engine/portrait/settings.ts'
import { supportedBody, supportedFace } from '../../src/engine/portrait/shape.ts'
import { bodyKeys, pairs, portraitKeys, shapeKeys, type Point } from '../../src/engine/portrait/types.ts'

const group = (name: string) => lookGroups.find((row) => row.name === name)!.presets
const set = group('一键出片')
const parts = [...group('脸型五官'), ...group('体型体态'), ...group('发丝衣物')]
const find = (query: string) =>
  visibleItems('recommended', [], emptyShelf(), 'all', query).map(({ preset }) => preset.name)

// Deliberately sparse, synthetic normalized landmarks. Each enabled geometry
// channel must create a valid deformation, not just appear in a preset file.
function subject(size: number, coordinates: Record<number, [number, number]>) {
  const pts = Array<Point>(size)
  for (const [id, [x, y]] of Object.entries(coordinates)) pts[Number(id)] = { x: x / 1000, y: y / 1000 }
  return pts
}
const face = subject(478, {
  10: [500, 150],
  152: [500, 850],
  234: [245, 470],
  454: [755, 470],
  132: [263, 588],
  361: [737, 588],
  172: [320, 713],
  397: [680, 713],
  127: [253, 353],
  356: [747, 353],
  93: [246, 490],
  323: [754, 490],
  70: [305, 324],
  300: [695, 324],
  107: [430, 314],
  336: [570, 314],
  105: [360, 297],
  334: [640, 297],
  52: [357, 320],
  282: [643, 320],
  33: [320, 401],
  263: [680, 401],
  133: [438, 401],
  362: [562, 401],
  1: [500, 538],
  98: [446, 547],
  327: [554, 547],
  6: [500, 430],
  61: [390, 660],
  291: [610, 660],
  0: [500, 627],
  13: [500, 651],
})
const pose = subject(33, {
  7: [545, 110],
  8: [455, 110],
  11: [620, 218],
  12: [380, 218],
  13: [669, 350],
  14: [331, 350],
  15: [685, 470],
  16: [315, 470],
  23: [594, 520],
  24: [406, 520],
  25: [576, 714],
  26: [424, 714],
  27: [581, 920],
  28: [419, 920],
})

test('首组完整配方在一张图上同时调整调色、降噪、祛瑕、肤色、发丝、衣物与光影', () => {
  assert.equal(lookGroups[0].name, '一键出片')
  assert.equal(set[0].name, '红幕双人精修')
  assert.equal(set.length, 6)
  for (const p of set) {
    assert.equal(kindOf(p), 'full')
    assert.ok(p.softExposure && p.values.exposure)
    assert.ok(p.develop?.luminance && p.develop.colorNoise)
    assert.ok(p.portrait?.acne && p.portrait.spots && p.repair?.protect)
    assert.ok(p.portrait?.skinBalance && p.portrait.skinLift && p.portrait.frequency)
    assert.ok(p.lighting?.enabled && p.lighting.strength)
    assert.ok(p.semantic?.some((t) => t.bits === 2 && hasRegion(t)))
    assert.ok(hasGarment(p.garment))
    assert.equal(p.detail, undefined, '套用预设不应自动更改成片尺寸')
    const sections = presetIncludes(p)
    if (p.name === '合照自然精修') {
      assert.ok(!sections.includes('五官') && !sections.includes('身形'))
      assert.equal(p.guard, undefined)
    } else {
      assert.ok(sections.includes('五官') && sections.includes('身形'))
      assert.ok(p.guard?.enabled && p.guard.strength)
    }
    assert.deepEqual(selectPresetParts(p, sections), p)
    const color = selectPresetParts(p, ['基础调色', '调色细节'])
    assert.equal(color.portrait, undefined)
    assert.equal(color.garment, undefined)
    assert.equal(color.softExposure, true)
    assert.equal(color.values.brighten, undefined)
    const retained = selectPresetParts(p, ['衣物', '液化保护', '五官', '身形'])
    assert.deepEqual(retained.values, {})
    assert.equal(retained.portrait?.acne, undefined)
    assert.deepEqual(retained.garment, p.garment)
    assert.deepEqual(parsePresetFile('part.islook', serializePreset(retained)).preset, retained)
  }
  const highISO = set.find((p) => p.name === '高感婚宴精修')!
  assert.ok(highISO.develop?.neural && highISO.develop.model === 'drunet')
  assert.ok(!set[0].develop?.neural)
})

test('新预设只有受支持的真实几何项，左右联动对称，单项方案不动基础色调', () => {
  for (const p of parts) assert.deepEqual(p.values, {})
  for (const p of [...set, ...parts]) {
    if (!p.portrait) continue
    for (const key of portraitKeys) {
      const peer = pairs[key]
      if (peer) assert.equal(p.portrait[key], p.portrait[peer], p.name + ' ' + key)
    }
    for (const key of shapeKeys) {
      if (!p.portrait[key]) continue
      assert.ok(supportedFace(face, 1000, 1000, key), p.name + ' ' + key)
    }
    for (const key of bodyKeys) {
      if (!p.portrait[key]) continue
      assert.ok(supportedBody(pose, 1000, 1000, key), p.name + ' ' + key)
    }
  }
  for (const p of group('脸型五官')) {
    assert.ok(shapeKeys.some((k) => p.portrait?.[k]))
    assert.ok(!bodyKeys.some((k) => p.portrait?.[k]))
    if (['眉眼有神', '鼻翼轻收', '自然微笑'].includes(p.name)) assert.equal(p.guard, undefined)
    else assert.ok(p.guard?.enabled)
  }
  for (const p of group('体型体态')) {
    assert.ok(bodyKeys.some((k) => p.portrait?.[k]))
    assert.ok(!shapeKeys.some((k) => p.portrait?.[k]))
    assert.ok(p.guard?.enabled)
  }
  const cutOff = pose.slice(0, 17)
  assert.ok(supportedBody(cutOff, 1000, 1000, 'shoulderLift'))
  assert.ok(!supportedBody(cutOff, 1000, 1000, 'waist'))
  assert.ok(!supportedBody(cutOff, 1000, 1000, 'legLength'))
})

function recapture(p: Preset) {
  const image = copyValues(blank(), p)
  const map = pack(2, 2, 2, new Uint8Array(8))
  const matte = pack(2, 2, 1, new Uint8Array([0, 40, 180, 255]))
  image.mixer = p.mixer
  image.curves = p.curves
  image.lighting = p.lighting
  image.develop = p.develop
  if (p.portrait) image.portrait = changePortrait(undefined, { faces: [face], bodies: [pose] }, p.portrait)
  if (p.repair) image.repair = { ...p.repair, patches: [] }
  if (p.complexion) image.complexion = { ...p.complexion, patches: [] }
  if (p.garment) image.garment = { ...p.garment, map, custom: matte }
  if (p.guard) image.guard = { ...p.guard, matte, freeze: matte }
  if (p.semantic) image.semantic = { map, layers: p.semantic.map((region) => ({ ...region, custom: matte })) }
  return capturePreset(image, p.name)
}

test('保存为一个新模板再导入，保留可用参数并排除个人定位、笔刷、分割图与冻结区', () => {
  for (const p of [...set, ...parts]) {
    const exported = serializePreset(recapture(p))
    assert.doesNotMatch(exported, /landmarks|patches|payload|freeze|custom|people|bodies/)
    assert.deepEqual(parsePresetFile('one.islook', exported).preset, p)
  }
})

test('同一强度控制全套参数，关闭效果不改变原配方，下调强度保留保护范围', () => {
  const p = set[0],
    before = structuredClone(p)
  const half = scaledPreset(p, 50)
  assert.equal(half.values.exposure, Math.round(p.values.exposure! * 50) / 100)
  assert.equal(half.portrait?.slimFace, Math.round(p.portrait!.slimFace! / 2))
  assert.equal(half.portrait?.slimFaceRight, half.portrait?.slimFace)
  assert.equal(half.portrait?.shoulderLift, Math.round(p.portrait!.shoulderLift! / 2))
  assert.equal(half.develop?.luminance, Math.round(p.develop!.luminance / 2))
  assert.equal(half.garment?.wrinkles, Math.round(p.garment!.wrinkles! / 2))
  assert.equal(half.semantic?.[0].opacity, Math.round(p.semantic![0].opacity / 2))
  assert.deepEqual(half.guard, p.guard)
  assert.deepEqual(scaledPreset(p, 0), { name: p.name, values: {} })
  assert.deepEqual(p, before)
})

test('搜索能按功能组合找到同一款，生态预设只针对景物细节和颜色', () => {
  assert.ok(find('五官 体态 衣物 降噪').includes('红幕双人精修'))
  assert.ok(find('高感 降噪').includes('高感婚宴精修'))
  assert.ok(find('脸型 五官').includes('自然脸型'))
  assert.ok(find('姿态 身形').includes('肩颈舒展'))
  assert.ok(find('去灰尘').includes('深色西装'))
  assert.ok(find('头发').includes('发丝层次'))
  assert.equal(find('自然生态').length, 4)
  for (const p of group('自然生态')) {
    assert.equal(kindOf(p), 'color')
    assert.ok(p.develop?.amount || p.develop?.texture)
    assert.equal(p.portrait, undefined)
    assert.equal(p.guard, undefined)
    assert.equal(p.garment, undefined)
  }
})
