import test from 'node:test'
import assert from 'node:assert/strict'
import { adjust, blank, groups, patchValues, type Edit, type Photo } from '../../src/core/model.ts'
import { developDefaults } from '../../src/engine/develop/settings.ts'
import { defaultFinish } from '../../src/engine/finishing/settings.ts'
import { guardDefaults } from '../../src/engine/guard/mask.ts'
import { lensDefaults } from '../../src/engine/depth/lens.ts'
import { lightDefaults, lightingDefaults } from '../../src/engine/lighting/settings.ts'
import { localDefaults } from '../../src/engine/localAdjust.ts'
import { parseCube } from '../../src/engine/lut.ts'
import { backgroundDefaults } from '../../src/engine/masks/backdrop.ts'
import { classicDetail } from '../../src/engine/masks/detail.ts'
import { pack } from '../../src/engine/masks/raster.ts'
import { defaultRegion, type RegionLayer } from '../../src/engine/masks/semantic.ts'
import { changePortrait, valuesFor } from '../../src/engine/portrait/settings.ts'
import { keepLandmarks } from '../../src/engine/portrait/subjects.ts'
import { adjustedPanels } from '../../src/features/editor/panelActivity.ts'

const sample: Photo = {
  id: 'test',
  name: 'test.jpg',
  width: 1024,
  height: 1024,
  thumb: '',
  exported: false,
  edit: blank(),
}
const mask = (...v: number[]) => pack(v.length, 1, 1, Uint8Array.from(v))
const map = pack(2, 1, 2, Uint8Array.from([6, 24, 255, 255])) // hair, clothes (no background)
const bad = { ...mask(255), payload: '!' }
const photo = (values: Partial<Edit> = {}) => ({ ...blank(), ...values })
function check(values: Partial<Edit>, ...names: string[]) {
  assert.deepEqual(adjustedPanels(photo(values), sample), new Set(names))
}

test('调整点只随本张照片的有效设置变化，历史标记与工具栏操作不点亮面板', () => {
  const original = photo({
    manual: ['exposure', 'smooth'],
    manualMixer: true,
    manualCurves: true,
    syncedEffects: ['guard', 'develop'],
    softExposure: false,
    rotation: 1,
    mirror: true,
    spots: [{ x: 0.25, y: 0.2, r: 0.01 }],
    crop: { x: 0.2, y: 0.3, w: 0.5, h: 0.5 },
    guard: { ...guardDefaults, matte: mask(255) },
  })
  const tone = patchValues(original, { exposure: 0.4 })
  const next = patchValues(tone, { smooth: 20 })
  const reset = patchValues(next, { exposure: 0 })
  check(original)
  check(next, '人像', '调色')
  check(reset, '人像')
  check(next, '人像', '调色')
  check(original)
  check(JSON.parse(JSON.stringify(reset)), '人像')
  check(patchValues(reset, { smooth: 0 }))
  for (const [index, group] of groups.entries())
    for (const key of group.keys) {
      const edit = patchValues(blank(), { [key]: 1 })
      if (index === 4) check(edit, '人像')
      else {
        check(edit, '调色')
        assert.deepEqual([...adjustedPanels(edit, sample, false)], ['调色'])
      }
    }
})

test('暗角、颗粒、原有锐化与超清放大共用调色标记，网页没有超清时不误报', () => {
  const mixed = patchValues(blank(), { grain: 21, vignette: 17, sharpness: 12 })
  check(mixed, '调色')
  const reset = patchValues(mixed, { sharpness: 0 }, false)
  check(reset, '调色')
  assert.deepEqual([...adjustedPanels(reset, sample, false)], ['调色'])
  check(patchValues(mixed, { grain: 0, vignette: 0 }, false), '调色')
  const enlarged = photo({ detail: { strength: 65 } })
  check(enlarged, '调色')
  assert.equal(adjustedPanels(enlarged, sample, false).size, 0)
})

