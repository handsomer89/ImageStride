import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { setImmediate as turn } from 'node:timers/promises'
import test, { type TestContext } from 'node:test'
import { createWorkerPool, probeRuntime } from '../../desktop/generation/worker.cjs'
import { validateRequest } from '../../desktop/generation/request.cjs'

const GiB = 1024 ** 3
const cache = { mode: 'gpu', idleMs: 12000, reserveMiB: 2816 }
const plan = {
  width: 128,
  height: 128,
  seed: 1,
  variant: 'turbo',
  prompt: '仅本次使用',
  negative: '',
  compact: false,
  steps: 8,
  cfg: 1,
}
type Packet = typeof plan & { device: string; control?: string; cache?: typeof cache; images: number[][] }
type QueueItem = { child: ReturnType<typeof childProcess>; header: Packet }

function childProcess(receive: (item: QueueItem) => void) {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kills: 0,
    kill() {
      this.kills++
      queueMicrotask(() => this.emit('close', 1))
    },
    json(data: object) {
      this.stdout.write(JSON.stringify(data) + '\n')
    },
    reply(header: Packet, value = 1, mode = header.cache?.mode, metadata = {}) {
      const { width, height } = header
      const bytes = width * height * 4
      this.json({ stage: 'sampling', step: 1, steps: header.steps })
      this.json({ stage: 'result', width, height, bytes, cache: mode, elapsed: 50, ...metadata })
      this.stdout.write(Buffer.alloc(3, value))
      this.stdout.write(Buffer.alloc(bytes - 3, value))
      if (!header.cache || mode === 'off') this.emit('close', 0)
    },
  })
  let pending = 0
  child.stdin.on('data', (chunk: Buffer) => {
    if (pending) {
      pending -= chunk.length
      return
    }
    const header = JSON.parse(chunk.toString('utf8'))
    pending = header.images?.reduce((sum: number, [w, h]: number[]) => sum + w * h * 4, 0) ?? 0
    queueMicrotask(() => receive({ child, header }))
  })
  return child
}

async function setup(t: TestContext) {
  const temp = await realpath(tmpdir())
  const folder = await realpath(await mkdtemp(join(temp, 'stride-pool-')))
  const memory = { total: 32 * GiB, free: 22 * GiB }
  const input = {
    runtime: {
      root: join(folder, 'engine'),
      python: join(folder, 'mock-python'),
      version: '1.0',
      device: 'nvidia',
      edition: 'nvidia',
    },
    folder,
    script: join(folder, 'not-executed.py'),
    weights: { diffusion: 'diffusion', textEncoder: 'clip', vae: 'vae' },
    plan,
    cache,
    frames: [],
    signal: new AbortController().signal,
  }
  const children: ReturnType<typeof childProcess>[] = []
  const headers: Packet[] = []
  const updates: unknown[] = []
  const handler = {
    receive: ({ child, header }: QueueItem) => {
      if (header.control) child.json({ stage: 'cache', mode: 'gpu' })
      else child.reply(header, headers.length)
    },
  }
  let running = 0
  const pool = createWorkerPool({
    memory: () => memory,
    notify: (s: unknown) => updates.push(s),
    launch: () => {
      assert.equal(running, 0, '新进程须等上一进程退出')
      const child = childProcess((item) => {
        headers.push(item.header)
        handler.receive(item)
      })
      running++
      child.once('close', () => running--)
      children.push(child)
      return child
    },
  })
  t.after(async () => {
    await pool.close()
    assert.equal(running, 0)
    assert.equal(dirname(folder), temp)
    assert.match(basename(folder), /^stride-pool-[a-z0-9]+$/i)
    assert.equal(await realpath(folder), folder)
    await rm(folder, { recursive: true, force: true })
  })
  return { pool, memory, input, children, headers, handler, updates }
}

