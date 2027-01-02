import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { compileFunction } from 'node:vm'
import ts from 'typescript'
import {
  blank,
  isManual,
  markManualChanges,
  scaledPreset,
  type Edit,
  type Photo,
  type Preset,
} from '../../src/core/model.ts'
import { parsePresetFile, serializePreset } from '../../src/core/presetFiles.ts'
import { capturePreset } from '../../src/core/presets/capture.ts'
import { forDetailApply, regionChoices, selectRegions } from '../../src/features/presets/choiceGroups.ts'
import { guardDefaults } from '../../src/engine/guard/mask.ts'
import { recipeSummary } from '../../src/core/presets/feedback.ts'
import { manualGarment } from '../../src/engine/garment/settings.ts'
import { lightingPreset } from '../../src/engine/lighting/settings.ts'
import { lensDefaults } from '../../src/engine/depth/lens.ts'
import { developDefaults } from '../../src/engine/develop/settings.ts'
import { backgroundDefaults } from '../../src/engine/masks/backdrop.ts'
import { pack, type Raster } from '../../src/engine/masks/raster.ts'
import { defaultRegion } from '../../src/engine/masks/semantic.ts'
import { repairFor } from '../../src/engine/portrait/repair.ts'
import type { Point, PortraitEdit } from '../../src/engine/portrait/types.ts'

// Compile the actual Vite renderer modules, replacing only browser and model
// I/O. This exercises the real field eligibility and per-photo orchestration.
function source<T>(name: string, mocks: Record<string, unknown>): T {
  const path = new URL('../../src/' + name + '.ts', import.meta.url)
  const require = createRequire(path)
  const { outputText } = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const exports = {}
  compileFunction(outputText, ['require', 'exports'])(
    (id: string) => mocks[id] ?? require(/\.(ts|mjs)$/.test(id) ? id : id + '.ts'),
    exports,
  )
  return exports as T
}

function face(): Point[] {
  const points = Array.from({ length: 478 }, () => ({ x: 0.28, y: 0.28 }))
  points[10].y = 0.18
  points[152].y = 0.38
  points[234].x = 0.2
  points[454].x = 0.36
  return points
}
function body(): Point[] {
  const points = Array.from({ length: 33 }, () => ({ x: 0.28, y: 0.33 }))
  points[11] = { x: 0.42, y: 0.36 }
  points[12] = { x: 0.14, y: 0.36 }
  points[23] = { x: 0.38, y: 0.7 }
  points[24] = { x: 0.18, y: 0.7 }
  return points
}
function saved(faces: Point[][], bodies: Point[][]): PortraitEdit {
  return { values: {}, people: {}, bodies: {}, manual: [], landmarks: { faces, bodies } }
}
const classes = (garment: boolean) =>
  pack(3, 2, 2, Uint8Array.of(0, 0, 0, 0, garment ? 24 : 0, 0, 255, 255, 255, 255, 255, 255))
const custom = pack(3, 2, 1, Uint8Array.of(0, 0, 0, 0, 255, 0))

