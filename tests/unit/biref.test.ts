import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { compileFunction } from 'node:vm'
import ts from 'typescript'
import { foreground, matte, normalizedRGB } from '../../desktop/ai/biref.cjs'
import { validRequest } from '../../desktop/ai/client.cjs'
import { definition } from '../../desktop/models/manifest.cjs'
import { parsePresetFile, serializePreset } from '../../src/core/presetFiles.ts'
import { presetPreferences, resolveChoice } from '../../src/core/strategies.ts'
import { backgroundDefaults } from '../../src/engine/masks/backdrop.ts'
import { replayCutout, subjectFromSquare, subjectSize } from '../../src/engine/masks/cutout.ts'
import { guardDefaults } from '../../src/engine/guard/mask.ts'
import { pack, unpack } from '../../src/engine/masks/raster.ts'
import { describePart } from '../../src/features/presets/effectContents.ts'
import type { ModelId } from '../../src/platform/modelTypes.ts'

const ids = ['biref', 'biref-lite'] as const
const only = (...ids: ModelId[]) => (id: ModelId) => ids.includes(id)

test('BiRefNet 仅接受两款固定版本的抠图模型，保持 MODNet 的尺寸约束', () => {
  const task = { task: 'matte', gpu: false, width: 5, height: 3, rgba: new Uint8Array(60) }
  for (const variant of ids) {
    const model = definition(variant)
    assert.equal(model.license, 'MIT')
    assert.equal(model.sources.length, 3)
    assert.equal(new URL(model.sources[0].url).hostname, 'www.modelscope.cn')
    for (const source of model.sources)
      assert.match(source.url, /\/resolve\/[0-9a-f]{40}\/onnx\/model_fp16\.onnx$/)
    assert.ok(validRequest({ ...task, variant }))
    assert.ok(!validRequest({ ...task, variant, task: 'faces' }))
    assert.ok(!validRequest({ ...task, variant, width: 2049, rgba: new Uint8Array(2049 * 3 * 4) }))
  }
  for (const variant of [undefined, 'matte', 'segment', 'biref.onnx', 'depth'])
    assert.ok(!validRequest({ ...task, variant }))
})

test('RGB 亚像素采样与标准化按通道排列，单像素边界可放大，logits 经 sigmoid 还原', () => {
  const pixels = Uint8Array.of(0, 0, 10, 255, 10, 80, 10, 255, 20, 40, 10, 255, 30, 0, 10, 255)
  const expected = [(15 / 255 - 0.485) / 0.229, (30 / 255 - 0.456) / 0.224, (10 / 255 - 0.406) / 0.225]
  assert.deepEqual(normalizedRGB(pixels, 2, 2, 1), Float32Array.from(expected))
  const one = normalizedRGB(pixels.subarray(0, 4), 1, 1, 3)
  assert.ok(one.every(Number.isFinite))
  for (const offset of [0, 9, 18]) assert.equal(one[offset], one[offset + 8])
  assert.deepEqual(foreground([-76, -1, 0, 1, 28]), Uint8ClampedArray.of(0, 69, 128, 186, 255))
  assert.throws(() => foreground([NaN]), /无效/)
  assert.throws(() => foreground([Infinity]), /无效/)
})

test('模拟两款 FP16 图的 float32 输入输出，拒绝多通道或尺寸异常的响应', async () => {
  const logits = new Float32Array(1024 * 1024)
  logits[0] = -10
  logits[1] = 10
  const output = { data: logits, dims: [1, 1, 1024, 1024] }
  const input = {
    width: 2, height: 1, rgba: new Uint8ClampedArray(8),
    tensor(data: Float32Array, width: number, height: number) {
      assert.deepEqual([data.length, width, height], [3 * 1024 ** 2, 1024, 1024])
      return data
    },
    session: {
      inputNames: ['input_image'],
      run: async (args: { input_image: Float32Array }) => {
        assert.ok(args.input_image instanceof Float32Array)
        return { output_image: output }
      },
    },
  }
  const result = await matte(input)
  assert.deepEqual(result.mask.slice(0, 3), Uint8ClampedArray.of(0, 255, 128))
  output.dims = [1, 2, 512, 1024]
  await assert.rejects(matte(input), /尺寸/)
})