test('连续不同指令、画幅和图层复用一套权重，进度与 RGBA 缓冲独立，状态不带用户输入', async (t) => {
  const { pool, input, children, headers, updates } = await setup(t)
  const steps: number[] = []
  const first = await pool.run({ ...input, progress: () => steps.push(1) })
  const second = await pool.run({
    ...input,
    plan: { ...plan, width: 160, prompt: '第二张图片', seed: 2 },
    frames: [{ width: 160, height: 128, rgba: new Uint8Array(160 * 128 * 4) }],
    progress: () => steps.push(2),
  })
  assert.equal(children.length, 1)
  assert.deepEqual(
    headers.map((h) => h.images),
    [[], [[160, 128]]],
  )
  assert.deepEqual(headers[0].cache, cache)
  assert.deepEqual(steps, [1, 2])
  assert.ok(first.rgba.every((v: number) => v === 1))
  assert.ok(second.rgba.every((v: number) => v === 2))
  assert.equal(second.width, 160)
  assert.equal(pool.snapshot().mode, 'gpu')
  assert.equal(pool.snapshot().variant, 'turbo')
  assert.equal(pool.snapshot().busy, false)
  assert.ok(pool.snapshot().resident && pool.snapshot().expiresAt > Date.now())
  assert.doesNotMatch(JSON.stringify(updates), /仅本次使用|第二张图片|frames|rgba|weights|prompt|seed|script/)
  const [session] = await readdir(input.folder)
  const cacheDir = join(input.folder, session, 'torchinductor_fixture', 'cache')
  await mkdir(cacheDir, { recursive: true })
  await writeFile(join(cacheDir, 'interrupted.bin'), 'temporary')
  await pool.release()
  assert.equal(children[0].kills, 1)
  assert.equal(pool.snapshot().resident, false)
  assert.deepEqual(await readdir(input.folder), [])
  await pool.run(input)
  assert.equal(children.length, 2)
  await pool.close()
  await assert.rejects(pool.run(input), /关闭/)
})

test('切换版本、环境、组件、紧凑选项或保留显存时先退出上一进程', async (t) => {
  const { pool, input, children, headers } = await setup(t)
  let options = input
  await pool.run(options)
  const standard = { ...plan, variant: 'standard', steps: 25, cfg: 3 }
  for (const patch of [
    { plan: { ...plan, variant: 'turbo4' } },
    { plan: standard },
    { runtime: { ...input.runtime, root: 'other' } },
    { runtime: { ...input.runtime, root: 'other', version: '2.0' } },
    { runtime: { ...input.runtime, root: 'other', version: '2.0', seal: 'new-install' } },
    { weights: { ...input.weights, textEncoder: 'replacement' } },
    { cache: { ...cache, reserveMiB: 3072 } },
    { plan: { ...standard, compact: true } },
  ]) {
    const previous = children.at(-1)!
    options = { ...options, ...patch }
    await pool.run(options)
    assert.equal(previous.kills, 1)
  }
  assert.equal(children.length, 9)
  assert.equal(headers.at(-1)?.cache?.mode, 'cpu')
  assert.equal(pool.snapshot().variant, 'standard')
  assert.equal(pool.snapshot().mode, 'cpu')
})

test('设备由主进程指定，切换后不复用旧设备，CPU 和核显用完即释放', async (t) => {
  const { pool, input, children, headers } = await setup(t)
  for (const device of ['nvidia', 'amd', 'intel', 'cpu', 'cpu']) {
    await pool.run({ ...input, runtime: { ...input.runtime, device }, plan: { ...plan, device: 'override' } })
    assert.equal(headers.at(-1)?.device, device)
    assert.equal(pool.snapshot().resident, device !== 'cpu')
  }
  await pool.run({ ...input, runtime: { ...input.runtime, device: 'intel', integrated: true } })
  assert.equal(pool.snapshot().resident, false)
  assert.equal(children.length, 6)
  assert.ok(headers.slice(3).every((h) => !h.cache))
  assert.deepEqual(children.map((p) => p.kills), [1, 1, 1, 0, 0, 0])
  await assert.rejects(pool.run({ ...input, runtime: { ...input.runtime, device: 'auto' } }), /所选设备/)
  assert.equal(children.length, 6)
})

test('引擎检测隔离模型和图片，分别返回可用精度；错误、畸形回复和取消不误报可用', async (t) => {
  const { input } = await setup(t)
  const controller = new AbortController()
  const inspect = (reply?: object) =>
    probeRuntime(
      { ...input, signal: controller.signal, runtime: { ...input.runtime, device: 'intel' } },
      () => childProcess(({ child, header }) => {
        assert.deepEqual(header, { control: 'capabilities', device: 'intel', integrated: false })
        if (!reply) return controller.abort()
        child.json(reply)
        child.emit('close', 0)
      }),
    )
  const base = { stage: 'capabilities', device: 'Intel Graphics', integrated: true }
  const partial = await inspect({ ...base, int8: true, int4: false, code: 'int4' })
  assert.ok(partial.available && partial.int8 && !partial.int4 && partial.integrated)
  assert.equal(partial.deviceName, 'Intel Graphics')
  assert.match(partial.reason, /W4A4/)
  const unavailable = await inspect({ stage: 'error', code: 'intel' })
  assert.ok(!unavailable.available && !unavailable.int8 && !unavailable.int4)
  assert.match(unavailable.reason, /Intel XPU/)
  assert.equal((await inspect({ ...base, int8: 'true' })).available, false)
  await assert.rejects(inspect(), { name: 'AbortError' })
  assert.deepEqual(await readdir(input.folder), [])
})