function setup() {
  const events: string[] = []
  const targetMap = classes(true)
  const anchorFace = face(),
    anchorPose = body()
  const state = {
    failFace: false,
    failPose: false,
    missingClothing: false,
    noSegmentation: false,
    failMatte: false,
    failDecode: false,
  }
  const models = {
    installed: (id: string) => ['face', 'pose-lite', 'segment'].includes(id),
    currentPlan: () => ({ face: true, group: false, pose: 'pose-lite' as const }),
    method: () => 'semantic',
    infer: () => {
      throw Error('no inference expected')
    },
  }
  const learned = source<typeof import('../../src/engine/portrait/learned.ts')>('engine/portrait/learned', {
    '../../platform/models': models,
    './detect': {
      analyze: async (
        _source: unknown,
        _gpu: boolean,
        options?: { facesOnly?: boolean; plan?: { face: boolean } },
      ) => {
        const wantFace = options?.plan?.face !== false
        const wantPose = !options?.facesOnly
        events.push(wantFace && wantPose ? 'both' : wantFace ? 'face' : 'pose')
        if ((wantFace && state.failFace) || (wantPose && state.failPose))
          throw Error('injected detection failure')
        return { points: { faces: wantFace ? [anchorFace] : [], bodies: wantPose ? [anchorPose] : [] } }
      },
    },
  })
  const classMaps: (Raster | undefined)[] = []
  const masks = {
    separate: async () => {
      events.push('segment')
      if (state.noSegmentation) throw Error('unavailable')
      return state.missingClothing ? classes(false) : targetMap
    },
    matteFor: async (_src: unknown, _gpu: boolean, _method: string, existing?: Raster) => {
      events.push('matte')
      classMaps.push(existing)
      if (state.failMatte) throw Error('injected matte failure')
      return custom
    },
  }
  const mocks = {
    '../../engine/portrait/learned': learned,
    '../../engine/masks/prepare': masks,
    '../../platform/models': models,
  }
  const scene = source<typeof import('../../src/features/editor/scene.ts')>('features/editor/scene', {
    ...mocks,
    '../../engine/depth/prepare': {
      depthFor: async () => {
        events.push('depth')
        return custom
      },
    },
  })
  const recipe = source<typeof import('../../src/features/editor/recipe.ts')>('features/editor/recipe', {
    ...mocks,
    '../../platform/desktop': { desktop: { compact: false } },
    './scene': scene,
    '../../engine/render': {
      sourceFor: async (photo: Photo) => {
        events.push('read ' + photo.id)
        if (state.failDecode) throw Error('injected decode failure')
        return { width: 1024, height: 1024 }
      },
    },
  })
  async function apply(preset: Preset, base: Edit = blank(), protect = true) {
    const photo = { id: 'target', width: 1024, height: 1024, edit: base } as Photo
    return recipe.prepareEffects(
      photo,
      recipe.withPreset(base, preset, protect),
      preset,
      protect,
      false,
      () => {},
    )
  }
  return { state, events, targetMap, classMaps, anchorFace, anchorPose, apply, ...recipe }
}
const hybrid = { mode: 'hybrid', protect: true } as const
const mix: Preset = {
  name: '全套参数',
  values: { exposure: 0.25, even: 17 },
  softExposure: true,
  portrait: { acne: 12, textureKeep: 55, skinYellow: 26, smallFace: 7, waist: 12 },
  repair: hybrid,
  garment: { white: 8, upperCoarse: 40, saturation: -5 },
  semantic: [{ ...defaultRegion, bits: 2, exposure: 0.15 }],
  guard: { ...guardDefaults, quality: 'semantic' },
  background: { ...backgroundDefaults, quality: 'semantic' },
  lighting: lightingPreset('window', true),
  lens: lensDefaults,
  develop: { ...developDefaults, luminance: 18, colorNoise: 25 },
}

test('一键修图只解码和识别一次，共用目标类别图、深度与蒙版，混合模式缺少网络时仍有经典修补', async () => {
  const s = setup()
  const old = structuredClone(mix)
  const { edit, issues } = await s.apply(mix)
  assert.deepEqual(s.events, ['read target', 'both', 'segment', 'matte', 'depth'])
  assert.deepEqual([...issues], ['缺少 AI 祛瑕，已保留经典部分'])
  assert.equal(edit.portrait?.values.acne, 12)
  assert.equal(edit.portrait?.values.textureKeep, 55)
  assert.equal(repairFor(edit.repair, null).mode, 'classic')
  assert.equal(edit.portrait?.values.smallFace, 7)
  assert.equal(edit.portrait?.values.waist, 12)
  assert.equal(edit.portrait?.values.skinYellow, 26)
  assert.equal(edit.develop?.luminance, 18)
  assert.equal(edit.values.exposure, 0.25)
  assert.equal(edit.semantic?.map, s.targetMap)
  assert.equal(edit.garment?.map, s.targetMap)
  assert.equal(edit.garment?.upperCoarse, 40)
  assert.equal(edit.guard?.matte, edit.background?.matte)
  assert.equal(edit.lens?.depth, edit.lighting?.depth)
  assert.equal(s.classMaps[0], s.targetMap)
  assert.deepEqual(mix, old)
})