test('通用和轻量图不共用计算会话，设备回退复用同一份已校验的输入', async () => {
  const url = new URL('../../desktop/ai/runtime.cjs', import.meta.url)
  const require = createRequire(url)
  const records: string[] = []
  let sessions = 0
  const inject: Record<string, unknown> = {
    'node:fs/promises': {
      readFile: async (id: string) => {
        records.push('read ' + id)
        return Buffer.from(id)
      },
    },
    '../models/manifest.cjs': {
      definition: (id: string) => ({
        bytes: id.length,
        sha256: createHash('sha256').update(id).digest('hex'),
      }),
    },
    'onnxruntime-node': {
      env: {},
      listSupportedBackends: () => [{ name: 'dml', bundled: true }],
      InferenceSession: {
        create: async (bytes: Buffer, options: { executionProviders: (string | { name: string })[] }) => {
          const model = bytes.toString()
          const ep = options.executionProviders[0]
          const backend = typeof ep === 'string' ? ep : ep.name
          records.push(backend + ' ' + model)
          assert.equal(sessions, 0)
          if (backend === 'dml' && model === 'biref-lite') throw Error('simulated driver error')
          sessions++
          return { model, release: async () => { sessions-- } }
        },
      },
    },
    './biref.cjs': {
      matte: ({ session }: { session: { model: string } }) => ({ model: session.model }),
    },
  }
  const module = { exports: {} as typeof import('../../desktop/ai/runtime.cjs') }
  const run = compileFunction(readFileSync(url, 'utf8'), ['require', 'module', 'process', 'console'])
  run((id: string) => inject[id] ?? require(id), module, { env: {} }, { warn() {} })
  const runtime = module.exports.createRuntime()
  const infer = (id: string) => runtime.infer({ task: 'matte', id, location: id, gpu: true, deviceIds: [0] })
  assert.equal((await infer('biref')).model, 'biref')
  assert.equal((await infer('biref')).backend, 'DirectML')
  const fallback = await infer('biref-lite')
  assert.ok(fallback.fallback && fallback.backend === 'CPU' && fallback.model === 'biref-lite')
  await runtime.clear()
  assert.equal(sessions, 0)
  assert.deepEqual(records, ['read biref', 'dml biref', 'read biref-lite', 'dml biref-lite', 'cpu biref-lite'])
})

test('通用优先，未安装时沿用精细抠图，显式选择轻量或快速分区优先于通用', () => {
  const quality = presetPreferences()
  const pick = (ready: ReturnType<typeof only>, prefs = quality) => resolveChoice('cutout', prefs, ready).active?.id
  const all = only(...ids, 'matte', 'segment')
  assert.equal(pick(all), 'biref')
  assert.equal(pick(only('matte', 'segment', 'biref-lite')), 'matte')
  assert.equal(pick(only('segment', 'biref-lite')), 'biref-lite')
  assert.equal(pick(only('segment')), 'semantic')
  assert.equal(pick(only()), undefined)
  assert.equal(pick(all, { cutout: 'biref-lite' }), 'biref-lite')
  assert.equal(pick(all, presetPreferences(true)), 'semantic')
  assert.equal(replayCutout('biref', only('matte', 'segment')), 'matte')
  assert.equal(replayCutout('biref-lite', only('segment')), 'semantic')
  assert.equal(replayCutout('matte', all), 'matte')
  for (const quality of ids) {
    const background = { ...backgroundDefaults, quality }
    const guard = { ...guardDefaults, quality }
    const recipe = { name: '练习', values: {}, background, guard }
    assert.deepEqual(parsePresetFile('test.islook', serializePreset(recipe)).preset, recipe)
    assert.ok(describePart(recipe).includes(quality === 'biref' ? '通用抠图' : '轻量抠图'))
    assert.throws(() => serializePreset({ ...recipe, background: { ...background, quality: 'custom' as never } }))
  }
})

