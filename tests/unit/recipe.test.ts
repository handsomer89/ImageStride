import assert from 'node:assert/strict'
import { guardDefaults } from '../../src/engine/guard/mask.ts'
import { lightingPreset } from '../../src/engine/lighting/settings.ts'
import { lensDefaults } from '../../src/engine/depth/lens.ts'
import { developDefaults } from '../../src/engine/develop/settings.ts'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { compileFunction } from 'node:vm'
import ts from 'typescript'
import {
  blank,
  isManual,
  markManualChanges,
  scaledPreset,
  syncEdit,
  type Edit,
  type Photo,
  type Preset,
} from '../../src/core/model.ts'
import { parseCube } from '../../src/engine/lut.ts'
import { backgroundDefaults } from '../../src/engine/masks/backdrop.ts'
import { backdropConfig } from '../../src/engine/masks/background.ts'
import { pack } from '../../src/engine/masks/raster.ts'
import { defaultRegion, regionConfig } from '../../src/engine/masks/semantic.ts'
import { updateComplexion } from '../../src/engine/portrait/complexion.ts'
import { repairFor, type RepairPatch } from '../../src/engine/portrait/repair.ts'
import { valuesFor } from '../../src/engine/portrait/settings.ts'
import { registerPortraitCanvas } from '../../src/engine/portrait/source.ts'
import type { Landmarks, Point, PortraitEdit } from '../../src/engine/portrait/types.ts'
import type { Effects } from '../../src/features/editor/recipe.ts'

