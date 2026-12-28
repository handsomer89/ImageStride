import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import storage from 'node:fs/promises'
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  unlink,
  utimes,
  writeFile,
} from 'node:fs/promises'
import https from 'node:https'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import test, { type TestContext } from 'node:test'
import { createModelStore } from '../../desktop/models/store.cjs'
import { definition, resolveIds } from '../../desktop/models/manifest.cjs'
import { openModel } from '../../desktop/models/transport.cjs'

const payload = Buffer.from('ImageStride 测试模型 · local fixture only')
const domestic = { label: '国内', url: 'https://www.modelscope.cn/models/example/data' }
const original = { label: '上游', url: 'https://huggingface.co/example/data' }
const model = (id = 'face', data = payload, sources = [domestic]) => ({
  id,
  file: id + '.task',
  bytes: data.length,
  sha256: createHash('sha256').update(data).digest('hex'),
  sources,
})
type Row = ReturnType<typeof model>
type Options = { headers: Record<string, string>; signal: AbortSignal; proxy: boolean }
type Transport = (url: string, opts: Options) => unknown
type State = { id: string; state: string; received: number; total: number; source?: string; error?: string }
const ok = (bytes = payload) => ({
  status: 200,
  headers: { 'content-length': String(bytes.length) },
  body: Readable.from([bytes]),
})
const partial = (offset: number, data = payload) => ({
  status: 206,
  headers: { 'content-range': `bytes ${offset}-${data.length - 1}/${data.length}` },
  body: Readable.from([data.subarray(offset)]),
})

async function setup(t: TestContext) {
  const base = await realpath(tmpdir())
  const root = await realpath(await mkdtemp(join(base, 'stride-model-test-')))
  const dir = join(root, 'models')
  await mkdir(dir)
  const file = join(dir, 'face.task'),
    part = join(dir, '.face.task.part')
  const events: State[] = []
  const stores: ReturnType<typeof createModelStore>[] = []
  t.after(async () => {
    for (const store of stores) await store.close()
    assert.equal(dirname(root), base)
    assert.match(basename(root), /^stride-model-test-[a-z0-9]+$/i)
    await rm(root, { recursive: true, force: true })
  })
  function make(transport: Transport = () => assert.fail('unexpected request'), manifest: Row[] = [model()]) {
    const store = createModelStore({
      dir,
      manifest,
      transport,
      onEvent: (event: State) => events.push(event),
    })
    stores.push(store)
    return store
  }
  return { root, dir, file, part, make, events }
}

test('点击选物依次校验两份文件，损坏的解码器可独立补齐，已安装的部分保持离线', async (t) => {
  const { dir, make } = await setup(t)
  const pair = resolveIds(['sam-decoder'])
  const requested: string[] = []
  const fixtures = pair.map((id: string) => {
    const { file, sources } = definition(id)
    return { ...model(id, payload, sources), file }
  })
  let broken = true
  const store = make(async (url, { proxy }) => {
    assert.equal(proxy, false)
    const file = basename(new URL(url).pathname)
    requested.push(file)
    if (broken && file === fixtures[1].file) return ok(Buffer.alloc(payload.length))
    return ok()
  }, fixtures)
  assert.equal(
    (await store.list()).every((s: State) => s.state === 'missing'),
    true,
  )
  assert.deepEqual(requested, [])
  const states = await store.install(pair)
  assert.deepEqual(
    states.map((s: State) => s.state),
    ['ready', 'error'],
  )
  assert.equal(requested[0], fixtures[0].file)
  assert.ok(requested.slice(1).every((file) => file === fixtures[1].file))
  assert.deepEqual(await readdir(dir), [fixtures[0].file])
  requested.length = 0
  broken = false
  assert.ok((await store.install(pair)).every((s: State) => s.state === 'ready'))
  assert.deepEqual(requested, [fixtures[1].file])
  requested.length = 0
  await store.remove(pair[0])
  assert.equal(await store.path(pair[1]), join(dir, fixtures[1].file))
  assert.ok((await store.install(pair)).every((s: State) => s.state === 'ready'))
  assert.deepEqual(requested, [fixtures[0].file])
})