test('人脸和姿态入口各自异常时保留可计算部分，禁止将联合识别异常变为全套失败', async () => {
  for (const failPose of [true, false]) {
    const s = setup()
    s.state.failPose = failPose
    s.state.failFace = !failPose
    const { edit, issues } = await s.apply(mix)
    const values = edit.portrait?.values
    assert.ok(issues.has(failPose ? '未定位到身形，已跳过身形调整' : '未定位到人脸，已跳过面部调整'))
    assert.deepEqual(s.events.slice(0, 4), ['read target', 'both', 'pose', 'face'])
    assert.equal(values?.waist, failPose ? undefined : 12)
    assert.equal(values?.skinYellow, failPose ? 26 : undefined)
    assert.equal(values?.smallFace, failPose ? 7 : undefined)
    assert.equal(edit.garment?.white, 8)
    assert.equal(edit.values.even, 17)
  }
})

test('双人合照仅右臂未达到原有可见度门槛时，保留左臂、肩腰和脸部，局部失败不报整张失败', async () => {
  const s = setup()
  const half = body()
  half[13] = { x: 0.43, y: 0.5, visibility: 0.59 }
  half[14] = { x: 0.13, y: 0.5, visibility: 0.6 }
  const other = structuredClone(half)
  const base = { ...blank(), portrait: saved([face(), face()], [half, other]) }
  const look: Preset = {
    name: '合照',
    values: { exposure: 0.17 },
    portrait: { arms: 8, armsRight: 8, shoulders: 7, shouldersRight: 7, waist: 9, smallFace: 8 },
  }
  const { edit, issues } = await s.apply(look, base)
  assert.deepEqual([...issues], ['右臂定位不足，已跳过'])
  assert.equal(edit.portrait?.values.arms, 8)
  assert.equal(edit.portrait?.values.armsRight ?? 0, 0)
  assert.equal(edit.portrait?.values.shouldersRight, 7)
  assert.equal(edit.portrait?.values.waist, 9)
  assert.equal(edit.portrait?.values.smallFace, 8)
  assert.deepEqual(s.events, [])
  assert.equal(recipeSummary(1, [issues]), '右臂定位不足，已跳过 · 其余可用调整已应用')
  assert.doesNotMatch(recipeSummary(0, [issues]), /已应用/)

  other[13].visibility = 0.6
  const partial = await s.apply(look, base)
  assert.equal(partial.edit.portrait?.values.armsRight, 8)
  assert.deepEqual([...partial.issues], ['部分人物右臂定位不足，仅调整可用部位'])
  half[13].visibility = 0.6
  assert.equal((await s.apply(look, base)).issues.size, 0)
  assert.deepEqual(s.events, [])
})

test('明确清零、受保护的手调和未勾选的人像控制不制造定位警告', async () => {
  const s = setup()
  const p = saved([face()], [body()])
  p.manual = ['armsRight']
  p.values.armsRight = 17
  const base = { ...blank(), portrait: p }
  const look = { name: '仅半身', values: {}, portrait: { armsRight: 9, legLength: 0, waist: 11 } }
  const { edit, issues } = await s.apply(look, base)
  assert.equal(edit.portrait?.values.armsRight, 17)
  assert.equal(edit.portrait?.values.waist, 11)
  assert.equal(issues.size, 0)
  const invalid = { ...base, portrait: saved([[]], [body()]) }
  const missing = await s.apply(
    { ...look, portrait: { eyeSizeRight: 15, eyeHeightRight: 9, rosy: 13 } },
    invalid,
  )
  assert.deepEqual([...missing.issues], ['右眼定位不足，已跳过'])
  assert.equal(missing.edit.portrait?.values.rosy, 13)
})