// The two renderer modules use Vite extensionless imports and transitively load
// browser workers. Compile only these checked-in modules in memory. Inject I/O
// per test, leaving real edit, geometry, patch encoding and merge logic intact.
function load<T>(file: string, mocks: Record<string, unknown>, globals = {}): T {
  const url = new URL('../../src/' + file + '.ts', import.meta.url)
  const require = createRequire(url)
  const { outputText } = ts.transpileModule(readFileSync(url, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const run = compileFunction(outputText, ['require', 'exports'], {
    filename: file,
    contextExtensions: [globals],
  })
  const exports = {}
  run((id: string) => mocks[id] ?? require(/\.(ts|mjs)$/.test(id) ? id : id + '.ts'), exports)
  return exports as T
}

function face(x = 0.25, size = 0.2): Point[] {
  const points = Array.from({ length: 478 }, () => ({ x, y: 0.3 }))
  points[10].y -= size / 2
  points[152].y += size / 2
  points[234].x -= size / 2
  points[454].x += size / 2
  return points
}

function portrait(...faces: Point[][]): PortraitEdit {
  return { landmarks: { faces, bodies: [] }, values: {}, manual: [], people: {}, bodies: {} }
}

const raster = (planes: number) => pack(1, 1, planes, new Uint8Array(planes).fill(128))
const patch = (face: number, planes = 6): RepairPatch => ({
  face,
  x: face / 2,
  y: 0,
  w: 0.5,
  h: 0.5,
  map: raster(planes),
  count: 1,
})
const neural = { mode: 'neural', protect: true } as const
const tone = { strength: 65, texture: 40 }
const lut = parseCube('LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1')

function studio(points: Landmarks = { faces: [face()], bodies: [] }, compact = false) {
  const reads: string[] = [],
    inferred: string[] = [],
    detections: unknown[] = [],
    edges: number[] = []
  const masks = { map: raster(6), matte: raster(1), depth: raster(1) }
  const models = {
    method: () => 'matte',
    installed: (_id?: string) => true,
    infer: async (key: string, image: ImageData) => {
      inferred.push(key)
      const n = image.width * image.height
      return key === 'tone'
        ? { blend: new Float32Array(n * 3).fill(0.5) }
        : { rgba: image.data, mask: new Uint8Array(n) }
    },
  }
  const context = {
    drawImage() {},
    getImageData: (_x: number, _y: number, width: number, height: number) => ({
      width,
      height,
      data: new Uint8ClampedArray(width * height * 4),
    }),
  }
  const document = { createElement: () => ({ getContext: () => context }) }
  const learned = load<typeof import('../../src/engine/portrait/learned.ts')>(
    'engine/portrait/learned',
    {
      '../../platform/models': models,
      './detect': {
        analyze: async (_src: unknown, _gpu: boolean, flags?: { facesOnly?: boolean }) => {
          detections.push(flags)
          return { points: flags?.facesOnly ? { ...points, bodies: [] } : points }
        },
      },
    },
    { document },
  )
  const maskIO = { separate: async () => masks.map, matteFor: async () => masks.matte }
  const scene = load<typeof import('../../src/features/editor/scene.ts')>('features/editor/scene', {
    '../../platform/models': models,
    '../../engine/portrait/learned': learned,
    '../../engine/masks/prepare': maskIO,
    '../../engine/depth/prepare': {
      depthFor: async () => {
        inferred.push('depth')
        return masks.depth
      },
    },
  })
  const recipe = load<typeof import('../../src/features/editor/recipe.ts')>('features/editor/recipe', {
    './scene': scene,
    '../../platform/desktop': { desktop: { compact } },
    '../../engine/portrait/learned': learned,
    '../../platform/models': models,
    '../../engine/masks/prepare': maskIO,
    '../../engine/render': {
      sourceFor: async (photo: Photo, edge: number) => {
        reads.push(photo.id)
        edges.push(edge)
        return cameraPreview(photo, edge)
      },
    },
  })
  function apply(edit: Edit, effects: Effects, protect = true, id = 'target', original?: HTMLCanvasElement) {
    const photo: Photo = {
      id,
      edit,
      width: 1000,
      height: 1000,
      name: id,
      exported: false,
      thumb: '',
    }
    return recipe.prepareEffects(photo, edit, effects, protect, false, () => {}, original)
  }
  return { ...recipe, apply, reads, edges, inferred, masks, models, detections }
}

function fit({ width, height }: { width: number; height: number }, edge: number) {
  const scale = Math.min(1, edge / Math.max(width, height))
  return { width: Math.round(width * scale), height: Math.round(height * scale) } as HTMLCanvasElement
}

function cameraPreview({ width, height }: { width: number; height: number }, edge: number) {
  const preview = fit({ width, height }, edge)
  // The sourceFor stub also provides an unscaled, oriented master for AI crops.
  registerPortraitCanvas(preview, { width, height } as HTMLCanvasElement)
  return preview
}

test('同一张合照的 2048 和 3072 预览、批量非当前图、临时导出按原片尺度处理小脸', async () => {
  for (const compact of [false, true]) {
    const s = studio(undefined, compact)
    const edit = { ...blank(), portrait: portrait(face(0.5, 138 / 6040)) }
    const photo = { id: 'group', width: 6040, height: 4032, edit } as Photo
    const preset: Preset = {
      name: '合影',
      values: {},
      portrait: { acne: 40, spots: 13, textureKeep: 27, rosy: 15 },
      repair: { mode: 'hybrid', protect: false },
      complexion: tone,
    }
    const edge = compact ? 2048 : 3072
    const preview = cameraPreview(photo, edge)
    let previewReads = 0
    const current = await s.prepareEffects(
      photo,
      edit,
      preset,
      false,
      false,
      () => {},
      null,
      async () => {
        previewReads++
        return preview
      },
    )
    assert.equal(previewReads, 1)
    assert.deepEqual(s.reads, [])
    const batch = await s.prepareEffects(photo, edit, preset, false, false, () => {})
    assert.deepEqual(s.reads, [photo.id])
    assert.deepEqual(s.edges, [edge])
    let exports = 0
    const full = fit(photo, 6040)
    const exportEdges: number[] = []
    const { prepareLook } = load<typeof import('../../src/features/export/prepareLook.ts')>(
      'features/export/prepareLook',
      {
        '../editor/recipe': s,
        '../../engine/render': {
          sourceFor: async () => {
            exports++
            return full
          },
          resize: (canvas: HTMLCanvasElement, size: number) => {
            exportEdges.push(size)
            return fit(canvas, size)
          },
        },
        '../../platform/models': s.models,
        '../presets/RequiredModels': { modelRequirements: () => [] },
      },
    )
    const plan = prepareLook({ id: 'test', preset, protect: false }, false)
    const exported = await plan.prepare(photo, new AbortController().signal, () => {})
    assert.equal(exports, 1)
    assert.equal(exported.decoded, full)
    assert.deepEqual(exportEdges, [edge])
    assert.deepEqual(batch, current)
    assert.deepEqual(exported.photo.edit, current.edit)
    assert.deepEqual(exported.warnings, [...current.issues])
    assert.deepEqual(s.detections, [])
    assert.equal(current.edit.portrait?.values.acne, 40)
    assert.equal(current.edit.portrait?.values.textureKeep, 27)
    assert.equal(current.edit.repair?.patches.length, 1)
    assert.equal(current.edit.complexion?.patches.length, 1)
    const patch = current.edit.repair!.patches[0]
    assert.equal(patch.map.w, Math.round(patch.w * photo.width))
    assert.equal(patch.map.h, Math.round(patch.h * photo.height))
    assert.ok(patch.map.w >= 207)
    assert.equal(current.edit.complexion!.patches[0].map.w, 512)
    assert.deepEqual(s.inferred, ['blemish', 'tone', 'blemish', 'tone', 'blemish', 'tone'])
    assert.equal(current.issues.size, 0)
  }
})

test('大幅相机的近景人脸保留归一化修饰范围，祛瑕最长 1280、匀肤固定 512', async () => {
  const s = studio()
  const edit = { ...blank(), portrait: portrait(face(0.5, 0.42)) }
  const photo = { id: 'large', width: 8256, height: 5504, edit } as Photo
  const result = await s.prepareEffects(
    photo,
    edit,
    { portrait: { acne: 40 }, repair: neural, complexion: tone },
    false,
    false,
    () => {},
  )
  const a = result.edit.repair!.patches[0]
  const b = result.edit.complexion!.patches[0]
  assert.equal(Math.max(a.map.w, a.map.h), 1280)
  assert.deepEqual([b.map.w, b.map.h], [512, 512])
  assert.deepEqual([a.x, a.y, a.w, a.h], [b.x, b.y, b.w, b.h])
  assert.ok(a.w > 0.62 && a.w < 0.64)
})

test('读取方向校正后的原片尺寸与图库不符时关闭位图并拒绝拉伸', async () => {
  let closed = 0
  const { sourceBitmap } = load<typeof import('../../src/engine/sourcePixels.ts')>(
    'engine/sourcePixels', {}, {
      createImageBitmap: async () => ({ width: 6040, height: 4032, close: () => closed++ }),
    },
  )
  const file = new Blob()
  await assert.rejects(sourceBitmap(file, 4032, 6040), /原片尺寸已变化/)
  const valid = await sourceBitmap(file, 6040, 4032)
  assert.equal(closed, 1)
  valid.close()
})

test('原片裁脸沿用创建该预览时的 RAW 解码、方向与镜像，不持有过期请求信号', async () => {
  const reads: unknown[][] = []
  const file = new Blob(['decoded frame'])
  let closed = 0
  type Register = typeof import('../../src/engine/portrait/source.ts').registerPortraitSource
  const registrations: Parameters<Register>[] = []
  const context = { drawImage() {}, fillRect() {}, translate() {}, scale() {}, rotate() {} }
  const { sourceFor } = load<typeof import('../../src/engine/render.ts')>(
    'engine/render',
    {
      './pipeline': {},
      './precision/input': { revisionOf: async () => '' },
      './detail': {},
      './develop/neural': {},
      './develop/reference': { rememberSourceNoise: () => {} },
      './portrait/source': {
        registerPortraitSource: (...args: Parameters<Register>) => registrations.push(args),
      },
      './workerClient': {},
      './layerMasters': {},
      '../platform/desktop': {},
      '../assets/summer.png?inline': {},
      '../assets/series.png?inline': {},
      '../platform/storage': {
        loadFile: async (...args: unknown[]) => {
          reads.push(args)
          return file
        },
      },
    },
    {
      document: { createElement: () => ({ getContext() { return { ...context, canvas: this } } }) },
      createImageBitmap: async () => ({ width: 6040, height: 4032, close: () => closed++ }),
    },
  )
  const edit: Edit = {
    ...blank(),
    rotation: 1,
    mirror: true,
    develop: { ...developDefaults, fbdd: 2, recover: true },
  }
  const photo = { id: 'portrait', width: 6040, height: 4032, raw: true, edit } as Photo
  const request = new AbortController()
  const preview = await sourceFor(photo, 2048, request.signal)
  request.abort()
  edit.develop = undefined
  assert.equal(closed, 1)
  const [registered, w, h, rotation, mirror, reload, first] = registrations[0]
  assert.equal(registered, preview)
  assert.deepEqual([w, h, rotation, mirror], [6040, 4032, 1, true])
  assert.equal(first, file)
  await reload()
  assert.deepEqual(reads, [
    ['portrait', 2, true, request.signal],
    ['portrait', 2, true],
  ])
  await sourceFor(photo, 340)
  await sourceFor(photo, 0)
  assert.equal(registrations.length, 1)
  assert.equal(closed, 3)
})

test('所有人脸都过小时仅混合模式保留经典部分，纯 AI 和原本手调不被替换', async () => {
  const s = studio()
  const base: Edit = { ...blank(), portrait: portrait(face(0.25, 0.024), face(0.75, 0.035)) }
  const request: Effects = {
    portrait: { acne: 36, spots: 17, textureKeep: 28, rosy: 11 },
    repair: { mode: 'hybrid', protect: true },
  }
  const fallback = await s.apply(base, request)
  assert.equal(fallback.edit.portrait?.values.acne, 36)
  assert.equal(fallback.edit.portrait?.values.spots, 17)
  assert.equal(repairFor(fallback.edit.repair, null).mode, 'classic')
  assert.deepEqual([...fallback.issues], ['人脸较小，已使用经典修补'])
  const pure = await s.apply(base, { ...request, repair: neural })
  assert.equal(pure.edit.portrait?.values.acne, undefined)
  assert.equal(pure.edit.portrait?.values.textureKeep, undefined)
  assert.equal(pure.edit.portrait?.values.rosy, 11)
  assert.deepEqual([...pure.issues], ['人脸较小，已跳过 AI 祛瑕'])
  const locked = structuredClone(base)
  locked.portrait!.manual = ['acne']
  locked.portrait!.values.acne = 84
  const kept = await s.apply(locked, request, false)
  assert.equal(kept.edit.portrait?.values.acne, 84)
  assert.equal(kept.edit.portrait?.values.spots, undefined)
  assert.equal(kept.edit.portrait?.values.rosy, 11)
  assert.ok(!kept.issues.has('人脸较小，已使用经典修补'))
  assert.deepEqual(s.inferred, [])
})

test('仍有可用人脸时只生成相应补丁，未把推理故障误当成尺寸问题', async () => {
  const s = studio()
  const base = { ...blank(), portrait: portrait(face(0.25, 0.024), face(0.75)) }
  const request: Effects = {
    portrait: { acne: 29, rosy: 10 },
    repair: { mode: 'hybrid', protect: true },
    complexion: tone,
  }
  const partial = await s.apply(base, request)
  assert.deepEqual(
    partial.edit.repair?.patches.map((p) => p.face),
    [1],
  )
  assert.deepEqual(
    partial.edit.complexion?.patches.map((p) => p.face),
    [1],
  )
  assert.equal(partial.edit.repair?.mode, 'hybrid')
  assert.deepEqual([...partial.issues], ['部分人脸较小，使用经典修补', '部分人脸较小，跳过匀肤'])
  assert.deepEqual(s.inferred, ['blemish', 'tone'])
  s.models.infer = async () => {
    throw Error('所选人脸太小或不够清晰，建议换用大图或手动点修')
  }
  const failed = await s.apply(base, request)
  assert.deepEqual([...failed.issues], ['祛瑕失败', 'AI 匀肤不可用'])
  assert.equal(failed.edit.portrait?.values.acne, undefined)
  assert.equal(failed.edit.portrait?.values.rosy, 10)
  assert.equal(failed.edit.repair, undefined)
  assert.equal(failed.edit.complexion, undefined)
})

test('只计算智能选区仍使用 1600 像素上限，不增加解码次数', async () => {
  for (const compact of [false, true]) {
    const s = studio(undefined, compact)
    await s.apply(blank(), { semantic: [{ ...defaultRegion, exposure: 0.5 }] })
    assert.deepEqual(s.edges, [1600])
    assert.deepEqual(s.reads, ['target'])
  }
})

test('上次同步的调整可再次更新，手改和旧项目仅保护相应组', async () => {
  const s = studio()
  const first: Preset = {
    name: '人像',
    values: {},
    lut,
    complexion: tone,
    semantic: [{ ...defaultRegion, bits: 8 }],
    background: { ...backgroundDefaults, quality: 'semantic' },
  }
  const result = await s.apply(blank(), first)
  assert.equal(result.issues.size, 0)
  const base: Edit = structuredClone(result.edit)
  const next: Preset = {
    ...first,
    lut: { ...lut, strength: 35 },
    complexion: { ...tone, strength: 37 },
    semantic: [{ ...defaultRegion, bits: 16 }],
    background: { ...first.background!, color: '#123456' },
  }
  const repeated = await s.apply(s.withPreset(base, next, true), next)
  assert.equal(repeated.edit.lut?.strength, 35)
  assert.equal(repeated.edit.complexion?.strength, 37)
  assert.equal(repeated.edit.semantic?.layers[0].bits, 16)
  assert.equal(repeated.edit.background?.color, '#123456')
  assert.equal(repeated.edit.background?.matte, base.background?.matte)
  assert.equal(repeated.edit.semantic?.map, base.semantic?.map)
  assert.deepEqual(s.inferred, ['tone'])
  assert.equal(base.lut?.strength, 100)
  const touched = markManualChanges(base, { ...base, lut: { ...lut, strength: 22 } })
  const protectedEdit = (await s.apply(s.withPreset(touched, next, true), next)).edit
  assert.equal(protectedEdit.lut?.strength, 22)
  assert.equal(protectedEdit.complexion?.strength, 37)
  const legacy = { ...base, syncedEffects: undefined }
  assert.deepEqual((await s.apply(legacy, next)).edit, legacy)
  assert.equal((await s.apply(legacy, next, false)).edit.lut?.strength, 35)
})

test('同步从目标原片生成数据，匀肤不丢弃同次检测到的姿态', async () => {
  const bodies = [[{ x: 0.5, y: 0.2 }]]
  const s = studio({ faces: [face()], bodies })
  const { edit, issues } = await s.apply(
    blank(),
    {
      complexion: tone,
      semantic: [defaultRegion],
      background: { ...backgroundDefaults, quality: 'semantic' },
    },
    true,
    'photo-B',
  )
  assert.equal(issues.size, 0)
  assert.deepEqual(s.reads, ['photo-B'])
  assert.equal(s.detections.length, 1)
  assert.deepEqual(edit.portrait?.landmarks.bodies, bodies)
  assert.equal(edit.semantic?.map, s.masks.map)
  assert.equal(edit.background?.matte, s.masks.matte)
})

test('跨照片同步只传参数，原图笔刷、坐标和人脸补丁不写入目标', async () => {
  const s = studio()
  const source: Edit = {
    ...blank(),
    portrait: portrait(face(0.8)),
    spots: [{ x: 0.7, y: 0.2, r: 0.01 }],
    repair: { ...neural, patches: [patch(0)] },
    semantic: { map: raster(6), layers: [{ ...defaultRegion, custom: raster(1), exposure: 0.5 }] },
    background: { ...backgroundDefaults, quality: 'semantic', matte: raster(1) },
  }
  source.values.exposure = 1
  source.portrait!.people[0] = { acne: 90 }
  const target = { ...blank(), spots: [{ x: 0.1, y: 0.4, r: 0.02 }] }
  const base = syncEdit(source, target, ['exposure'], false)
  const { edit, issues } = await s.apply(
    base,
    {
      semantic: source.semantic!.layers.map(regionConfig),
      background: backdropConfig(source.background!),
      portrait: { acne: 30 },
      repair: neural,
    },
    false,
  )
  assert.equal(issues.size, 0)
  assert.equal(edit.values.exposure, 1)
  assert.equal(edit.spots, target.spots)
  assert.equal(edit.semantic?.layers[0].custom, undefined)
  assert.equal(edit.semantic?.layers[0].exposure, 0.5)
  assert.equal(edit.semantic?.map, s.masks.map)
  assert.equal(edit.background?.matte, s.masks.matte)
  assert.equal(edit.portrait?.landmarks.faces[0][1].x, 0.25)
  assert.equal(valuesFor(edit.portrait, { face: 0 }).acne, 30)
  assert.notEqual(edit.repair?.patches[0].map, source.repair?.patches[0].map)
  assert.deepEqual(s.inferred, ['blemish'])
})

test('旧照片只有人脸定位时补全缺失姿态，不替换已有单人设置和人脸编号', async () => {
  const body = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.3 }))
  body[11] = { x: 0.62, y: 0.2 }
  body[12] = { x: 0.38, y: 0.2 }
  body[23] = { x: 0.58, y: 0.5 }
  body[24] = { x: 0.42, y: 0.5 }
  const s = studio({ faces: [face(0.75), face()], bodies: [body] })
  const p = portrait(face(), face(0.75))
  p.people[0] = { rosy: 20 }
  const { edit, issues } = await s.apply({ ...blank(), portrait: p }, { portrait: { waist: 36 } })
  assert.equal(issues.size, 0)
  assert.equal(edit.portrait?.values.waist, 36)
  assert.deepEqual(edit.portrait?.landmarks.bodies, [body])
  assert.equal(edit.portrait?.landmarks.faces, p.landmarks.faces)
  assert.deepEqual(edit.portrait?.people, p.people)
  assert.equal(s.detections.length, 1)
})