test('离线枚举、缓存命中、校验失败后才重新下载，覆盖时不暴露半个模型', async (t) => {
  const { file, part, dir, make, events } = await setup(t)
  let calls = 0
  const store = make(async (url, { proxy, headers }) => {
    calls++
    assert.equal(url, domestic.url)
    assert.equal(proxy, false)
    assert.equal(headers['accept-encoding'], 'identity')
    if (calls === 2) assert.deepEqual(await readFile(file), Buffer.alloc(payload.length))
    return ok()
  })
  assert.equal((await store.list())[0].state, 'missing')
  await assert.rejects(store.path('face'))
  assert.equal(calls, 0)
  assert.equal((await store.install(['face', 'face']))[0].state, 'ready')
  assert.deepEqual(await readFile(await store.path('face')), payload)
  await store.install(['face'], { allowProxy: true })
  assert.equal(calls, 1)
  assert.equal((await store.list())[0].state, 'ready')
  await writeFile(file, Buffer.alloc(payload.length))
  await utimes(file, 1, 1)
  await assert.rejects(store.path('face'))
  assert.equal((await store.list())[0].state, 'error')
  await store.install(['face'])
  assert.equal(calls, 2)
  assert.ok(events.some((e) => e.state === 'checking'))
  assert.ok(events.some((e) => e.state === 'downloading' && e.source === '国内'))
  assert.deepEqual(await readdir(dir), [basename(file)])
  await assert.rejects(readFile(part))
})

test('断开后重启，严格检查 206 偏移与总长度，正确续传', async (t) => {
  const { part, file, make } = await setup(t)
  const cut = 11
  const first = make(() => ({ ...ok(), body: Readable.from([payload.subarray(0, cut)]) }))
  const [failed] = await first.install(['face'])
  assert.equal(failed.state, 'error')
  assert.equal(failed.received, cut)
  assert.deepEqual(await readFile(part), payload.subarray(0, cut))
  await assert.rejects(readFile(file))
  await first.close()
  const next = make((_url, { headers }) => {
    assert.equal(headers.range, 'bytes=' + cut + '-')
    return partial(cut)
  })
  assert.equal((await next.list())[0].received, cut)
  assert.equal((await next.install(['face']))[0].state, 'ready')
  assert.deepEqual(await readFile(file), payload)
})

test('服务器忽略 Range、断点过期、返回错位或前缀被篡改时从零恢复', async (t) => {
  const { part, file, make } = await setup(t)
  for (const scenario of ['ignore', 'invalid-range', 'stale', 'corrupt']) {
    await writeFile(part, Buffer.alloc(8))
    const ranges: Array<string | undefined> = []
    const store = make((_url, { headers }) => {
      ranges.push(headers.range)
      if (!headers.range || scenario === 'ignore') return ok()
      if (scenario === 'stale') return { status: 416 }
      return partial(scenario === 'invalid-range' ? 9 : 8)
    })
    assert.equal((await store.install(['face']))[0].state, 'ready')
    assert.deepEqual(ranges, scenario === 'ignore' ? ['bytes=8-'] : ['bytes=8-', undefined])
    assert.deepEqual(await readFile(file), payload)
    await store.remove('face')
  }
  await writeFile(part, payload)
  assert.equal((await make().install(['face']))[0].state, 'ready')
})

test('长度或 SHA-256 错误、HTML、压缩响应及越界流均无法激活', async (t) => {
  const { make, file, part } = await setup(t)
  for (const response of [
    ok(Buffer.alloc(payload.length)),
    ok(Buffer.from('tiny')),
    { ...ok(), headers: { 'content-type': 'text/html; charset=utf-8' } },
    { ...ok(), headers: { 'content-encoding': 'gzip' } },
    { ...ok(), headers: {}, body: Readable.from([payload, Buffer.from('x')]) },
    { ...partial(0), headers: { 'content-range': 'bytes 0-4/5' } },
    { status: 500 },
  ]) {
    const store = make(() => response)
    assert.equal((await store.install(['face']))[0].state, 'error')
    await assert.rejects(store.path('face'))
    await assert.rejects(readFile(file))
    await assert.rejects(readFile(part))
  }
})