// Compile the real renderer adapters with only their browser and model I/O
// replaced. This fixture does not import ONNX Runtime or open any images.
function load<T>(file: string, mocks: Record<string, unknown>, globals = {}): T {
  const url = new URL('../../src/' + file + '.ts', import.meta.url)
  const require = createRequire(url)
  const { outputText } = ts.transpileModule(readFileSync(url, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const exports = {}
  compileFunction(outputText, ['require', 'exports'], { contextExtensions: [globals] })(
    (id: string) => mocks[id] ?? require(id.endsWith('.ts') ? id : id + '.ts'),
    exports,
  )
  return exports as T
}

test('普通换底与 AI 背景复用同张前景，切换模型后重新计算，语义分区只补充 MODNet', async () => {
  const calls: string[] = []
  const square = new Uint8ClampedArray(1024 * 1024)
  for (let y = 0; y < 1024; y++) square.fill(255, y * 1024, y * 1024 + 512)
  assert.deepEqual(subjectSize({ width: 3000, height: 6000 }), { width: 768, height: 1536 })
  assert.throws(() => subjectFromSquare(square.slice(10), { width: 4, height: 2 }), /尺寸/)
  const desktop = {
    onModelEvent() {},
    modelList: async () => ({
      catalog: [],
      initial: [],
      states: [...ids, 'matte', 'segment'].map((id) => ({ id, state: 'ready' })),
    }),
    inference: async ({ variant, width, height }: { variant?: string; width: number; height: number }) => {
      calls.push(variant ?? 'matte')
      if (variant === 'biref') return { mask: square }
      if (variant === 'biref-lite') return { mask: square.map((v) => 255 - v) }
      return { mask: new Uint8ClampedArray(width * height).fill(255, 0, width) }
    },
  }
  const models = load<typeof import('../../src/platform/models.ts')>(
    'platform/models', { './desktop': { desktop } }, { localStorage: { getItem: () => null, setItem() {} } },
  )
  await models.initModels()
  const context = {
    drawImage() {},
    getImageData: (_x: number, _y: number, width: number, height: number) =>
      ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
  }
  const document = { createElement: () => ({ getContext: () => context }) }
  const image = { width: 5, height: 3, getContext: () => context } as unknown as HTMLCanvasElement
  const map = pack(1, 1, 2, new Uint8Array(2))
  const prepare = load<typeof import('../../src/engine/masks/prepare.ts')>('engine/masks/prepare', {
    '../../platform/models': models,
    '../portrait/detect': { segment: () => assert.fail('unexpected segmentation') },
    './subject': { subjectMatte: (_: unknown, existing: unknown, fine: unknown) => {
      assert.equal(existing, map)
      calls.push('fusion')
      return fine
    } },
  }, { document })
  const generation = load<typeof import('../../src/engine/generation/selection.ts')>('engine/generation/selection', {
    '../../platform/models': models, '../masks/prepare': prepare, '../render': {}, './sky': {}, './garment': {},
  })
  const original = await prepare.matteFor(image, true, 'biref', map)
  assert.equal(models.inferenceStats.matte?.variant, 'biref')
  assert.deepEqual([original.w, original.h], [5, 3])
  const person = await generation.initialMask(image, 'person', true)
  const background = await generation.initialMask(image, 'background', true)
  assert.deepEqual(person.alpha, unpack(original))
  assert.deepEqual(background.alpha, person.alpha.map((v) => 255 - v))
  assert.deepEqual(background.alpha.slice(0, 5), Uint8Array.of(0, 0, 128, 255, 255))
  assert.deepEqual(calls, ['biref'])
  models.setPreferences({ cutout: 'biref-lite' })
  const changed = await generation.initialMask(image, 'background', true)
  assert.equal(models.inferenceStats.matte?.variant, 'biref-lite')
  assert.deepEqual(changed.alpha.slice(0, 5), Uint8Array.of(255, 255, 128, 0, 0))
  await prepare.matteFor(image, true, 'matte', map)
  assert.equal(models.inferenceStats.matte?.variant, undefined)
  assert.deepEqual(calls, ['biref', 'biref-lite', 'matte', 'fusion'])
})