test('批量只提示一次，按受影响照片数聚合同类问题，并限制高频提示长度', () => {
  const arm = '右臂定位不足，已跳过'
  const fallback = '缺少 AI 祛瑕，已保留经典部分'
  assert.equal(recipeSummary(2, [new Set(), new Set()]), '已应用到 2 张照片，可逐张撤销')
  assert.equal(recipeSummary(0, [new Set()]), '没有需要更新的参数')
  const result = recipeSummary(5, [
    new Set([arm, fallback]),
    new Set([arm]),
    new Set(),
    new Set(),
    new Set([fallback]),
  ])
  assert.match(result, /已应用到 5 张照片，可逐张撤销 · 3 张有提示/)
  assert.match(result, /右臂定位不足，已跳过（2 张）/)
  assert.match(result, /已保留经典部分（2 张）/)
  const many = new Set(['一', '二', '三', '四', '五'])
  assert.match(recipeSummary(2, [many, new Set(['五'])]), /五 · 一（1 张） · 二（1 张） 等 5 项提示/)
})

test('仅识别或圈选衣物时沿用蒙版并套用预设，显式手调回 0 则保留手调', async () => {
  const s = setup()
  const look: Preset = { name: '西装', values: {}, garment: { white: 21, dye: 38, dyeHue: 240 } }
  for (const garment of [{ map: s.targetMap }, { ...manualGarment(3, 2), custom }]) {
    const before = { ...blank(), garment }
    assert.equal(isManual(before, 'garment'), false)
    const { edit, issues } = await s.apply(look, before)
    assert.equal(issues.size, 0)
    assert.equal(edit.garment?.white, 21)
    assert.equal(edit.garment?.map, garment.map)
    assert.equal(edit.garment?.dyeHue, 240)
    const reset = { ...before, garment: { ...garment, white: 0 } }
    assert.equal(isManual(reset, 'garment'), true)
    assert.equal((await s.apply(look, reset)).edit.garment, reset.garment)
  }
  assert.deepEqual(s.events, [])
})

test('归零、关闭的效果与已关闭灯光不触发无关模型，原有背景保护画笔和焦点仍在', async () => {
  const s = setup()
  s.state.failDecode = true
  const lamps = lightingPreset('natural', false)
  const faceLight = { ...lamps.lights[0], enabled: false, target: 'faces' as const }
  const subjectLight = { ...lamps.lights[0], intensity: 0, target: 'subject' as const }
  const look: Preset = {
    name: '普通室内光',
    values: {},
    portrait: { acne: 0, armsRight: 0 },
    guard: { ...guardDefaults, strength: 0 },
    lighting: { ...lamps, lights: [...lamps.lights, faceLight, subjectLight] },
    lens: { ...lensDefaults, strength: 0 },
  }
  const result = await s.apply(look)
  assert.equal(result.issues.size, 0)
  assert.equal(result.edit.lighting?.lights.length, 3)
  assert.equal(result.edit.lighting?.lights[1].enabled, false)
  const held = {
    ...blank(),
    guard: { ...guardDefaults, matte: custom, freeze: custom },
    lens: { ...lensDefaults, depth: custom, point: { x: 0.5, y: 0.5 }, plane: 0.5 },
    lighting: { ...lamps, depth: custom },
  }
  const cleared = await s.apply(
    { ...look, lighting: { ...lamps, useDepth: true, enabled: false } },
    held,
    false,
  )
  assert.equal(cleared.edit.guard?.strength, 0)
  assert.equal(cleared.edit.guard?.freeze, custom)
  assert.equal(cleared.edit.lens?.strength, 0)
  assert.equal(cleared.edit.lens?.point, held.lens.point)
  assert.equal(cleared.edit.lighting?.enabled, false)
  assert.equal(cleared.issues.size, 0)
  assert.deepEqual(s.events, [])
})