test('按清单顺序尝试所有直连，仅在明确勾选后追加系统代理，事件不暴露 URL', async (t) => {
  const { make, events } = await setup(t)
  const urls: string[] = []
  const store = make(
    (url, { proxy }) => {
      urls.push((proxy ? 'proxy' : 'direct') + url)
      if (!proxy) throw Error('https://private.example/token')
      return ok()
    },
    [model('face', payload, [domestic, original])],
  )
  const direct = ['direct' + domestic.url, 'direct' + original.url]
  for (const opts of [{}, { allowProxy: 'true' }]) {
    assert.equal((await store.install(['face'], opts))[0].state, 'error')
    assert.deepEqual(urls.splice(0), direct)
  }
  assert.equal((await store.install(['face'], { allowProxy: true }))[0].state, 'ready')
  assert.deepEqual(urls, [...direct, 'proxy' + domestic.url])
  assert.ok(events.find((e) => e.source === '国内 · 系统代理'))
  assert.ok(!JSON.stringify(events).includes('private.example'))
})

test('Node 直连使用独立 Agent，不继承全局代理', async (t) => {
  const fake = t.mock.method(
    https,
    'get',
    (_url: string, options: { agent: https.Agent }, resolve: (r: unknown) => void) => {
      queueMicrotask(() => resolve(ok()))
      return new EventEmitter()
    },
  )
  const { body } = await openModel(domestic, { signal: new AbortController().signal })
  body.destroy()
  assert.equal(fake.mock.calls.length, 1)
  const agent = fake.mock.calls[0].arguments[1].agent
  assert.notEqual(agent, https.globalAgent)
  assert.deepEqual(agent.options.proxyEnv, {})
})

test('仅允许受信 HTTPS 重定向，拒绝凭据、伪造域名、HTTP 降级和无限重定向', async () => {
  for (const [source, location, allowed] of [
    [domestic, 'https://cdn-lfs-cn-1.modelscope.cn/group/files', true],
    [original, 'https://cas-bridge.xethub.hf.co/blob', true],
    [domestic, '/relative/path', true],
    [original, 'https://fakehf.co/path', false],
    [domestic, 'https://cdn.modelscope.cn.example.org/path', false],
    [domestic, 'https://x:y@www.modelscope.cn/path', false],
    [domestic, 'http://www.modelscope.cn/path', false],
    [domestic, 'https://www.modelscope.cn:8443/path', false],
    [domestic, 'file:///c:/temp/foo', false],
  ] as const) {
    let seen = 0
    const req = openModel(source, {
      signal: new AbortController().signal,
      transport: () => {
        if (seen++ === 0) return { status: 302, headers: { location } }
        return ok()
      },
    })
    if (allowed) {
      ;(await req).body.destroy()
      assert.equal(seen, 2)
    } else {
      await assert.rejects(req)
      assert.equal(seen, 1)
    }
  }
  await assert.rejects(
    openModel(domestic, {
      signal: new AbortController().signal,
      transport: () => ({ statusCode: 307, headers: { location: '/loop' } }),
    }),
    /次数/,
  )
})

test('并发去重、串行执行和取消排队，取消不会让后续任务越过正在下载的大文件', async (t) => {
  const { make } = await setup(t)
  const blocked = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  let calls = 0
  const store = make(async () => {
    if (++calls === 1) {
      started.resolve()
      await blocked.promise
    }
    return ok()
  }, [model('a'), model('b'), model('c')])
  const first = store.install(['a'])
  const duplicate = store.install(['a'])
  const pending = store.install(['b'])
  await started.promise
  store.cancel('b')
  assert.equal((await pending)[0].state, 'missing')
  const next = store.install(['c'])
  await new Promise((resolve) => setTimeout(resolve, 15))
  assert.equal(calls, 1)
  assert.deepEqual(
    (await store.list()).map((r: State) => r.state),
    ['downloading', 'missing', 'queued'],
  )
  blocked.resolve()
  const done = await Promise.all([first, duplicate, next])
  assert.ok(done.every(([s]) => s.state === 'ready'))
  assert.equal(calls, 2)
})