test('缺失五官与姿态时不写入无效参数，保留可用的皮肤调整', async () => {
  const s = studio({ faces: [[]], bodies: [] })
  const { edit, issues } = await s.apply(blank(), { portrait: { eyeSize: 42, waist: 27, rosy: 8 } })
  assert.equal(edit.portrait?.values.eyeSize, undefined)
  assert.equal(edit.portrait?.values.waist, undefined)
  assert.equal(edit.portrait?.values.rosy, 8)
  assert.equal(issues.size, 2)
})

test('手调祛痘受保护时，同步祛斑不切换算法或保痣选项', async () => {
  const s = studio()
  const p = portrait(face())
  p.values.acne = 80
  p.manual.push('acne')
  const base = { ...blank(), portrait: p, repair: { ...neural, patches: [patch(0)] } }
  const effects: Effects = { portrait: { acne: 30, spots: 40 }, repair: { mode: 'classic', protect: false } }
  const before = structuredClone(base)
  const { edit } = await s.apply(base, effects)
  assert.equal(edit.portrait?.values.acne, 80)
  assert.equal(edit.portrait?.values.spots, 40)
  assert.deepEqual(repairFor(edit.repair, null), neural)
  const forced = (await s.apply(base, effects, false)).edit
  assert.deepEqual(repairFor(forced.repair, null), effects.repair)
  assert.equal(forced.portrait?.values.acne, 30)
  assert.deepEqual(base, before)
})