test('异常回退只补缺失的定位，既有编号、单人零值、肤色覆盖及手调项不会丢失', async () => {
  const s = setup()
  const p = saved([face(), face()], [])
  p.people[0] = { acne: 0, skinYellow: 0 }
  p.manual = ['smallFace']
  p.values.smallFace = 5
  s.state.failFace = true
  const { edit } = await s.apply(mix, { ...blank(), portrait: p })
  assert.deepEqual(s.events.slice(0, 3), ['read target', 'both', 'pose'])
  assert.ok(!s.events.includes('face'))
  assert.equal(edit.portrait?.landmarks.faces, p.landmarks.faces)
  assert.equal(edit.portrait?.landmarks.bodies[0], s.anchorPose)
  assert.deepEqual(edit.portrait?.people, p.people)
  assert.equal(edit.portrait?.values.smallFace, 5)
  assert.equal(edit.portrait?.values.waist, 12)
})

test('缺少纯 AI 祛瑕时不伪装为混合修复，也不以降级方式改掉已有手调', async () => {
  const s = setup()
  const p = saved([face()], [])
  p.values.acne = 49
  p.manual = ['acne']
  for (const forced of [true, false]) {
    const { edit } = await s.apply(mix, { ...blank(), portrait: p }, forced)
    assert.equal(edit.portrait?.values.acne, 49)
  }
  const result = await s.apply({ ...mix, repair: { mode: 'neural', protect: true } })
  assert.equal(result.edit.portrait?.values.acne, undefined)
  assert.equal(result.edit.portrait?.values.textureKeep, undefined)
  assert.equal(result.edit.portrait?.values.skinYellow, 26)
  assert.ok(result.issues.has('未安装 AI 祛瑕'))
})

test('衣物预设保留目标手绘蒙版和分界，自动选区不借用手绘占位图，覆盖仍尊重手动保护', async () => {
  const s = setup()
  const prior = {
    ...manualGarment(3, 2),
    custom,
    white: 41,
    divider: { from: 'left' as const, position: 0.58 },
  }
  const base = { ...blank(), garment: prior }
  const input: Preset = { name: '衣服', values: {}, garment: { white: 9 } }
  assert.equal(s.needsAnalysis(input), true)
  assert.equal((await s.apply(input, base)).edit.garment, prior)
  const forced = (await s.apply(input, base, false)).edit
  assert.equal(forced.garment?.white, 9)
  assert.equal(forced.garment?.map, prior.map)
  assert.equal(forced.garment?.custom, custom)
  assert.equal(forced.garment?.manual, true)
  assert.equal(forced.garment?.divider, prior.divider)
  assert.equal(isManual(forced, 'garment'), false)
  assert.deepEqual(s.events, [])
  const updated = markManualChanges(forced, { ...forced, garment: { ...forced.garment!, white: 28 } })
  assert.equal(isManual(updated, 'garment'), true)
  const again = await s.apply({ ...input, semantic: mix.semantic }, updated)
  assert.equal(again.edit.garment?.white, 28)
  assert.equal(again.edit.semantic?.map, s.targetMap)
  assert.notEqual(again.edit.semantic?.map, prior.map)
  assert.deepEqual(s.events, ['read target', 'segment'])
})

test('已有同图衣物分类可复用到智能选区，保护笔画和分界绝不随源图跨片传递', async () => {
  const s = setup()
  const prior = { ...blank(), garment: { map: s.targetMap, white: 14 } }
  const request = { name: '头发', values: {}, semantic: mix.semantic }
  const linked = await s.apply(request, prior)
  assert.equal(linked.edit.semantic?.map, s.targetMap)
  assert.deepEqual(s.events, [])
  const foreign = {
    ...manualGarment(3, 2),
    custom,
    range: 'dark' as const,
    white: 33,
    divider: { from: 'top' as const },
  }
  const result = await s.apply({ name: '旧库', values: {}, garment: foreign })
  assert.equal(result.edit.garment?.custom, undefined)
  assert.equal(result.edit.garment?.manual, undefined)
  assert.equal(result.edit.garment?.divider, undefined)
  assert.equal(result.edit.garment?.map, s.targetMap)
  assert.equal(result.edit.garment?.range, 'dark')
})