test('实际复用和生成后保留独立报告，进程复用不等于权重命中，额外回收会清空保留标识', async (t) => {
  const { pool, input, handler, memory } = await setup(t)
  const none = { encoder: false, diffusion: false, vae: false }
  const cold = { process: false, ...none }
  const partial = { ...none, diffusion: true, vae: true }
  const respond = (reused: object, retained: object) => {
    handler.receive = ({ child, header }) => child.reply(header, 5, 'gpu', { reused, retained })
  }
  respond({ process: true, ...partial }, partial)
  const first = await pool.run(input)
  assert.deepEqual(first.reused, cold)
  assert.deepEqual(first.retained, partial)
  respond({ process: true, ...partial, prompt: '不可转发' }, none)
  const second = await pool.run(input)
  assert.deepEqual(second.reused, { process: true, ...partial })
  assert.deepEqual(second.retained, none)
  respond({ process: true, ...none }, partial)
  const third = await pool.run(input)
  assert.deepEqual(third.reused, { process: true, ...none })
  assert.deepEqual(third.retained, partial)
  handler.receive = ({ child, header }) => {
    memory.free = 4.8 * GiB
    child.reply(header, 6, 'gpu', { reused: { process: true, ...partial }, retained: partial })
  }
  const last = await pool.run(input)
  assert.deepEqual(last.reused, { process: true, ...partial })
  assert.deepEqual(last.retained, none)
  assert.equal(pool.snapshot().resident, false)
})

test('实验版固定 Turbo 8 步与 CFG 1，缺少 W4A4 时提示切换环境或使用 INT8', async (t) => {
  const { pool, input, handler } = await setup(t)
  const request = {
    ...plan,
    id: 'int4-test',
    variant: 'turbo4',
    frames: [],
    provider: 'qwen-image-2.1',
  }
  const validated = validateRequest(request)
  assert.equal(validated.plan.variant, 'turbo4')
  for (const patch of [{ steps: 25 }, { cfg: 2 }, { steps: 4, cfg: 3 }])
    assert.throws(() => validateRequest({ ...request, ...patch }), /采样参数/)
  handler.receive = ({ child }) => child.json({ stage: 'error', code: 'int4' })
  await assert.rejects(pool.run({ ...input, ...validated }), /W4A4.*INT8/)
  assert.equal(pool.snapshot().resident, false)
})

test('低内存、内存不足及关闭缓存都走单次，24 GiB 将 GPU 请求降为 CPU', async (t) => {
  const { pool, input, memory, children, headers } = await setup(t)
  memory.total = 16 * GiB
  memory.free = 12 * GiB
  await pool.run(input)
  assert.equal(pool.snapshot().resident, false)
  memory.total = 32 * GiB
  memory.free = 6 * GiB
  await pool.run(input)
  memory.free = 18 * GiB
  await pool.run({ ...input, cache: { mode: 'off' } })
  await pool.run({ ...input, cache: undefined })
  assert.ok(headers.every((h) => !('cache' in h)))
  assert.equal(children.length, 4)
  assert.deepEqual(await readdir(input.folder), [])
  memory.total = 24 * GiB
  await pool.run(input)
  await pool.run(input)
  assert.equal(children.length, 5)
  assert.equal(pool.snapshot().mode, 'cpu')
})

test('空闲探测显存不足后只留 CPU，系统空闲内存不足时完全释放', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 1000 })
  const { pool, input, memory, children, handler, headers } = await setup(t)
  await pool.run(input)
  handler.receive = ({ child, header }) => {
    assert.deepEqual(header, { control: 'pressure' })
    child.json({ stage: 'cache', mode: 'cpu' })
  }
  t.mock.timers.tick(2500)
  await turn()
  assert.equal(pool.snapshot().mode, 'cpu')
  assert.equal(pool.snapshot().expiresAt, 13000)
  t.mock.timers.tick(2500)
  await turn()
  assert.equal(headers.length, 2)
  memory.free = 5.9 * GiB
  t.mock.timers.tick(2500)
  await turn()
  assert.equal(pool.snapshot().mode, 'off')
  assert.equal(children[0].kills, 1)
})

test('空闲倒计时随新任务重置，繁忙时不会误回收，超时后再生成会冷启动', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 5000 })
  const { pool, input, children, handler } = await setup(t)
  const job = { ...input, cache: { mode: 'cpu', idleMs: 1500 } }
  await pool.run(job)
  t.mock.timers.tick(1499)
  const block = Promise.withResolvers<QueueItem>()
  const auto = handler.receive
  handler.receive = block.resolve
  const slow = pool.run(job)
  const packet = await block.promise
  t.mock.timers.tick(6000)
  assert.equal(children[0].kills, 0)
  auto(packet)
  await slow
  t.mock.timers.tick(1499)
  assert.equal(pool.snapshot().resident, true)
  t.mock.timers.tick(1)
  await turn()
  assert.equal(pool.snapshot().resident, false)
  assert.equal(children[0].kills, 1)
  handler.receive = auto
  await pool.run(job)
  assert.equal(children.length, 2)
})