test('同步算法时手调单人的经典祛瑕不变，其他人可切换 AI', async () => {
  const s = studio()
  const p = portrait(face(), face(0.75))
  p.people[0] = { acne: 75, spots: 75 }
  const base: Edit = { ...blank(), portrait: p }
  const { edit } = await s.apply(base, { portrait: { spots: 33 }, repair: neural })
  assert.equal(valuesFor(edit.portrait, { face: 0 }).spots, 75)
  assert.equal(valuesFor(edit.portrait, { face: 1 }).spots, 33)
  assert.equal(repairFor(edit.repair, 0).mode, 'classic')
  assert.deepEqual(repairFor(edit.repair, 1), neural)
})

test('补算新人物时保留小脸已有的修补和匀肤数据，只计算缺项', async () => {
  const s = studio()
  const base: Edit = {
    ...blank(),
    portrait: portrait(face(0.25, 0.02), face(0.75)),
    syncedEffects: ['complexion'],
    repair: { ...neural, people: { 0: { ...neural, protect: false } }, patches: [patch(0)] },
    complexion: { ...tone, people: { 0: { ...tone, strength: 38 } }, patches: [patch(0, 3)] },
  }
  const before = structuredClone(base)
  const { edit, issues } = await s.apply(base, { portrait: { acne: 40 }, repair: neural, complexion: tone })
  assert.equal(issues.size, 0)
  assert.deepEqual(s.inferred.sort(), ['blemish', 'tone'])
  for (const key of ['repair', 'complexion'] as const) {
    assert.deepEqual(edit[key]?.patches.map((p) => p.face).sort(), [0, 1])
    assert.equal(edit[key]?.patches.find((p) => p.face === 0)?.map, base[key]?.patches[0].map)
    assert.deepEqual(edit[key]?.people, base[key]?.people)
  }
  assert.deepEqual(base, before)
})