test('取消正在进行的读取保留已写入断点，移除只删除受管文件', async (t) => {
  const { make, part, dir } = await setup(t)
  const arrived = Promise.withResolvers<void>()
  const waiting = Promise.withResolvers<void>()
  const store = make(() => ({
    status: 200,
    body: (async function* () {
      yield payload.subarray(0, 7)
      arrived.resolve()
      await waiting.promise
    })(),
  }))
  const job = store.install(['face'])
  await arrived.promise
  store.cancel('face')
  const [result] = await job
  waiting.resolve()
  assert.equal(result.state, 'missing')
  assert.equal(result.received, 7)
  assert.deepEqual(await readFile(part), payload.subarray(0, 7))
  await writeFile(join(dir, 'other.bin'), 'untouched')
  assert.equal((await store.remove('face')).state, 'missing')
  assert.deepEqual(await readdir(dir), ['other.bin'])
})

test('手动导入先核验再替换，错误导入保持旧版本可用，移除不影响来源', async (t) => {
  const { make, root, file, dir } = await setup(t)
  const src = join(root, 'original.bin')
  const store = make()
  await writeFile(src, payload)
  assert.equal((await store.importFile('face', src)).state, 'ready')
  assert.equal(await store.path('face'), file)
  await writeFile(src, Buffer.alloc(payload.length))
  await assert.rejects(store.importFile('face', src))
  assert.deepEqual(await readFile(await store.path('face')), payload)
  await writeFile(src, 'short')
  await assert.rejects(store.importFile('face', src))
  await assert.rejects(store.importFile('face', 'relative.file'))
  assert.deepEqual(await readdir(dir), ['face.task'])
  await store.remove('face')
  assert.equal(await readFile(src, 'utf8'), 'short')
  await assert.rejects(store.path('face'))
})

test('清单和公开操作拒绝 URL、路径穿越、伪装设备及重复条目', async (t) => {
  const { dir, make } = await setup(t)
  for (const file of ['../abc', 'test:ADS', 'C:/fake', 'x\\abc', 'CON.txt', 'nul', 'a.', '../']) {
    assert.throws(() => createModelStore({ dir, manifest: [{ ...model(), file }] }))
  }
  assert.throws(() => createModelStore({ dir, manifest: [model(), model()] }))
  assert.throws(() => createModelStore({ dir, manifest: [model(), { ...model('b'), file: 'FACE.TASK' }] }))
  assert.throws(() =>
    createModelStore({ dir, manifest: [model('x', payload, [{ ...original, url: 'http://foo.bar' }])] }),
  )
  const store = make()
  await assert.rejects(store.install(['face', 'https://foo.bar']))
  await assert.rejects(store.path('../foo'))
  await assert.rejects(store.remove('__proto__'))
  assert.equal((await store.list())[0].state, 'missing')
})

test('目录替换、暂存硬链接及外部目录连接不能改写模型外的文件', async (t) => {
  const { make, root, dir, part } = await setup(t)
  const src = join(root, 'protected.dat')
  await writeFile(src, 'keep')
  await link(src, part)
  const store = make(() => ok())
  assert.equal((await store.install(['face']))[0].state, 'error')
  assert.equal(await readFile(src, 'utf8'), 'keep')
  await unlink(part)
  const old = join(root, 'old')
  await rename(dir, old)
  await mkdir(dir)
  assert.equal((await store.install(['face']))[0].state, 'error')
  assert.deepEqual(await readdir(dir), [])
  const alias = join(root, 'alias')
  await symlink(old, alias, 'junction')
  const other = createModelStore({ dir: alias, manifest: [model()], transport: () => ok() })
  assert.equal((await other.install(['face']))[0].state, 'error')
  await other.close()
  assert.deepEqual(await readdir(old), [])
})

test('关闭终止连接等待与所有排队项，关闭后拒绝新任务', async (t) => {
  const { make } = await setup(t)
  const started = Promise.withResolvers<void>()
  let calls = 0
  const store = make(() => {
    calls++
    started.resolve()
    return new Promise(() => {})
  }, [model('a'), model('b')])
  const both = store.install(['a', 'b'])
  await started.promise
  await store.close()
  assert.deepEqual(
    (await both).map((s: State) => s.state),
    ['missing', 'missing'],
  )
  assert.equal(calls, 1)
  await assert.rejects(store.install(['a']))
})

