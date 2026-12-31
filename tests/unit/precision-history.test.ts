import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { compileFunction } from 'node:vm'
import ts from 'typescript'
import { blank, type Edit, type Photo } from '../../src/core/model.ts'
import { rasters } from '../../src/engine/rasterBudget.ts'
import { effectBudget } from '../../src/engine/previewMemory.ts'
import { GpuBudget, tileBytes } from '../../src/engine/precision/gpuBudget.ts'
import { RecentRaw, recentRawBudget } from '../../src/engine/precision/recent.ts'
import { displayDemand, workingEdge } from '../../src/engine/displayDemand.ts'
import { sameEdit } from '../../src/core/equality.ts'
import { denoiseKey, developDefaults } from '../../src/engine/develop/settings.ts'

function loadWorkspace(inputs: object) {
  const source = new URL('../../src/engine/precision/workspace.ts', import.meta.url)
  const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const api = {} as typeof import('../../src/engine/precision/workspace.ts')
  const globals = { window: globalThis, document: { createElement: () => ({ getContext: () => ({ drawImage() {} }) }) } }
  compileFunction(outputText, ['require', 'exports'], { contextExtensions: [globals] })(() => ({ ...inputs, GpuBudget, tileBytes }), api)
  return api
}

test('同一稳定网格撤销重做直接复用画布，草稿、不同设备、压力与失焦分别处理', async () => {
  const memory = { ramGiB: 16, availableGiB: 11 }
  const budget = { memory, edge: 2048, draft: 512, cache: true }
  const sensor = { data: new ArrayBuffer(6) }
  const rendered: number[] = []
  let backend: import('../../src/engine/precision/pipeline.ts').PrecisionBackend = { kind: 'cpu', reason: 'disabled' }
  let reads = 0, parked = 0, trimmed = 0, edge = 0, deny = false
  class Worker {
    onmessage!: (event: object) => void
    postMessage(job: { source?: object; edge?: number; edit?: Edit; base?: boolean; draft?: boolean }) {
      if (job.source) {
        assert.equal(job.source, sensor)
        edge = job.edge!
        this.onmessage({ data: { original: sensor } })
      } else if (job.edit) {
        rendered.push(job.edit.values.exposure)
        const bitmap = { width: job.draft ? 512 : edge, height: 1000, close() {} }
        this.onmessage({ data: { original: job.base ? bitmap : undefined, edited: bitmap, backend } })
      }
    }
    terminate() {}
  }
  const api = loadWorkspace({
    default: Worker, RecentRaw, recentRawBudget, sameEdit, denoiseKey, workingEdge, effectBudget,
    desktop: { compact: true, memoryProfile: 'auto' }, windowDemand: () => 0,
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
    rememberRaw: () => ({ release() {}, trim() { trimmed++ } }),
  })
  const a = blank(), b = blank(), c = blank()
  b.values.exposure = 0.5
  c.values.exposure = 1
  const photo = { width: 6024, height: 4024, raw: true, edit: a } as Photo
  const history = new api.WorkspaceHistory()
  let canvas!: HTMLCanvasElement
  const open = (target: number) => new api.PrecisionWorkspace(photo, history, f => { canvas = f.processed }, assert.fail, undefined, target)
  let ws = open(1600)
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
    ws.dispose()
    assert.equal(parked, 0)

    // A switch after a DPR change must not publish the saved smaller frame.
    const park = () => history.store('raw', { revision: 'r', source: sensor, display: { edge: 2048, bytes: 6,
      frame: { edit: a, processed: first, original: first, draft: false, hardware: false },
      proxy: { ready: Promise.resolve({ stable: { data: new Uint16Array(3) } }) } } }, 6)
    const spare = rasters.spare(memory)
    park()
    ws = open(1600)
    assert.equal(rasters.spare(memory), spare - 12, '校验修订期间继续计入底片和工作图')
    ws.dispose(history)
    assert.equal(rasters.spare(memory), spare - 12, '取消切入仅归还一份缓存')
    ws = open(3200)
    assert.equal((await show(a)).width, 3200)
    assert.equal(rasters.spare(memory), spare)
    ws.dispose()
    park()
    deny = true
    ws = open(3200)
    assert.equal(await show(a), first, '排队期间失去扩容预算，仍可显示原高精度工作图')
    assert.equal(reads, 1)
  } finally {
    ws.dispose()
    history.clear()
  }
  assert.equal(parked, 0)
})