test('补丁和定位完整时只改强度，离线原片无需解码或重新推理', async () => {
  const s = studio()
  const base: Edit = {
    ...blank(),
    portrait: portrait(face()),
    syncedEffects: ['complexion'],
    repair: { ...neural, patches: [patch(0)] },
    complexion: { ...tone, patches: [patch(0, 3)] },
  }
  const { edit, issues } = await s.apply(base, {
    portrait: { acne: 26 },
    repair: neural,
    complexion: { strength: 41, texture: 20 },
  })
  assert.equal(issues.size, 0)
  assert.equal(edit.portrait?.values.acne, 26)
  assert.equal(edit.complexion?.strength, 41)
  assert.deepEqual(s.inferred, [])
  assert.deepEqual(s.detections, [])
  assert.deepEqual(s.reads, [])
})

test('仅匀肤过一个人时，保留个人设置并同步其他人的全局强度', async () => {
  const s = studio()
  const before: Edit = { ...blank(), portrait: portrait(face(), face(0.75)) }
  const people = { 0: { ...tone, strength: 88 } }
  const base = markManualChanges(before, {
    ...before,
    complexion: {
      ...tone,
      strength: 0,
      people,
      patches: [patch(0, 3)],
    },
  })
  const { edit } = await s.apply(base, { complexion: tone })
  assert.equal(edit.complexion?.strength, 65)
  assert.deepEqual(edit.complexion?.people, people)
  assert.ok(edit.complexion?.patches.some((p) => p.face === 1))
})