test('无衣物或分区不可用时不写假效果，不重复加载模型，仍保留调色与降噪', async () => {
  for (const unavailable of [true, false]) {
    const s = setup()
    s.state.missingClothing = true
    s.state.noSegmentation = unavailable
    const { edit, issues } = await s.apply(mix)
    assert.ok(issues.has(unavailable ? '衣物调整需要智能选区' : '未识别到衣物'))
    assert.equal(edit.garment, undefined)
    assert.equal(s.events.filter((key) => key === 'segment').length, 1)
    assert.equal(edit.values.exposure, 0.25)
    assert.equal(edit.develop?.colorNoise, 25)
  }
})

test('失败只在本次套用中记忆，换照片后可以重试，分区与抠图失败仍保留调色和身形', async () => {
  const s = setup()
  const input = { ...mix, lighting: undefined, lens: undefined, complexion: { strength: 36, texture: 65 } }
  s.state.failDecode = true
  const offline = await s.apply(input)
  assert.equal(offline.edit.values.exposure, 0.25)
  assert.deepEqual(s.events, ['read target'])

  s.state.failDecode = false
  s.state.failFace = true
  s.state.noSegmentation = true
  s.events.length = 0
  const missing = await s.apply(input)
  assert.equal(missing.edit.portrait?.values.waist, 12)
  assert.equal(missing.edit.complexion, undefined)
  assert.equal(missing.edit.background, undefined)
  assert.equal(missing.edit.guard, undefined)
  assert.ok(missing.issues.has('抠图不可用'))
  assert.ok(missing.issues.has('液化保护需要人物分割'))
  assert.deepEqual(s.events, ['read target', 'both', 'pose', 'face', 'segment'])

  s.state.failFace = false
  s.state.noSegmentation = false
  s.state.failMatte = true
  s.events.length = 0
  const badMatte = await s.apply(input)
  assert.equal(badMatte.edit.garment?.white, 8)
  assert.equal(badMatte.edit.guard, undefined)
  assert.deepEqual(s.events, ['read target', 'both', 'segment', 'matte'])

  s.state.failMatte = false
  s.events.length = 0
  const retried = await s.apply(input)
  assert.equal(retried.edit.background?.matte, custom)
  assert.equal(retried.edit.guard?.matte, custom)
  assert.deepEqual(s.events, ['read target', 'both', 'segment', 'matte'])
})

test('整套预设在读取前或读取中取消，不会提交部分调整或继续后续分区、光影与景深', async () => {
  const s = setup()
  const target = { id: 'target', width: 1024, height: 1024, edit: blank() } as Photo
  const original = structuredClone(target.edit)
  const capture = structuredClone(mix)
  const controller = new AbortController()
  const loaded = Promise.withResolvers<HTMLCanvasElement>()
  let reads = 0
  const run = () =>
    s.prepareEffects(
      target,
      s.withPreset(target.edit, mix, false),
      mix,
      false,
      false,
      () => {},
      null,
      () => {
        reads++
        return loaded.promise
      },
      controller.signal,
    )
  const pending = run()
  assert.equal(reads, 1)
  controller.abort()
  loaded.resolve({ width: 1024, height: 1024 } as HTMLCanvasElement)
  await assert.rejects(pending, { name: 'AbortError' })
  await assert.rejects(run(), { name: 'AbortError' })
  assert.equal(reads, 1)
  assert.ok(!s.events.some((event) => ['segment', 'matte', 'depth'].includes(event)))
  assert.deepEqual(target.edit, original)
  assert.deepEqual(mix, capture)
  const retry = await s.apply(mix, target.edit, false)
  assert.equal(retry.edit.garment?.white, 8)
  assert.equal(retry.edit.values.exposure, 0.25)
  assert.deepEqual(target.edit, original)
})