test('直连无响应和极慢连接都能自动换源，保留已通过范围校验的前缀', async (t) => {
  const { make, file } = await setup(t)
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 10000 })
  const large = Buffer.alloc(1024 * 1024, 42)
  const sources = [domestic, { label: '备选', url: 'https://hf-mirror.com/model/test' }, original]
  const first = Promise.withResolvers<void>()
  const urls: string[] = []
  const store = make(
    (url, { proxy, headers }) => {
      urls.push(url)
      assert.equal(proxy, false)
      if (url === sources[0].url) {
        first.resolve()
        return new Promise(() => {})
      }
      if (url === sources[1].url)
        return {
          status: 200,
          body: (async function* () {
            t.mock.timers.tick(10000)
            yield large.subarray(0, 18)
            t.mock.timers.tick(10000)
            yield large.subarray(18)
          })(),
        }
      assert.equal(headers.range, 'bytes=18-')
      return partial(18, large)
    },
    [model('face', large, sources)],
  )
  const run = store.install(['face'])
  await first.promise
  t.mock.timers.tick(18000)
  assert.equal((await run)[0].state, 'ready')
  assert.deepEqual(
    urls,
    sources.map((s) => s.url),
  )
  assert.deepEqual(await readFile(file), large)
})

test('本地磁盘写满直接停止，不消耗备用下载流量', async (t) => {
  const { make, file, part } = await setup(t)
  const realOpen = storage.open
  const open = t.mock.method(storage, 'open', async (path: string, mode: string, flags: number) => {
    if (path === part && mode === 'wx') throw Object.assign(Error('disk full'), { code: 'ENOSPC' })
    return realOpen(path, mode, flags)
  })
  const calls: string[] = []
  const store = make(
    (url) => {
      calls.push(url)
      return ok()
    },
    [model('face', payload, [domestic, original])],
  )
  const [failed] = await store.install(['face'], { allowProxy: true })
  open.mock.restore()
  assert.equal(failed.state, 'error')
  assert.match(failed.error, /磁盘空间不足/)
  assert.deepEqual(calls, [domestic.url])
  await assert.rejects(readFile(file))
})

test('进度事件限频，多个同时枚举的调用者共享一次实际文件校验', async (t) => {
  const { make, events } = await setup(t)
  const store = make(() => ({ status: 200, body: Readable.from([...payload].map((n) => Buffer.from([n]))) }))
  const [first, second] = await Promise.all([store.list(), store.list()])
  assert.equal(first[0].state, 'missing')
  assert.deepEqual(second, first)
  assert.equal(events.filter((e) => e.state === 'checking').length, 1)
  await store.install(['face'])
  assert.ok(events.filter((e) => e.state === 'downloading').length < 4)
  assert.equal(events.at(-1)?.state, 'ready')
  assert.equal(events.at(-1)?.received, payload.length)
})

test('最后一个直连源短读后只续传一次，跨重启保留继续写入的进度', async (t) => {
  const { make, file, part } = await setup(t)
  const ranges: (string | undefined)[] = []
  const first = make((_url, { headers }) => {
    const offset = headers.range ? 8 : 0
    ranges.push(headers.range)
    return {
      ...(offset ? partial(offset) : ok()),
      body: Readable.from([payload.subarray(offset, offset + 8)]),
    }
  })
  const [failed] = await first.install(['face'])
  assert.equal(failed.state, 'error')
  assert.equal(failed.received, 16)
  assert.deepEqual(ranges, [undefined, 'bytes=8-'])
  assert.deepEqual(await readFile(part), payload.subarray(0, 16))
  await assert.rejects(first.path('face'))
  await first.close()
  const next = make((_url, { headers }) => {
    ranges.push(headers.range)
    return partial(16)
  })
  assert.equal((await next.list())[0].received, 16)
  assert.equal((await next.install(['face']))[0].state, 'ready')
  assert.equal(ranges.at(-1), 'bytes=16-')
  assert.deepEqual(await readFile(file), payload)
})