test('调色区分 RAW 格式、主强度、备用参数和恒等 LUT', () => {
  check({ develop: { ...developDefaults, model: 'drunet', radius: 1.4, masking: 35, luminanceDetail: 15 } })
  for (const key of [
    'amount',
    'neural',
    'colorNoise',
    'luminance',
    'blotches',
    'brightDetail',
    'texture',
    'clarity',
    'dehaze',
  ]) {
    check({ develop: { ...developDefaults, [key]: 1 } }, '调色')
  }
  const raw = { ...sample, raw: true }
  const bayer = photo({ develop: { ...developDefaults, fbdd: 1 } })
  check(bayer)
  assert.deepEqual([...adjustedPanels(bayer, raw)], ['调色'])
  assert.equal(adjustedPanels(bayer, { ...raw, camera: { bayer: false } }).size, 0)
  const profile = photo({ develop: { ...developDefaults, profile: { kind: 'balanced', amount: 30 } } })
  check(profile)
  assert.deepEqual([...adjustedPanels(profile, raw)], ['调色'])
  const lut = (invert: boolean) =>
    parseCube(
      'LUT_3D_SIZE 2\n' +
        Array.from({ length: 8 }, (_, i) =>
          [0, 1, 2].map((shift) => ((invert ? 7 - i : i) >> shift) & 1).join(' '),
        ).join('\n'),
    )
  check({ lut: lut(false) })
  check({ lut: { ...lut(true), enabled: false } })
  check({ lut: { ...lut(true), strength: 0 } })
  check({ lut: { ...lut(true), data: '!' } })
  check({ lut: lut(true) }, '调色')
})

const face = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.3 }))
face[234] = { x: 0.39, y: 0.3 }
face[454] = { x: 0.61, y: 0.3 }
face[10] = { x: 0.5, y: 0.15 }
face[152] = { x: 0.5, y: 0.45 }
const body = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, visibility: 0 }))
body[11] = { x: 0.3, y: 0.42, visibility: 1 }
body[12] = { x: 0.7, y: 0.42, visibility: 1 }
body[23] = { x: 0.36, y: 0.82, visibility: 1 }
body[24] = { x: 0.64, y: 0.82, visibility: 1 }
const landmarks = { faces: [face], bodies: [body] }
const detected = keepLandmarks(blank(), landmarks)

test('识别人脸、保留纹理与选择修复方式不算调整，按实际单人覆盖和左右联动判断', () => {
  const portrait = { ...detected, values: { textureKeep: 85 } }
  const selected = { x: 0.5, y: 0.3, size: 0.2 }
  const edit = photo({ face: selected, portrait, repair: { mode: 'hybrid', protect: true, patches: [] } })
  check(edit)
  check(adjust(edit, { even: 20 }), '人像')
  check(adjust(adjust(edit, { even: 20 }), { even: 0 }))
  check({ portrait: { ...portrait, people: { 1: { skinBalance: 22 } } } })
  check({ portrait: { ...portrait, people: { 0: { skinBalance: 22 } } } }, '人像')
  check({ portrait: { ...portrait, values: { skinRedness: 10 }, people: { 0: { skinRedness: 0 } } } })
  check(
    {
      portrait: {
        ...portrait,
        values: { skinRedness: 10 },
        people: { 0: { skinRedness: 0 } },
        landmarks: { ...landmarks, faces: [face, face] },
      },
    },
    '人像',
  )
  check({ portrait: { ...portrait, values: { smallFace: 10 } } }, '人像')
  check({ portrait: { ...portrait, values: { waist: 50 }, landmarks: { faces: [face], bodies: [] } } })
  check({ portrait: { ...portrait, bodies: { 0: { waist: 20 } } } }, '人像')
  const group = { ...portrait, values: { shoulders: 18 } }
  check({ portrait: group }, '人像')
  check({ portrait: { ...group, bodies: { 0: { shoulders: 0 } } } })
  const leftOnly = changePortrait(group, landmarks, { shoulders: 0 }, { body: 0 })
  assert.equal(valuesFor(leftOnly, { body: 0 }).shouldersRight, 18)
  check({ portrait: leftOnly }, '人像')
})