test('裁剪比例预计算、套用与同步一致，按目标裁剪后的尺寸判定超清，无需读取照片', async () => {
  const s = setup()
  const target = { width: 6000, height: 3000, edit: blank() } as Photo
  const p: Preset = { name: '一比二', values: {}, cropRatio: 0.5, detail: { model: 'bicubic', strength: 0 } }
  assert.equal(s.needsAnalysis(p), false)
  const planned = s.withPreset(target.edit, p, true, target)
  const base = s.withPreset(target.edit, p, true)
  const apply = (e: Edit, protect: boolean) => s.prepareEffects(target, e, p, protect, false, () => {})
  const [single, sync, repeat] = await Promise.all([
    apply(base, false),
    apply(target.edit, true),
    apply(planned, true),
  ])
  assert.deepEqual(single.edit.crop, { x: 0.375, y: 0, w: 0.25, h: 1 })
  assert.deepEqual(planned.crop, single.edit.crop)
  assert.deepEqual(single.edit, sync.edit)
  assert.deepEqual(single.edit, repeat.edit)
  assert.deepEqual(single.edit.detail, p.detail)
  assert.equal(single.issues.size, 0)
  assert.equal(target.edit.crop, null)
  const manual = { ...target.edit, crop: { x: 0, y: 0, w: 0.9, h: 1 } }
  const kept = await apply(manual, true)
  assert.equal(kept.edit.crop, manual.crop)
  assert.equal(kept.edit.detail, undefined)
  assert.ok(kept.issues.has('已保留手动裁剪') && kept.issues.has('超清尺寸超出上限'))
  assert.deepEqual(s.events, [])
})

test('直接导出与精修套用一致，保留手调曲线、双侧联动、独立单侧和明确的零值', async () => {
  const s = setup()
  const { prepareLook } = source<typeof import('../../src/features/export/prepareLook.ts')>(
    'features/export/prepareLook',
    {
      '../editor/recipe': s,
      '../../engine/render': {},
      '../../platform/models': { installed: () => true },
      '../presets/RequiredModels': { modelRequirements: () => [] },
    },
  )
  const head = face()
  head[33].x = 0.23
  head[133].x = 0.26
  head[263].x = 0.33
  head[362].x = 0.3
  const pose = body()
  pose[13] = { x: 0.43, y: 0.5 }
  pose[14] = { x: 0.13, y: 0.5 }
  const previous = saved([head], [pose])
  previous.values.armsRight = 11
  previous.manual = ['armsRight']
  const edit: Edit = { ...blank(), portrait: previous, curves: { rgb: [[0, 5], [255, 255]] }, manualCurves: true }
  const photo = { id: 'target', width: 1024, height: 1024, edit } as Photo
  const original = structuredClone(photo)
  const left = { forehead: 8, eyeDistance: 5, shoulders: 6, arms: 34 }
  const base = { name: '左右控制', values: {}, develop: { ...developDefaults, brightDetail: 72 } }
  const cases: Preset[] = [
    { ...base, portrait: left },
    { ...base, portrait: left, independentSides: true, curves: { luma: [[0, 0], [64, 51], [255, 255]] } },
    { ...base, portrait: { ...left, armsRight: 0, shouldersRight: 9 } },
  ]
  for (const input of cases) {
    const preset = parsePresetFile('controls.islook', serializePreset(input)).preset
    for (const protect of [false, true]) {
      const expected = await s.apply(scaledPreset(preset, 100), edit, protect)
      const plan = prepareLook({ id: 'm/0/controls', preset, protect }, false)
      const output = await plan.prepare(photo, new AbortController().signal, () => {})
      assert.deepEqual(output.warnings, [])
      assert.deepEqual(output.photo.edit, expected.edit)
      assert.deepEqual(output.photo.edit.curves, protect || !input.curves ? edit.curves : input.curves)
      assert.equal(output.photo.edit.manualCurves, protect || !input.curves)
      const values = output.photo.edit.portrait!.values
      assert.equal(
        values.armsRight,
        protect || input.independentSides ? 11 : (input.portrait?.armsRight ?? 34),
      )
      assert.equal(values.foreheadRight, input.independentSides ? 0 : 8)
      assert.equal(values.eyeDistanceRight, input.independentSides ? 0 : 5)
      assert.equal(values.shouldersRight, input.independentSides ? 0 : (input.portrait?.shouldersRight ?? 6))
      assert.equal(output.photo.edit.develop?.brightDetail, 72)
      assert.deepEqual(preset, input)
      assert.deepEqual(photo, original)
    }
  }
  assert.deepEqual(s.events, [])
})