test('较慢的 CPU 生成按最近进度计时，持续停滞才终止', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 })
  const { pool, input, handler } = await setup(t)
  const gate = Promise.withResolvers<QueueItem>()
  handler.receive = gate.resolve
  const job = pool.run({ ...input, runtime: { ...input.runtime, device: 'cpu' } })
  const { child } = await gate.promise
  const minute = 60 * 1000
  t.mock.timers.tick(29 * minute)
  child.json({ stage: 'sampling', step: 1, steps: 8 })
  t.mock.timers.tick(29 * minute)
  assert.equal(child.kills, 0)
  const failed = assert.rejects(job, /30 分钟没有进展/)
  t.mock.timers.tick(minute)
  await failed
  assert.equal(child.kills, 1)
})

test('空闲检查与新请求串行，未响应的检查会停止，下一次可以重试', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 1000 })
  const { pool, input, children, handler, headers } = await setup(t)
  await pool.run(input)
  const auto = handler.receive
  handler.receive = () => {}
  t.mock.timers.tick(2500)
  await turn()
  assert.equal(headers.at(-1)?.control, 'pressure')
  handler.receive = auto
  const second = pool.run(input)
  await turn()
  assert.equal(headers.length, 2)
  t.mock.timers.tick(10000)
  await second
  assert.equal(children[0].kills, 1)
  assert.equal(children.length, 2)
})

test('忙时拒绝并发，取消或关闭立即终止在途请求，取消后使用全新进程', async (t) => {
  const { pool, input, children, handler } = await setup(t)
  await pool.run(input)
  const auto = handler.receive
  const gate = Promise.withResolvers<QueueItem>()
  handler.receive = gate.resolve
  const controller = new AbortController()
  const pending = pool.run({ ...input, signal: controller.signal })
  await gate.promise
  await assert.rejects(pool.run(input), /等待/)
  controller.abort()
  assert.equal(children[0].kills, 1)
  await assert.rejects(pending, /取消/)
  assert.equal(pool.snapshot().resident, false)
  handler.receive = auto
  await pool.run(input)
  assert.equal(children.length, 2)
  const ending = Promise.withResolvers<QueueItem>()
  handler.receive = ending.resolve
  const stopped = assert.rejects(pool.run(input), /取消/)
  await ending.promise
  await pool.close()
  await stopped
  assert.equal(children[1].kills, 1)
})

test('显存错误、响应长度错误和意外退出都会清空缓存，下一次可正常开始', async (t) => {
  const { pool, input, children, handler } = await setup(t)
  const auto = handler.receive
  handler.receive = ({ child }) => child.json({ stage: 'error', code: 'memory' })
  await assert.rejects(pool.run(input), /显存不足/)
  handler.receive = ({ child }) => {
    child.json({ stage: 'result', width: 128, height: 128, bytes: 65536, cache: 'gpu' })
    child.stdout.write(Buffer.alloc(65537))
  }
  await assert.rejects(pool.run(input), /长度异常/)
  handler.receive = ({ child }) => child.emit('close', 1)
  await assert.rejects(pool.run(input), /提前退出/)
  handler.receive = auto
  await pool.run(input)
  assert.equal(children.length, 4)
  assert.equal(pool.snapshot().resident, true)
})

test('调试时完整接收错误前后到达的诊断分片，关闭后不保留回调', async (t) => {
  const { pool, input, children, handler } = await setup(t)
  const bytes = Buffer.from('诊断信息')
  let received = ''
  handler.receive = ({ child }) => {
    child.stderr.write(bytes.subarray(0, 4))
    child.json({ stage: 'error', code: 'engine' })
    child.stderr.write(bytes.subarray(4))
  }
  await assert.rejects(pool.run({ ...input, debug: (data: string) => (received += data) }), /推理遇到错误/)
  assert.equal(received, '诊断信息')
  children[0].stderr.write('after-close')
  assert.equal(received, '诊断信息')
})

test('引擎主动释放或结果返回时主机内存告急，正常返回本次结果并结束进程', async (t) => {
  const { pool, input, memory, children, handler } = await setup(t)
  handler.receive = ({ child, header }) => child.reply(header, 7, 'off')
  const first = await pool.run(input)
  assert.equal(first.rgba[0], 7)
  assert.equal(pool.snapshot().resident, false)
  handler.receive = ({ child, header }) => {
    memory.free = 2 * GiB
    child.reply(header, 8)
  }
  const second = await pool.run(input)
  assert.equal(second.rgba[0], 8)
  assert.equal(children[1].kills, 1)
  assert.equal(pool.snapshot().resident, false)
})