test('镜像拒绝续传或回复错位后即使从零重试未收到文件，也保留旧断点给下一来源', async (t) => {
  const { make, file, part } = await setup(t)
  for (const status of [206, 416]) {
    const prefix = payload.subarray(0, 8)
    await writeFile(part, prefix)
    const ranges: (string | undefined)[] = []
    const store = make((url, { headers }) => {
      ranges.push(headers.range)
      if (url === original.url) return partial(8)
      if (headers.range) return status === 416 ? { status } : partial(9)
      return { ...ok(), body: Readable.from([]) }
    }, [model('face', payload, [domestic, original])])
    assert.equal((await store.install(['face']))[0].state, 'ready')
    assert.deepEqual(ranges, ['bytes=8-', undefined, 'bytes=8-'])
    assert.deepEqual(await readFile(file), payload)
    await store.remove('face')
  }
})

test('服务器忽略 Range 后正文迟迟未到，取消保留旧断点，不再换源或走代理', async (t) => {
  const { make, file, part } = await setup(t)
  const prefix = payload.subarray(0, 8)
  await writeFile(part, prefix)
  const waiting = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const attempts: [string, boolean, string][] = []
  const store = make((url, { proxy, headers }) => {
    attempts.push([url, proxy, headers.range])
    return {
      status: 200,
      body: (async function* () {
        yield Buffer.alloc(0)
        waiting.resolve()
        await release.promise
        yield payload
      })(),
    }
  }, [model('face', payload, [domestic, original])])
  const run = store.install(['face'], { allowProxy: true })
  await waiting.promise
  store.cancel('face')
  const [paused] = await run
  release.resolve()
  await store.close()
  assert.equal(paused.state, 'missing')
  assert.equal(paused.received, prefix.length)
  assert.deepEqual(attempts, [[domestic.url, false, 'bytes=8-']])
  assert.deepEqual(await readFile(part), prefix)
  await assert.rejects(readFile(file))
  const next = make((_url, { headers }) => {
    assert.equal(headers.range, 'bytes=8-')
    return partial(8)
  })
  assert.equal((await next.install(['face']))[0].state, 'ready')
  assert.deepEqual(await readFile(file), payload)
})

test('未请求的 206、伪装成完整件的范围响应和重复或冲突的头都不可激活', async (t) => {
  const { make, file, part } = await setup(t)
  for (const response of [
    partial(0),
    { ...partial(0), status: 200 },
    { ...ok(), headers: { 'Content-Length': String(payload.length), 'content-length': '1' } },
    { ...ok(), headersDistinct: { 'content-length': [String(payload.length), '1'] } },
    { ...ok(), headers: { 'content-length': [String(payload.length)], 'Transfer-Encoding': 'chunked' } },
    { ...ok(), headers: { 'Content-Encoding': ['gzip'] } },
    { ...ok(), headers: { 'Content-Type': 'multipart/byteranges' } },
    { ...ok(), headers: { 'Content-Type': 'application/json' } },
  ]) {
    const store = make(() => response)
    assert.equal((await store.install(['face']))[0].state, 'error')
    await assert.rejects(store.path('face'))
    await assert.rejects(readFile(file))
    await assert.rejects(readFile(part))
  }
})

test('断点校验拒绝错误尾部、总量、响应长度及越界内容，保留原始前缀', async (t) => {
  const { make, part, file } = await setup(t)
  const cut = 8
  const prefix = payload.subarray(0, cut)
  await writeFile(part, prefix)
  const total = payload.length
  const range = 'bytes ' + cut + '-' + (total - 1) + '/' + total
  for (const response of [
    { ...partial(cut), headers: { 'Content-Range': 'bytes 8-9/' + total } },
    { ...partial(cut), headers: { 'Content-Range': range + '0' } },
    { ...partial(cut), headers: { 'Content-Range': [range, range] } },
    { ...partial(cut), headers: { 'Content-Range': range, 'Content-Length': String(total) } },
    { ...partial(cut), body: Readable.from([payload.subarray(cut), Buffer.of(0)]) },
  ]) {
    const store = make((_url, { headers }) => headers.range ? response : { status: 503 })
    const [state] = await store.install(['face'])
    assert.equal(state.state, 'error')
    assert.equal(state.received, cut)
    assert.deepEqual(await readFile(part), prefix)
    await assert.rejects(readFile(file))
  }
  const store = make(() => ({
    ...partial(cut),
    headers: { 'Content-Range': [range], 'Content-Length': [String(total - cut)] },
  }))
  assert.equal((await store.install(['face']))[0].state, 'ready')
  assert.deepEqual(await readFile(file), payload)
})