test('明细只应用部分智能层时叠加在手调原层后，另存仅保存所选的配方', async () => {
  const s = setup()
  const original = [
    { ...defaultRegion, bits: 2, hairGloss: 42 },
    { ...defaultRegion, bits: 4, bodyBright: 17 },
    { ...defaultRegion, bits: 1, exposure: -0.55 },
  ]
  const selected: Preset = {
    name: '只选身体与背景',
    values: {},
    semantic: selectRegions(regionChoices(original), [2, 1]),
  }
  const action = forDetailApply(selected, original.length)
  assert.equal(action.append, true)
  assert.notEqual(action, selected)
  const hand = { ...defaultRegion, bits: 2, hairTexture: 35, custom }
  const base = { ...blank(), semantic: { map: s.targetMap, layers: [hand] } }
  for (const protect of [false, true]) {
    const { edit, issues } = await s.apply(action, base, protect)
    assert.equal(issues.size, 0)
    assert.equal(edit.semantic?.layers[0], hand)
    assert.deepEqual(edit.semantic?.layers.slice(1), original.slice(1))
    assert.equal(isManual(edit, 'semantic'), true)
    assert.equal('append' in edit, false)
    assert.equal('append' in capturePreset(edit, '再次提取'), false)
  }
  assert.deepEqual(s.events, [])
  assert.equal(base.semantic.layers.length, 1)
  assert.equal('append' in selected, false)
  assert.deepEqual(parsePresetFile('layers.islook', serializePreset(selected)).preset, selected)
  assert.throws(() => serializePreset(action), /未支持的字段/)
  assert.equal(forDetailApply(selected, 2).append, undefined)
  assert.equal(forDetailApply({ name: '仅调色', values: { temp: 3 } }, 3).append, undefined)
})

test('不同照片按可用空位分别叠加，满层不挤掉原层，手调保护与整组替换保持独立', async () => {
  const s = setup()
  const preset: Preset = {
    name: '补充选区',
    values: { exposure: 0.7 },
    semantic: [
      { ...defaultRegion, bits: 4, bodyBright: 27 },
      { ...defaultRegion, bits: 2, hairGloss: 12 },
    ],
  }
  const partial = forDetailApply(preset, 3)
  const complete = forDetailApply(preset, 2)
  const layers = Array.from({ length: 8 }, (_, i) => ({
    ...defaultRegion,
    custom,
    temp: i,
    enabled: i !== 0,
  }))
  const seven = { ...blank(), semantic: { map: s.targetMap, layers: layers.slice(0, 7) } }
  const eight = { ...blank(), semantic: { map: s.targetMap, layers } }
  const withRoom = await s.apply(partial, seven)
  assert.deepEqual(withRoom.edit.semantic?.layers, [...seven.semantic.layers, preset.semantic![0]])
  assert.deepEqual([...withRoom.issues], ['智能选区最多 8 层，已跳过末尾 1 层'])
  const full = await s.apply(partial, eight)
  assert.equal(full.edit.semantic, eight.semantic)
  assert.equal(full.edit.values.exposure, 0.7)
  assert.deepEqual([...full.issues], ['智能选区已满 8 层，未叠加新层'])
  const protectedEdit = await s.apply(complete, eight)
  assert.equal(protectedEdit.edit.semantic, eight.semantic)
  assert.deepEqual([...protectedEdit.issues], ['已保留手调的智能选区'])
  const replaced = await s.apply(complete, eight, false)
  assert.deepEqual(replaced.edit.semantic?.layers, preset.semantic)
  assert.equal(isManual(replaced.edit, 'semantic'), false)
  assert.equal(replaced.issues.size, 0)
  const synced = await s.apply(complete, { ...eight, syncedEffects: ['semantic'] })
  assert.deepEqual(synced.edit.semantic?.layers, preset.semantic)
  assert.equal(synced.issues.size, 0)
  assert.deepEqual(s.events, [])
})