test('匀肤全局强度手动归零也保护，强制同步仅替换全局值', async () => {
  const s = studio()
  const { edit: first } = await s.apply(blank(), { complexion: tone })
  const personal = updateComplexion(first.complexion!, { ...tone, strength: 81 }, 0)
  const local = markManualChanges(first, { ...first, complexion: personal })
  assert.equal(isManual(local, 'complexion'), false)
  const off = updateComplexion(personal, { ...tone, strength: 0 }, null)
  const base = markManualChanges(local, { ...local, complexion: off })
  assert.equal(isManual(base, 'complexion'), true)
  const kept = await s.apply(base, { complexion: tone })
  assert.equal(kept.edit.complexion?.strength, 0)
  const forced = await s.apply(base, { complexion: tone }, false)
  assert.equal(forced.edit.complexion?.strength, 65)
  assert.equal(forced.edit.complexion?.people?.[0].strength, 81)
  assert.equal(isManual(forced.edit, 'complexion'), false)
  assert.deepEqual(s.inferred, ['tone'])
})

test('清空最后一个全局人像值时仍保留匀肤补丁对应的定位', async () => {
  const s = studio()
  const p = portrait(face(), face(0.75))
  p.values.spots = 55
  const base: Edit = {
    ...blank(),
    portrait: p,
    complexion: {
      ...tone,
      strength: 0,
      people: { 1: tone },
      patches: [patch(1, 3)],
    },
  }
  const { edit } = await s.apply(base, { portrait: { spots: 0 } }, false)
  assert.equal(valuesFor(edit.portrait).spots, 0)
  assert.deepEqual(edit.portrait?.landmarks, p.landmarks)
  assert.equal(edit.complexion, base.complexion)
})

test('单个模型不可用时保留旧修补，其他可用参数照常更新', async () => {
  const s = studio()
  s.models.installed = () => false
  const p = portrait(face(), face(0.75))
  p.values.acne = 19
  const base = { ...blank(), portrait: p, repair: { ...neural, patches: [patch(0)] } }
  const { edit, issues } = await s.apply(base, {
    portrait: { acne: 72, textureKeep: 37, rosy: 20 },
    repair: neural,
    lut,
  })
  assert.ok(issues.size > 0)
  assert.equal(edit.repair, base.repair)
  assert.equal(edit.portrait?.values.acne, 19)
  assert.equal(edit.portrait?.values.textureKeep, undefined)
  assert.equal(edit.portrait?.values.rosy, 20)
  assert.equal(edit.lut, lut)
})

