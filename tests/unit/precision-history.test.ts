import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { compileFunction } from 'node:vm'
import { sendJob } from '../../src/engine/precision/sendJob.ts'
import ts from 'typescript'
import { blank, type Edit, type Photo } from '../../src/core/model.ts'
import { portraitEdge } from '../../src/engine/analysisSize.ts'
import { rasters } from '../../src/engine/rasterBudget.ts'
import { effectBudget, precisionBytes } from '../../src/engine/previewMemory.ts'
import { GpuBudget, tileBytes } from '../../src/engine/precision/gpuBudget.ts'
import { RecentPhotos, recentPhotoBudget } from '../../src/engine/precision/recent.ts'
import { sameEdit } from '../../src/core/equality.ts'
import { decodeVariant, denoiseKey, developDefaults } from '../../src/engine/develop/settings.ts'
import { rememberLinearNoise } from '../../src/engine/develop/reference.ts'

function loadWorkspace(inputs: object) {
  const source = new URL('../../src/engine/precision/workspace.ts', import.meta.url)
  const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const api = {} as typeof import('../../src/engine/precision/workspace.ts')
  const globals = { window: globalThis, document: { createElement: () => ({ getContext: () => ({ drawImage() {} }) }) } }
  compileFunction(outputText, ['require', 'exports'], { contextExtensions: [globals] })(() => ({ ...inputs, GpuBudget, tileBytes, blank, precisionBytes, portraitEdge, sendJob }), api)
  return api
}