test('浏览器没有内存采样时复用高精度设备探测，桌面明确收紧预算后再释放', async t => {
  const { WorkspaceHistory } = loadWorkspace({ RecentRaw: class {}, effectBudget })
  const history = new WorkspaceHistory()
  const replies: { error?: string; retained?: number }[] = []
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
  await send({ resume: { stable }, edge: 2048, draft: 512 })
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
  const manualSource = { width: 61, height: 37, scale: 1, data: new Uint16Array(61 * 37 * 3) }
  await send({ resume: { stable: manualSource }, edge: 2048, draft: 512 })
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
  let reads = 0, terminated = 0, closed = 0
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
      else reply({})
    }
    terminate() { terminated++ }
  }
  const inputs = {
    default: PreviewWorker, sameEdit, denoiseKey, effectBudget,
    RecentRaw: class { take() {} resize() {} }, recentRawBudget: () => 0,
    workingEdge: (n: number) => n, windowDemand: () => 0,
    fullSize: { run: (_: unknown, task: () => unknown) => task() },
    rasters: { retain: () => () => {} },
    sourceKey: () => 'photo',
    withPrecisionBudget: (_: unknown, _signal: unknown, task: (options: object) => unknown) =>
      task({ memory, edge: 2048, draft: 512 }),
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
    assert.deepEqual(budgets, [192 * 1024 ** 2], '新线程必须收到解码期间已采样的预算，之后同值不再重发')
    workspace.render(original, false, true)
    assert.equal(closed, 1)
    jobs.shift()!.reply({ error: 'AI 降噪失败' })
    await setImmediate()
    assert.deepEqual(errors, [])
    assert.equal(jobs[0].edit.develop, undefined)
    jobs.shift()!.reply(success)
    await setImmediate()
    assert.deepEqual(frames, [original])

    workspace.render(neural, false, true)
    const prior = closed
    const shadows = { ...neural, values: { ...neural.values, shadows: 15 } }
    workspace.render(shadows, false, true)
    assert.equal(closed, prior, '只改阴影不应重启同一降噪')
    jobs.shift()!.reply({ error: 'AI 降噪失败' })
    await setImmediate()
    assert.equal(terminated, 0)
    assert.deepEqual(errors, [{ message: '推理超时', pass: denoiseKey(shadows, true) }])
    assert.equal(jobs.length, 0)
    workspace.render(shadows, false, true)
    jobs.shift()!.reply(success)
    await setImmediate()
    assert.deepEqual(frames, [original, shadows])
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

// No large fixture: the mock transfers only an identity token, the workspace
// still performs revision checks, admission, candidate adoption and rendering.
test('适屏扩容只借驻留原片，过期请求归还后不替换工作图', async () => {
  let reads = 0, returns = 0, revision = 'r1', available = true
  const edges: number[] = [], frames: number[] = []
  const memory = { ramGiB: 16, availableGiB: 14 }
  let release!: () => void
  const sensor = { data: new ArrayBuffer(6) }
  class Worker {
    edge = 0
    onmessage!: (event: object) => void
    postMessage(job: { edge?: number; edit?: Edit; source?: object; effects?: number }) {
      if (job.effects !== undefined) return
      const reply = (data: object) => this.onmessage({ data })
      if (job.edit) {
        const bitmap = { width: this.edge, height: 1, close() {} }
        return reply({ original: bitmap, edited: bitmap })
      }
      this.edge = job.edge!
      edges.push(this.edge)
      if (edges.length === 1) return reply({ original: sensor })
      assert.equal(job.source, sensor)
      release = () => reply({ original: sensor })
    }
    terminate() {}
  }
  const api = loadWorkspace({
    default: Worker, sameEdit, denoiseKey, workingEdge, windowDemand: () => 0, effectBudget,
    RecentRaw: class { take() {} resize() {} }, recentRawBudget: () => 0,
    sourceKey: () => 'raw', revisionOf: async () => revision, connectNoise: () => undefined,
    fullSize: { reserve: () => true, run: (_: unknown, task: () => unknown) => task() },
    rasters: { retain: () => () => {} },
    withPrecisionBudget: async (_: unknown, _signal: unknown, task: (options: object) => unknown) =>
      task({ cache: available, memory: { ramGiB: 16, availableGiB: 14 }, edge: 2048, draft: 512 }),
    openInput: async () => { reads++; return { source: sensor, revision } },
    hasResident: () => returns === edges.length - 1,
    budgetFromSample: () => ({ cache: available }),
    rememberRaw: () => ({ release() {}, borrow: () => ({
      source: sensor, restore(frame: unknown) { assert.equal(frame, sensor); returns++ },
    }) }),
  })
  const edit = blank()
  const photo = { width: 8256, height: 5504, raw: true, edit } as Photo
  const ws = new api.PrecisionWorkspace(photo, new api.WorkspaceHistory(), f => frames.push(f.processed.width), assert.fail)
  const target = displayDemand(2476.5, 1651)
  try {
    ws.render(edit, false, false)
    await setImmediate()
    revision = 'r2'
    ws.fit(target, new AbortController())
    await setImmediate()
    revision = 'r1'
    available = false
    ws.fit(target, new AbortController())
    await setImmediate()
    assert.deepEqual(edges, [2048])
    available = true
    const stop = new AbortController()
    ws.fit(target, stop)
    await setImmediate()
    stop.abort()
    const latest = displayDemand(2731.5, 1821)
    ws.fit(latest, new AbortController())
    release()
    await setImmediate()
    assert.deepEqual(frames, [2048])
    assert.deepEqual(edges, [2048, 2496, 2752], '原片归还后只补发最新目标')
    ws.render({ ...edit, values: { ...edit.values, exposure: 0.35 } }, false, false)
    await setImmediate()
    release()
    await setImmediate()
    assert.deepEqual(edges, [2048, 2496, 2752, 2752], '扩容中修改曝光，旧回包不能覆盖新编辑')
    release()
    await setImmediate()
    assert.deepEqual(frames, [2048, 2048, 2752])
    available = false
    ws.fit(2880, new AbortController())
    await setImmediate()
    assert.equal(edges.length, 4)
    available = true
    ws.pressure(memory, 0, false)
    await setImmediate()
    assert.equal(edges[4], 2880)
    release()
    await setImmediate()
    ws.pressure(memory, 0, false)
    await setImmediate()
    assert.deepEqual(frames, [2048, 2048, 2752, 2880])
    assert.equal(returns, 4)
    assert.equal(reads, 1)
  } finally { ws.dispose() }
})