test('推理失败后同一画布可以重试，已成功的补丁可供预览与应用复用', async () => {
  const s = studio()
  const original = { width: 1000, height: 1000 } as HTMLCanvasElement
  const edit = { ...blank(), portrait: portrait(face()) }
  const apply = () => s.apply(edit, { complexion: tone }, true, 'current', original)
  const infer = s.models.infer
  s.models.infer = async () => {
    throw Error('模型被中断')
  }
  const failed = await apply()
  assert.ok(failed.issues.size > 0)
  assert.equal(failed.edit.complexion, undefined)
  s.models.infer = infer
  const preview = await apply()
  const committed = await apply()
  assert.equal(preview.issues.size + committed.issues.size, 0)
  assert.equal(preview.edit.complexion?.patches.length, 1)
  assert.equal(preview.edit.complexion?.patches[0].map, committed.edit.complexion?.patches[0].map)
  assert.deepEqual(s.inferred, ['tone'])
  assert.deepEqual(s.reads, [])
})

test('追加选区保留笔刷和手动保护，最多八层，强度缩放不改预设原值', async () => {
  const s = studio()
  const custom = raster(1)
  const layers = Array.from({ length: 7 }, () => ({ ...defaultRegion, custom }))
  const base: Edit = { ...blank(), semantic: { map: raster(6), layers } }
  const preset: Preset = {
    name: '局部',
    values: {},
    lut,
    complexion: tone,
    portrait: { rosy: 40 },
    semantic: [{ ...defaultRegion, bits: 16, opacity: 80 }, defaultRegion],
  }
  const half = scaledPreset(preset, 50)
  assert.equal(half.lut?.strength, 50)
  assert.equal(half.complexion?.strength, 33)
  assert.equal(half.portrait?.rosy, 20)
  const { edit, issues } = await s.apply(base, { semantic: half.semantic, append: true })
  assert.ok(issues.size > 0)
  assert.equal(edit.semantic?.layers.length, 8)
  assert.equal(edit.semantic?.layers[0].custom, custom)
  assert.equal(edit.semantic?.layers[7].opacity, 40)
  assert.ok(isManual(edit, 'semantic'))
  assert.equal(preset.semantic?.[0].opacity, 80)
  assert.equal(base.semantic?.layers.length, 7)
})
test('跨格式套用 RAW 专属预设不清空已有细节，混合配方仍写入可用设置', async () => {
  const s = studio()
  const profile = { kind: 'portrait', amount: 80 } as const
  const source = { ...developDefaults, profile, recover: true as const }
  const old = { ...blank(), develop: { ...developDefaults, luminance: 54, blotches: 64, amount: 34 } }
  for (const develop of [source, { ...developDefaults, fbdd: 1 }, { ...source, fbdd: 2 }]) {
    const result = await s.apply(old, { develop }, false)
    assert.equal(result.edit.develop, old.develop)
    assert.equal(isManual(result.edit, 'develop'), true)
    assert.equal(result.issues.size, 1)
    assert.match([...result.issues][0], /非 RAW/)
  }
  const mixed = await s.apply(old, { develop: { ...source, colorNoise: 45, blotches: 30 } }, false)
  assert.deepEqual(mixed.edit.develop, { ...developDefaults, colorNoise: 45, blotches: 30 })
  assert.equal(mixed.issues.size, 0)
  assert.deepEqual(source.profile, profile)
  assert.equal(source.recover, true)
  const synced = await s.apply(mixed.edit, { develop: source }, true)
  assert.equal(synced.edit.develop, mixed.edit.develop)
  assert.equal(synced.issues.size, 1)
  const manual = await s.apply(old, { develop: source }, true)
  assert.equal(manual.edit.develop, old.develop)
  assert.equal(manual.issues.size, 0)
  // An explicit reset with no RAW-only fields still clears existing values.
  const reset = await s.apply(old, { develop: developDefaults }, false)
  assert.deepEqual(reset.edit.develop, developDefaults)
  s.models.installed = () => false
  const requested = { ...source, neural: 60, model: 'drunet' as const, colorNoise: 71 }
  const fallback = await s.apply(old, { develop: requested }, false)
  assert.deepEqual(fallback.edit.develop, {
    ...developDefaults,
    luminance: 35,
    colorNoise: 71,
    blotches: 43,
  })
  assert.equal(fallback.issues.size, 1)
  assert.match([...fallback.issues][0], /经典降噪/)
  assert.equal(requested.neural, 60)
  assert.equal(requested.recover, true)
  assert.deepEqual(s.reads, [])
})
test('自动背景保护尊重暂停、零力度、手动液化偏好和未勾选保护的旧预设', async () => {
  const s = studio()
  const source = { guard: guardDefaults }
  const held = { ...guardDefaults, matte: raster(1), freeze: raster(1) }
  for (const target of [
    { ...blank(), guardPaused: true as const },
    { ...blank(), guard: { ...held, enabled: false } },
    { ...blank(), guard: { ...held, strength: 0 } },
  ]) {
    const { edit, issues } = await s.apply(target, source, false)
    assert.equal(edit.guard, target.guard)
    assert.equal(edit.guardPaused, target.guardPaused)
    assert.equal(issues.size, 0)
  }
  const prior = { ...blank(), guard: { ...held, manual: false } }
  assert.equal((await s.apply(prior, source, false)).edit.guard?.manual, false)
  const old = await s.apply({ ...blank(), portrait: portrait(face()) }, { portrait: { slimFace: 35 } }, false)
  assert.equal(old.edit.guard, undefined)
  assert.deepEqual(s.reads, [])
})