test('AI 匀肤只统计产生了有效修饰并启用的贴图，空祛瑕不遮盖经典回退', () => {
  const patch = {
    face: 0,
    x: 0.4,
    y: 0.2,
    w: 0.2,
    h: 0.3,
    count: 1,
    map: pack(1, 1, 3, Uint8Array.from([128, 127, 128])),
  }
  const complexion = { strength: 50, texture: 35, patches: [patch] }
  check({ complexion }, '人像')
  check({ complexion: { ...complexion, people: { 0: { strength: 0, texture: 30 } } } })
  check({ complexion: { ...complexion, strength: 0, people: { 0: { strength: 10, texture: 30 } } } }, '人像')
  check({ complexion: { ...complexion, patches: [{ ...patch, count: 0 }] } })
  check({
    complexion: { ...complexion, patches: [{ ...patch, map: pack(1, 1, 3, new Uint8Array(3).fill(128)) }] },
  })
  const portrait = { ...detected, values: { acne: 45 } }
  const empty = { ...patch, count: 0, map: pack(1, 1, 6, new Uint8Array(6)) }
  check({ portrait, repair: { mode: 'neural', protect: true, patches: [empty] } })
  check({ portrait, repair: { mode: 'neural', protect: true, patches: [] } }, '人像')
  check({ portrait, repair: { mode: 'hybrid', protect: true, patches: [empty] } }, '人像')
})

test('衣物分区、选区清空、手绘补选与皮肤保护', () => {
  const garment = { map, range: 'all' as const, dyeHue: 32 }
  check({ garment })
  check({ garment: { ...garment, wrinkles: 25 } }, '衣物')
  check({ garment: { ...garment, wrinkles: 25, upperFine: 0, upperCoarse: 0, lowerFine: 0, lowerCoarse: 0 } })
  check({ garment: { ...garment, brightness: -10, custom: mask(255, 0) } })
  check({ garment: { ...garment, brightness: -10, custom: mask(0, 255) } }, '衣物')
  check({ garment: { ...garment, dye: 25, custom: mask(0, 0) } })
  check({ garment: { ...garment, dye: 25, custom: bad } })
  const manual = { ...garment, dye: 25, manual: true as const, map: pack(2, 1, 2, new Uint8Array(4)) }
  check({ garment: manual })
  check({ garment: { ...manual, custom: mask(255, 0) } }, '衣物')
})

test('混色、曲线与后调色排除全零、恒等曲线、无饱和度的色轮、暂停和零强度', () => {
  const mixer = [{ hue: 0, sat: 0, lum: 0 }]
  const finish = defaultFinish()
  finish.grade.shadows.hue = 304
  finish.grade.balance = 20
  check({
    mixer,
    curves: {
      rgb: [
        [0, 0],
        [54, 54],
        [255, 255],
      ],
      blue: [[1, 125]],
    },
    finish,
  })
  check(
    {
      mixer: [{ ...mixer[0], lum: -2 }],
      curves: {
        red: [
          [18, 18],
          [255, 255],
        ],
      },
    },
    '混色',
    '曲线',
  )
  const reverse: [number, number][] = [
    [0, 255],
    [255, 0],
  ]
  check({ curves: { rgb: reverse, red: reverse, green: reverse, blue: reverse } })
  finish.grade.shadows.saturation = 12
  check({ finish }, '后调色')
  check({ finish: { ...finish, enabled: false } })
  check({ finish: { ...finish, strength: 0 } })
})