test('同一稳定网格撤销重做直接复用画布，草稿、不同设备、压力与失焦分别处理', async () => {
  const memory = { ramGiB: 16, availableGiB: 11 }
  const budget = { memory, edge: 2048, cache: true }
  const sensor = { data: new ArrayBuffer(6) }
  const rendered: number[] = []
  let complete = false
  let backend: import('../../src/engine/precision/pipeline.ts').PrecisionBackend = { kind: 'cpu', reason: 'disabled' }
  let reads = 0, parked = 0, trimmed = 0, edge = 0, deny = false
  class Worker {
    onmessage!: (event: object) => void
    postMessage(job: { source?: object; edge?: number; edit?: Edit; base?: boolean; draft?: boolean; park?: boolean }) {
      if (job.source) {
        assert.equal(job.source, sensor)
        edge = job.edge!
        this.onmessage({ data: { original: sensor, width: edge, height: 1000, noise: { y: 0, color: 0 } } })
      } else if (job.park) {
        this.onmessage({ data: { stable: { width: edge, height: 1000, data: new Uint16Array(3) } } })
      } else if (job.edit) {
        rendered.push(job.edit.values.exposure)
        const bitmap = { width: job.draft && !complete ? 512 : edge, height: 1000, close() {} }
        this.onmessage({ data: { original: job.base ? bitmap : undefined, edited: bitmap, backend, complete } })
      }
    }
    terminate() {}
  }
  const api = loadWorkspace({
    default: Worker, RecentPhotos, recentPhotoBudget, sameEdit, denoiseKey, effectBudget, decodeVariant, rememberLinearNoise,
    desktop: { compact: true, memoryProfile: 'auto' },
    sourceKey: () => 'raw', revisionOf: async () => 'r', connectNoise: () => undefined,
    fullSize: { run: (_: unknown, task: () => unknown) => task() },
    rasters: { retain(bytes: number) { parked += bytes; return () => { parked -= bytes } } },
    budgetFor: async () => budget,
    withPrecisionBudget: async (_: unknown, _signal: unknown, task: (budget: object) => unknown) => {
      if (deny) throw Error('可用内存不足')
      return task(budget)
    },
    openInput: async () => { reads++; return { source: sensor, revision: 'r' } },
    budgetFromSample: (_: unknown, sample: typeof memory) => ({ cache: sample.availableGiB > 4 }),
    rememberSource: () => ({ release() {}, trim() { trimmed++ } }),
  })
  const a = blank(), b = blank(), c = blank()
  b.values.exposure = 0.5
  c.values.exposure = 1
  const photo = { width: 6024, height: 4024, raw: true, edit: a } as Photo
  const history = new api.WorkspaceHistory()
  let canvas!: HTMLCanvasElement
  const open = () => new api.PrecisionWorkspace(photo, history, f => { canvas = f.processed }, assert.fail)
  let ws = open()
  const show = async (edit: Edit, draft = false, hardware = false) => {
    ws.render(edit, draft, hardware)
    await setImmediate()
    return canvas
  }
  const pressure = (availableGiB: number, background: boolean) => {
    const sample = { ...memory, availableGiB }
    history.pressure(0, background, sample)
    ws.pressure(sample, 0, background)
  }
  try {
    const first = await show(a)
    const draft = await show(b, true)
    const second = await show(c)
    assert.equal(await show(a), first)
    assert.equal(await show(c), second)
    assert.deepEqual(rendered, [0, 0.5, 1])
    assert.notEqual(await show(b), draft)
    assert.notEqual(await show(a, false, true), first)
    const before = parked
    pressure(11, true)
    assert.equal(trimmed, 0)
    pressure(11, false)
    await show(b, false, true)
    assert.ok(parked > before)
    pressure(2, false)
    assert.equal(parked, before)
    assert.equal(trimmed, 1)
    const allowance = history.undoBytes
    history.sample(memory)
    assert.equal(history.undoBytes, allowance, '切换照片的单次读数不能跳过渐进恢复')
    pressure(11, false)
    assert.ok(history.undoBytes > allowance)
    await show(a, false, true)
    assert.deepEqual(rendered, [0, 0.5, 1, 0.5, 0, 0.5, 0])
    backend = { kind: 'webgpu', adapter: 'A', intermediate: 'buffer' }
    const gpu = await show(b, false, true)
    backend = { ...backend, adapter: 'B' }
    await show(c, false, true)
    const other = await show(b, false, true)
    assert.notEqual(other, gpu, '更换适配器不能复用原设备画布')
    complete = true
    backend = { kind: 'webgpu', adapter: 'A', intermediate: 'buffer' }
    const firstGpu = await show(a, false, true)
    backend = { ...backend, adapter: 'B' }
    const done = await show(b, true, true)
    assert.equal(await show(b, false, true), done)
    assert.notEqual(await show(a, false, true), firstGpu, '提交完整草稿仍须清理上一设备的撤销缓存')
    complete = false
    backend = { kind: 'cpu', reason: 'device' }
    await show(c, true, true)
    await show(c, false, true)
    assert.notEqual(await show(b, false, true), other, '设备丢失后不能复用 GPU 撤销帧')
    backend = { kind: 'webgpu', adapter: 'B', intermediate: 'buffer' }
    const beforeLoss = await show(a, false, true)
    await show(b, false, true)
    backend = { kind: 'cpu', reason: 'device' }
    ws.render(c, false, true)
    assert.notEqual(await show(a, false, true), beforeLoss, '被抢占的任务报告设备丢失也必须重算')
    complete = true
    const changes = rendered.length
    ws.render(b, true, false)
    const committed = await show(structuredClone(b))
    assert.equal(rendered.length, changes + 1, '松手时若相同工作图在途只渲染一次')
    assert.equal(await show(b), committed)
    const ready = await show(c, true)
    assert.equal(await show(structuredClone(c)), ready, '完成的稳定画面可以直接提交')
    ws.render(b, true, false)
    const latest = structuredClone(c)
    latest.values.exposure = 1.5
    await show(latest)
    assert.equal(rendered.at(-1), 1.5, '过时草稿丢弃后使用最后的设置')
    const previous = await show(a)
    const current = await show(c)
    const turns = rendered.length
    ws.dispose(history)
    ws = open()
    assert.equal(await show(a), previous, '切走后直接撤销可取回同一工作图的上一步')
    assert.equal(await show(c), current)
    assert.equal(rendered.length, turns, '切回后撤销、重做不再启动显影')
    ws.dispose()
    assert.equal(parked, 0)

    // A returning view keeps its working grid even if the display demand changed.
    const park = () => history.store('raw', { revision: 'r', source: sensor, display: { bytes: 6,
      frame: { edit: a, processed: first, original: first, draft: false, hardware: false },
      proxy: { ready: Promise.resolve({ stable: { width: 1, height: 1, data: new Uint16Array(3) } }) } } }, 6)
    const spare = rasters.spare(memory)
    park()
    ws = open()
    assert.equal(rasters.spare(memory), spare - 12, '校验修订期间继续计入底片和工作图')
    ws.dispose(history)
    assert.equal(rasters.spare(memory), spare - 12, '取消切入仅归还一份缓存')
    ws = open()
    assert.equal(await show(a), first)
    const count = rendered.length
    for (const display of [3200, 6024, 640, 4096]) {
      ws.render(a, false, false, undefined, display)
      await setImmediate()
      assert.equal(canvas, first)
    }
    assert.equal(rendered.length, count, '倍率与屏幕像素变化不重建工作图或重放调色')
    assert.equal(rasters.spare(memory), spare)
    ws.dispose()
    park()
    deny = true
    ws = open()
    assert.equal(await show(a), first, '无新原片预算时仍复用已验证的工作图')
    assert.equal(reads, 1)
  } finally {
    ws.dispose()
    history.clear()
  }
  assert.equal(parked, 0)
})