test('自动背景保护仅对已选的预设步骤复用目标蒙版或已安装的备用分割', async () => {
  const s = studio()
  s.models.installed = (id) => id === 'segment'
  const source = { guard: guardDefaults }
  const result = await s.apply(blank(), source, false)
  assert.equal(result.edit.guard?.quality, 'semantic')
  assert.equal(result.edit.guard?.matte, s.masks.matte)
  assert.ok(result.issues.has('液化保护改用智能选区'))
  assert.deepEqual(s.reads, ['target'])
  s.models.installed = () => false
  const existing = {
    ...blank(),
    background: { ...backgroundDefaults, quality: 'semantic' as const, matte: raster(1) },
  }
  const copy = await s.apply(existing, source, false)
  assert.equal(copy.edit.guard?.matte, existing.background.matte)
  assert.ok(copy.issues.has('液化保护已复用本张人物蒙版'))
  const missing = await s.apply(blank(), source, false)
  assert.equal(missing.edit.guard, undefined)
  assert.ok(missing.issues.has('液化保护需要人物分割'))
  assert.deepEqual(s.reads, ['target'])
})

test('连续套用两款背景保护配方仍保留照片的手动液化例外', async () => {
  const s = studio()
  const held = { ...blank(), guard: { ...guardDefaults, matte: raster(1), manual: false } }
  const first = await s.apply(held, { guard: { ...guardDefaults, strength: 80 } }, false)
  const second = await s.apply(first.edit, { guard: { ...guardDefaults, strength: 66 } }, false)
  assert.equal(second.edit.guard?.strength, 66)
  assert.equal(second.edit.guard?.manual, false)
  assert.equal(second.edit.guard?.matte, held.guard.matte)
  assert.deepEqual(s.reads, [])
})

test('同一张目标照片复用深度和蒙版，预设不覆盖冻结区，无效的 RAW 选项单独跳过', async () => {
  const s = studio()
  const settings = lightingPreset('window', true)
  settings.lights[0].target = 'subject'
  const source = {
    lighting: settings,
    guard: guardDefaults,
    lens: lensDefaults,
    develop: { ...developDefaults, fbdd: 1, luminance: 52, colorNoise: 33 },
  }
  const freeze = raster(1)
  const original = { ...blank(), guard: { ...guardDefaults, matte: raster(1), freeze } }
  const result = await s.apply(original, source, false)
  assert.deepEqual(s.inferred, ['depth'])
  assert.deepEqual(s.reads, ['target'])
  assert.equal(result.edit.guard?.freeze, freeze)
  assert.equal(result.edit.lens?.depth, s.masks.depth)
  assert.equal(result.edit.lighting?.depth, s.masks.depth)
  assert.equal(result.edit.lens?.matte, result.edit.guard?.matte)
  assert.equal(result.edit.lighting?.matte, result.edit.guard?.matte)
  assert.equal(result.edit.develop?.fbdd, 0)
  assert.equal(result.edit.develop?.colorNoise, 33)
  assert.equal(source.develop.fbdd, 1)
  assert.equal(result.issues.size, 1)
  const manual = markManualChanges(result.edit, {
    ...result.edit,
    lens: { ...result.edit.lens!, strength: 9 },
  })
  const other = await s.apply(
    manual,
    { lens: { ...lensDefaults, strength: 95 }, lighting: { ...settings, strength: 7 } },
    true,
  )
  assert.equal(other.edit.lens?.strength, 9)
  assert.equal(other.edit.lighting?.strength, 7)
  assert.equal(other.issues.size, 0)
})
test('目标没有对应降噪和超清模型时保留其他参数，双三次放大不需安装', async () => {
  const s = studio()
  s.models.installed = () => false
  const develop = { ...developDefaults, model: 'drunet' as const, neural: 45, texture: -7 }
  const result = await s.apply(blank(), { detail: { strength: 35, model: 'quick' }, develop })
  assert.equal(result.issues.size, 2)
  assert.equal(result.edit.develop?.neural, 0)
  assert.equal(result.edit.develop?.texture, -7)
  assert.equal(result.edit.develop?.luminance, 26)
  assert.equal(result.edit.develop?.colorNoise, 36)
  assert.equal(result.edit.develop?.blotches, 32)
  assert.equal(result.edit.develop?.model, undefined)
  assert.equal(develop.neural, 45)
  assert.ok([...result.issues].some((line) => line.includes('经典降噪')))
  assert.equal(result.edit.detail, undefined)
  assert.equal(
    (await s.apply(blank(), { detail: { strength: 0, model: 'bicubic' } })).edit.detail?.model,
    'bicubic',
  )
})