test('局部校验有效类别、两路权重、反相手绘、擦除、不透明度和多选区', () => {
  const layer = { ...defaultRegion, exposure: 0.3 }
  const semantic = (...layers: RegionLayer[]) => ({ semantic: { map, layers } })
  check(semantic({ ...layer, bits: 1 }))
  check(semantic({ ...layer, bits: 1, invert: true }), '局部')
  check(semantic({ ...layer, bits: 62, invert: true }))
  check(semantic({ ...layer, opacity: 0 }, { ...layer, enabled: false }, defaultRegion))
  check(semantic({ ...layer, opacity: 0 }, layer), '局部')
  check(semantic({ ...layer, custom: mask(0, 0) }))
  check(semantic({ ...layer, invert: true, custom: mask(255, 255) }))
  check(semantic({ ...layer, bits: 1, custom: mask(0, 255) }), '局部')
  check(semantic({ ...layer, custom: mask(20) }))
  check(semantic({ ...layer, custom: { ...mask(0, 255), payload: '!' } }))
  check({ semantic: { map: { ...map, payload: '!' }, layers: [layer] } })
  const hair = { ...defaultRegion, hairTexture: 45 }
  check(semantic({ ...hair, custom: mask(0, 255) }))
  check(semantic({ ...hair, custom: mask(255, 0) }), '局部')
  check(semantic({ ...hair, hairTexture: 0, bodyBright: 20 }))
  check({ local: { ...localDefaults, feather: 70, invert: true } })
  check({ local: { ...localDefaults, kind: 'linear', x: 100, feather: 0, temp: 20 } })
  check({ local: { ...localDefaults, kind: 'linear', x: 0, angle: 29, feather: 0, invert: true, temp: 20 } })
  const radial = { ...localDefaults, rx: 100, ry: 100, angle: 44, invert: true, feather: 0, temp: 30 }
  check({ local: radial })
  check({ local: { ...radial, feather: 80 } }, '局部')
  check({ local: { ...localDefaults, kind: 'luminance', low: 0, high: 100, invert: true, saturation: 35 } })
  check({ local: { ...localDefaults, temp: -2 } }, '局部')
})

test('抠图和分区光影要求有效背景、人物或面部，单独深度图和关闭的光源不点亮', () => {
  const background = { ...backgroundDefaults, quality: 'matte' as const, matte: mask(255, 0) }
  check({ background }, '背景')
  check({ background: { ...background, mode: 'blur', blur: 0 } })
  check({ background: { ...background, mode: 'transparent', matte: mask(255) } })
  check({ background: { ...background, matte: bad } })
  check({ lighting: { ...lightingDefaults, useDepth: true, depth: mask(0), lights: [] } })
  check({ lighting: { ...lightingDefaults, enabled: false } })
  check({ lighting: { ...lightingDefaults, strength: 0 } })
  check({
    lighting: {
      ...lightingDefaults,
      lights: [
        { ...lightDefaults, enabled: false },
        { ...lightDefaults, intensity: 0 },
      ],
    },
  })
  check({ lighting: lightingDefaults }, '光影')
  const light = (target: 'subject' | 'background' | 'faces') => ({
    ...lightingDefaults,
    lights: [{ ...lightDefaults, target }],
  })
  check({ lighting: light('subject') })
  check({ lighting: { ...light('subject'), matte: mask(0) } })
  check({ lighting: { ...light('subject'), matte: mask(255) } }, '光影')
  check({ lighting: { ...light('background'), matte: mask(255) } })
  check({ lighting: light('faces') })
  check({ lighting: light('faces'), portrait: detected }, '光影')
})

test('镜头虚化按焦内、前后景、主体保护及画笔判断，导出超清按裁后大小判断', () => {
  const lens = { ...lensDefaults, depth: mask(128, 255), plane: 50 }
  check({ lens }, '光影')
  check({ lens: { ...lens, enabled: false } })
  check({ lens: { ...lens, strength: 0 } })
  check({ lens: { ...lens, foreground: 0 } })
  check({ lens: { ...lens, paint: mask(0, 0) } })
  check({ lens: { ...lens, matte: mask(255, 255) } })
  check({ lens: { ...lens, matte: mask(255, 255), paint: mask(255, 128) } }, '光影')
  check({ lens: { ...lens, depth: bad } })
  check({ lens: { ...lens, depth: mask(127, 128), point: { x: 0.2, y: 0.5 } } })
  check({ detail: classicDetail }, '调色')
  const large = { ...sample, width: 6000, height: 4000 }
  const active = photo({ detail: classicDetail })
  assert.equal(adjustedPanels(active, large).size, 0)
  const cropped = { ...active, crop: { x: 0, y: 0, w: 0.5, h: 0.5 } }
  assert.deepEqual([...adjustedPanels(cropped, large)], ['调色'])
})