test('最后一字节后断开不发送超出末尾的 Range，只在整件摘要通过后就绪', async (t) => {
  const { make, file } = await setup(t)
  const requests: string[] = []
  const store = make((url) => {
    requests.push(url)
    return {
      status: 200,
      body: (async function* () {
        yield payload
        throw Error('reset after final byte')
      })(),
    }
  }, [model('face', payload, [domestic, original])])
  assert.equal((await store.install(['face']))[0].state, 'ready')
  assert.deepEqual(requests, [domestic.url])
  assert.deepEqual(await readFile(file), payload)
})

test('批量取消停止正在读取和排队的模型，重试不重新排队或下载已校验的依赖', async (t) => {
  const { make, dir, events } = await setup(t)
  const fixtures = ['a', 'b', 'c'].map((id) =>
    model(id, payload, [{ ...domestic, url: domestic.url + '/' + id }]))
  const started = Promise.withResolvers<void>()
  const wake = Promise.withResolvers<void>()
  const seen: string[] = []
  let interrupt = true
  const store = make((url, { headers }) => {
    const id = basename(url)
    seen.push(id + ':' + (headers.range ?? 'full'))
    if (id !== 'b') return ok()
    if (!interrupt) return partial(7)
    return {
      status: 200,
      body: (async function* () {
        yield payload.subarray(0, 7)
        started.resolve()
        await wake.promise
      })(),
    }
  }, fixtures)
  const ids = fixtures.map((row) => row.id)
  const batch = store.install(ids)
  await started.promise
  for (const id of ids) store.cancel(id)
  const stopped = await batch
  wake.resolve()
  assert.deepEqual(stopped.map(({ state, received }: State) => [state, received]), [
    ['ready', payload.length], ['missing', 7], ['missing', 0],
  ])
  assert.equal(store.busy, false)
  assert.deepEqual(await readFile(join(dir, '.b.task.part')), payload.subarray(0, 7))
  await assert.rejects(store.path('b'))
  events.length = 0
  interrupt = false
  assert.ok((await store.install(ids)).every((s: State) => s.state === 'ready'))
  assert.ok(events.every((state) => state.id !== 'a' || state.state === 'ready'))
  assert.deepEqual(seen, ['a:full', 'b:full', 'b:bytes=7-', 'c:full'])
})

test('请求途中更换了同长度暂存文件时拒绝追加，也不拿本地错误换源', async (t) => {
  const { make, part } = await setup(t)
  await writeFile(part, payload.subarray(0, 8))
  const replacement = Buffer.alloc(8, 75)
  const seen: string[] = []
  const store = make(async (url) => {
    seen.push(url)
    await rename(part, part + '.old')
    await writeFile(part, replacement)
    return partial(8)
  }, [model('face', payload, [domestic, original])])
  const [state] = await store.install(['face'], { allowProxy: true })
  assert.equal(state.state, 'error')
  assert.match(state.error, /暂存文件已变更/)
  assert.deepEqual(await readFile(part), replacement)
  assert.deepEqual(seen, [domestic.url])
})

test('拒绝异常 Range 与伪装重定向列表，可信重定向保留断点且拒绝隐式代理', async () => {
  for (const offset of [-1, 0.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    let sent = false
    await assert.rejects(openModel(domestic, {
      offset,
      signal: new AbortController().signal,
      transport: () => { sent = true },
    }))
    assert.equal(sent, false)
  }
  const signal = new AbortController().signal
  await assert.rejects(openModel({ ...domestic, redirectHosts: 'unlisted.example' }, {
    signal,
    transport: () => ({ status: 302, headers: { location: 'https://unlisted.example/file' } }),
  }), /未授权/)
  const ranges: string[] = []
  const result = await openModel(original, {
    signal,
    offset: 4,
    proxy: 'true',
    transport: (_url: string, { headers, proxy }: Options) => {
      assert.equal(proxy, false)
      ranges.push(headers.range)
      return ranges.length === 1
        ? { status: 307, headers: { Location: ['https://cas-bridge.xethub.hf.co/blob'] } }
        : partial(4)
    },
  })
  result.body.destroy()
  assert.deepEqual(ranges, ['bytes=4-', 'bytes=4-'])
})