test('浏览器没有内存采样时复用高精度设备探测，桌面明确收紧预算后再释放', async t => {
  const { WorkspaceHistory } = loadWorkspace({ RecentPhotos: class {}, effectBudget })
  const history = new WorkspaceHistory()
  const replies: { error?: string; retained?: number; complete?: boolean; hasSelected?: boolean }[] = []
  const worker = {
    onmessage: async (_: { data: unknown }) => {},
    postMessage: (data: typeof replies[number]) => replies.push(data),
  }
  function replace(target: object, key: string, value: unknown) {
    const old = Object.getOwnPropertyDescriptor(target, key)
    Object.defineProperty(target, key, { configurable: true, value })
    t.after(() => {
      if (old) Object.defineProperty(target, key, old)
      else Reflect.deleteProperty(target, key)
    })
  }
  let attempts = 0
  replace(navigator, 'gpu', { requestAdapter: async () => { attempts++; return null } })
  replace(globalThis, 'self', worker)
  replace(globalThis, 'OffscreenCanvas', class {
    getContext() {
      return {
        createImageData: (w: number, h: number) => ({ height: h, data: new Uint8ClampedArray(w * h * 4) }),
        putImageData() {},
      }
    }
    transferToImageBitmap() { return {} }
  })
  await import('../../src/engine/precision/previewWorker.ts')
  const send = (data: unknown) => worker.onmessage({ data })
  const stable = { width: 3, height: 2, scale: 1, data: new Uint16Array(18) }
  await send({ resume: { stable }, edge: 2048 })
  await send({ effects: history.initialEffects() })
  const render = async (draft: boolean) => {
    const edit = { ...blank(), develop: { ...developDefaults, luminance: 5 } }
    await send({ edit, draft, hardware: true, base: false })
    const result = replies.pop()!
    assert.equal(result.error, undefined)
    return result.retained
  }
  for (const draft of [false, true, false]) assert.equal(await render(draft), 0)
  assert.equal(attempts, 1)
  await send({ effects: 0 })
  for (const draft of [true, false, true, false]) assert.equal(await render(draft), 0)
  await send({ effects: tileBytes(stable.width, stable.height) - 1 })
  await render(false)
  assert.equal(attempts, 1)
  await send({ effects: history.initialEffects({ ramGiB: 16, availableGiB: 12 }) })
  assert.equal(await render(false), stable.data.byteLength)
  assert.equal(attempts, 2)
  await send({ resume: { stable, denoised: { key: 'ai', input: stable } }, edge: 2048 })
  for (const draft of [true, false]) {
    await send({ edit: blank(), draft, hardware: false, base: false })
    const next = replies.pop()!
    assert.equal(next.hasSelected, draft)
    assert.equal(next.complete, !draft, '关闭 AI 后不允许跳过最终清理')
  }
  const manualSource = { width: 61, height: 37, scale: 1, data: new Uint16Array(61 * 37 * 3) }
  await send({ resume: { stable: manualSource }, edge: 2048 })
  await send({ effects: 40 * 1024 ** 2 })
  const warp = { x: .4, y: .4, dx: .1, dy: .03, r: .13 }
  const renderManual = async (warps: Edit['warps']) => {
    await send({ edit: { ...blank(), warps }, draft: true, hardware: false, base: false })
    const result = replies.pop()!
    assert.equal(result.error, undefined)
    return result.retained
  }
  assert.equal(await renderManual([warp]), manualSource.data.byteLength * 2)
  assert.equal(await renderManual([warp, { ...warp, x: .5 }]), manualSource.data.byteLength * 2)
  await send({ effects: 0 })
  assert.equal(await renderManual([warp]), 0)
  await send({ effects: 40 * 1024 ** 2 })
  assert.equal(await renderManual([warp]), manualSource.data.byteLength * 2)
})

// Exercise the real workspace scheduler. Hold each worker reply until after
// a new history selection, without loading a model or an actual camera file.
test('高精度降噪撤回时取消过期任务，超时后同一工作区可重试且不重复解码', async () => {
  let reads = 0, terminated = 0, closed = 0, held = 0
  const memory = { ramGiB: 32, availableGiB: 12 }
  const budgets: number[] = []
  let onDecode: () => void
  const jobs: { edit: Edit; reply: (data: object) => void }[] = []
  const frames: Edit[] = []
  const errors: { message: string; pass?: string }[] = []
  class PreviewWorker {
    onmessage?: (event: { data: object }) => void
    postMessage(data: { edit?: Edit; effects?: number }) {
      if (data.effects !== undefined) {
        budgets.push(data.effects)
        return
      }
      const reply = (data: object) => this.onmessage!({ data })
      if (data.edit) jobs.push({ edit: data.edit, reply })
      else reply({ width: 64, height: 32 })
    }
    terminate() { terminated++ }
  }
  const inputs = {
    default: PreviewWorker, sameEdit, denoiseKey, effectBudget,
    RecentPhotos: class { take() {} resize() {} }, recentPhotoBudget: () => 0,
    fullSize: { run: (_: unknown, task: () => unknown) => task() },
    rasters: { retain(bytes: number) {
      held += bytes
      return () => { held -= bytes }
    } },
    sourceKey: () => 'photo',
    withPrecisionBudget: (_: unknown, _signal: unknown, task: (options: object) => unknown) =>
      task({ memory, edge: 2048 }),
    openInput: async () => { reads++; onDecode(); return { source: new Blob() } },
    connectNoise: (edit: Edit) => edit.develop?.neural ? {
      link: {}, failure: '推理超时', close: () => { closed++ },
    } : undefined,
  }
  const api = loadWorkspace(inputs)
  const original = blank()
  const neural = { ...blank(), develop: { ...developDefaults, neural: 65 } }
  const history = new api.WorkspaceHistory()
  const photo = { width: 64, height: 32, edit: original } as Photo
  const workspace = new api.PrecisionWorkspace(photo, history, frame => frames.push(frame.edit),
    (error, pass) => errors.push({ message: (error as Error).message, pass }))
  onDecode = () => workspace.pressure(memory, 0, false)
  const bitmap = { width: 64, height: 32, close() {} }
  const success = { original: bitmap, edited: bitmap, backend: { kind: 'cpu' } }
  try {
    workspace.render(neural, false, true)
    await setImmediate()
    workspace.pressure(memory, 0, false)
    assert.deepEqual(budgets, [effectBudget(memory, 0, false).effects], '新线程必须收到解码期间已采样的预算，之后同值不再重发')
    workspace.render(original, false, true)
    assert.equal(closed, 1)
    jobs.shift()!.reply({ error: 'AI 降噪失败' })
    await setImmediate()
    assert.deepEqual(errors, [])
    assert.equal(jobs[0].edit.develop, undefined)
    jobs.shift()!.reply(success)
    await setImmediate()
    assert.deepEqual(frames, [original])

    const ordinary = held
    workspace.render(neural, true, true)
    assert.equal(held, ordinary + photo.width * photo.height * 6)
    const prior = closed
    const shadows = { ...neural, values: { ...neural.values, shadows: 15 } }
    workspace.render(shadows, false, true)
    assert.equal(closed, prior, '松手并改变阴影时不应重启同一降噪')
    jobs.shift()!.reply({ error: 'AI 降噪失败' })
    await setImmediate()
    assert.equal(terminated, 0)
    assert.deepEqual(errors, [{ message: '推理超时', pass: denoiseKey(shadows, true) }])
    assert.equal(held, ordinary, '首次降噪超时后不保留空帧的预算')
    assert.equal(jobs.length, 0)
    workspace.render(shadows, false, true)
    jobs.shift()!.reply({ ...success, hasSelected: true })
    await setImmediate()
    assert.deepEqual(frames, [original, shadows])
    const retained = held
    workspace.render({ ...neural, develop: { ...neural.develop, neural: 75 } }, false, true)
    jobs.shift()!.reply({ error: 'AI 降噪失败', hasSelected: true })
    await setImmediate()
    assert.equal(held, retained, '替换模型失败仍需为上一份有效结果计费')
    assert.equal(reads, 1)

    workspace.render(neural, false, true)
    workspace.render(original, false, true)
    jobs.shift()!.reply(success)
    await setImmediate()
    assert.deepEqual(frames, [original, shadows], '迟到的 AI 结果不应覆盖新历史')
    jobs.shift()!.reply(success)
    await setImmediate()
    assert.deepEqual(frames, [original, shadows, original])

    const changed = { ...original, values: { ...original.values, exposure: 1 } }
    workspace.render(changed, false, true)
    workspace.pressure(memory, 0, true)
    let discarded = 0
    jobs.shift()!.reply({ edited: { ...bitmap, close() { discarded++ } }, backend: { kind: 'webgpu' } })
    await setImmediate()
    assert.equal(discarded, 1)
    assert.equal(frames.at(-1), original, '已撤销的 GPU 回包不能发布')
    assert.equal(jobs.length, 1)
    jobs.shift()!.reply({ edited: bitmap, backend: { kind: 'cpu', reason: 'memory' } })
    await setImmediate()
    assert.equal(frames.at(-1), changed)
  } finally {
    workspace.dispose()
  }
  assert.equal(terminated, 1)

  budgets.length = 0
  const background = new api.PrecisionWorkspace(photo, history, () => {}, assert.fail)
  onDecode = () => {
    background.pressure(memory, 0, false)
    background.pressure(memory, 0, true)
  }
  try {
    await setImmediate()
    assert.deepEqual(budgets, [0], '后台的零预算不能被解码前的旧采样覆盖')
  } finally {
    background.dispose()
  }
})
