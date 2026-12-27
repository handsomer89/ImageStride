import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHub } from '../../desktop/hub.cjs'
import endpoints from '../../desktop/hub-endpoint.json' with { type: 'json' }
import { hubCode, parseHubCode, parseHubIndex } from '../../src/core/hub.ts'

const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const payload = JSON.stringify({ test: '保留原始字节' })
const row = {
  title: '自然光',
  category: '光影',
  tags: ['室内'],
  author: 'tester',
  description: '柔和的窗光',
  id: 'light-01',
  version: 2,
  sha256: sha(payload),
}
const index = (entries: unknown[] = [row], kind = 'preset') =>
  JSON.stringify({ format: 'ImageStrideHub', kind, version: 1, entries })
const req = { kind: 'preset', id: row.id, version: row.version, digest: row.sha256, preview: false } as const

test('共享口令仅指向明确的资源类型、条目和版本，拒绝旧口令和外部链接', () => {
  for (const [prefix, kind] of [
    ['P', 'preset'],
    ['W', 'workflow'],
    ['M', 'model'],
  ] as const) {
    const code = 'IS2.' + prefix + '.light-01.2'
    const decoded = parseHubCode(' ' + code.toLowerCase() + '\n')
    assert.deepEqual(decoded, { kind, id: 'light-01', version: 2 })
    assert.equal(hubCode(decoded!), code)
  }
  for (const code of [
    'IS1.P.a.1',
    'IS2.W.a.0',
    'IS2.M.a.0001',
    'IS2.W.https://example.org.1',
    'IS2.W../x.2',
    'IS2.X.a.1',
    'IS2.P.a.1?x',
    'IS2.P.a.1000000',
  ])
    assert.equal(parseHubCode(code), undefined)
})

test('共享索引按版本区分，忽略远端 URL 和可执行字段，拒绝同版重名、损坏的摘要或无效分类', () => {
  const [item, second] = parseHubIndex(
    index([
      { ...row, command: 'anything', url: 'file:///local' },
      { ...row, version: 1 },
    ]),
    'preset',
  )
  assert.equal(item.id, row.id)
  assert.equal(second.version, 1)
  assert(!('command' in item))
  assert(!('url' in item))
  assert.throws(() => parseHubIndex(index([row, row]), 'preset'))
  assert.throws(() => parseHubIndex(index(), 'workflow'))
  for (const changes of [
    { id: '../name' },
    { version: '1' },
    { sha256: '' },
    { tags: [1] },
    { category: 'foo/bar' },
    { title: 'a\u202eb' },
    { previewSha256: 'abc' },
  ])
    assert.throws(() => parseHubIndex(index([{ ...row, ...changes }]), 'preset'))
  assert.throws(() => parseHubIndex(index([{ ...row, modelId: 'other' }], 'model'), 'model'))
  assert.equal(parseHubIndex(index([{ ...row, modelId: row.id }], 'model'), 'model')[0].modelId, row.id)
})

test('固定 GitHub 地址、同次请求合并、索引失效保留缓存、离线核对已下载的原始内容', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'imagestride-hub-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const requests: string[] = []
  let reply = index()
  const service = createHub(dir, () => ({
    fetch: async (url: string, init: RequestInit) => {
      requests.push(url)
      assert.equal(init.method, 'GET')
      assert.equal(init.credentials, 'omit')
      assert.equal(init.redirect, 'error')
      if (!reply) throw Error('offline')
      return new Response(reply)
    },
  }))
  await service.configure({ action: 'activate', kind: 'preset', id: 'official' })
  const [one, two] = await Promise.all([service.read({ kind: 'preset' }), service.read({ kind: 'preset' })])
  assert.deepEqual(one, two)
  assert.equal(requests.length, 1)
  assert.equal(
    requests[0],
    'https://raw.githubusercontent.com/handsomer89/ImageStride-Hub/main/presets/index.json',
  )
  assert.equal((await service.read({ kind: 'preset' })).cached, true)
  reply = index([{ ...row, category: '../file' }])
  const fallback = await service.read({ kind: 'preset', refresh: true })
  assert(fallback.cached && fallback.warning)
  assert.equal(fallback.text, index())
  reply = payload
  assert.deepEqual(await service.read(req), { text: payload, cached: false })
  assert(requests.at(-1)?.endsWith('/presets/light-01/2.islook'))
  reply = ''
  assert.deepEqual(await service.read(req), { text: payload, cached: true })
  const file = join(dir, row.sha256 + '.islook')
  assert.equal(await readFile(file, 'utf8'), payload)
  await writeFile(file, '{}')
  await assert.rejects(service.read(req))
  reply = payload + '\n'
  await assert.rejects(service.read(req), /校验/)
  reply = payload
  await service.read({ ...req, kind: 'workflow' })
  assert(requests.at(-1)?.endsWith('/workflows/light-01/2.isflow'))
  await service.read({ ...req, preview: true })
  assert(requests.at(-1)?.endsWith('/presets/light-01/2.preview.json'))
})

test('桥接拒绝任意路径、模型二进制和超限的响应流', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'imagestride-bounds-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  let requests = 0
  const service = createHub(dir, () => ({
    fetch: async () => {
      requests++
      return new Response(new Uint8Array(260 * 1024 + 1))
    },
  }))
  for (const bad of [
    { kind: '__proto__' },
    { ...req, version: NaN },
    { ...req, preview: 1 },
    { ...req, digest: 'foo' },
    { ...req, id: '../bad' },
    { ...req, kind: 'model' },
    { ...req, url: 'https://other.example/' },
    { kind: 'workflow', refresh: 1 },
  ])
    await assert.rejects(service.read(bad))
  assert.equal(requests, 0)
  await assert.rejects(service.read({ ...req, preview: true }), /过大/)
})

test('多仓库独立索引，口令带已保存的来源，恢复默认不会丢掉自定义缓存', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'imagestride-sources-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const custom: string[] = []
  const hub = createHub(
    dir,
    () => ({ fetch: async () => new Response(index()) }),
    async (url: string) => {
      custom.push(url)
      return Buffer.from(index([{ ...row, title: '二号仓库' }]))
    },
  )
  const original = await hub.read({ kind: 'preset' })
  const settings = await hub.configure({
    action: 'save',
    name: '实验库',
    url: 'https://example.com/looks',
    kind: 'preset',
  })
  const id = settings.active.preset
  const code = hubCode({ ...req, source: id })
  assert.match(code, /^IS2\.P\.light-01\.2\.[a-f0-9]{16}$/)
  assert.equal(parseHubCode(code)?.source, id)
  assert.equal(parseHubCode(code.replace('IS2.P', 'IS2.M')), undefined)
  const two = await hub.read({ kind: 'preset' })
  assert.equal(two.source, id)
  assert.equal(parseHubIndex(two.text, 'preset')[0].title, '二号仓库')
  assert.deepEqual(custom, ['https://example.com/looks/presets/index.json'])
  await hub.configure({ action: 'reset', kind: 'preset' })
  assert.equal((await hub.read({ kind: 'preset' })).text, original.text)
  assert.equal((await hub.read({ kind: 'preset', source: id })).cached, true)
  await hub.configure({ action: 'remove', id })
  await assert.rejects(hub.read({ kind: 'preset', source: id }))
  assert.equal(custom.length, 1)
})

test('未配置服务时只写本地，按来源、库、版本隔离，下载去重且点赞评分可修改、可撤销', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'imagestride-rank-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  let calls = 0
  const hub = createHub(
    dir,
    () => {
      calls++
      throw Error('不得联网')
    },
    () => {
      calls++
      throw Error('不得联网')
    },
  )
  await hub.configure({ action: 'save', id: 'cloudflare', stats: '' })
  const data = { kind: 'preset', id: 'sun', version: 1 }
  const updates = [
    ['download', true],
    ['download', true],
    ['like', true],
    ['rate', 3],
    ['rate', 5],
  ]
  await Promise.all(updates.map(([action, value]) => hub.stats({ ...data, action, value })))
  const list = { kind: 'preset', action: 'list' }
  const scores = await createHub(dir, () => {}).stats(list)
  assert.equal(scores.mode, 'local')
  assert.deepEqual(await hub.stats({ ...list, source: 'cloudflare' }), scores)
  assert.equal(hubCode({ ...data, source: 'cloudflare' }), 'IS2.P.sun.1')
  assert.deepEqual(scores.rows['sun.1'], {
    downloads: 1,
    likes: 1,
    ratingCount: 1,
    ratingSum: 5,
    liked: true,
    myRating: 5,
  })
  assert.deepEqual((await hub.stats({ ...list, kind: 'workflow' })).rows, {})
  await hub.configure({ action: 'save', kind: 'preset', name: '另一个', url: 'https://example.com/two' })
  assert.deepEqual((await hub.stats(list)).rows, {})
  await hub.configure({ action: 'reset', kind: 'preset' })
  await hub.stats({ ...data, action: 'like', value: false })
  const empty = await hub.stats({ ...data, action: 'rate', value: 0 })
  assert.deepEqual(empty.rows['sun.1'], {
    downloads: 1,
    likes: 0,
    ratingCount: 0,
    ratingSum: 0,
    liked: false,
    myRating: 0,
  })
  for (const bad of [
    { action: 'download', value: 2 },
    { action: 'like', value: 'no' },
    { action: 'rate', value: -1 },
    { action: 'rate', value: 6 },
    { action: 'rate', value: 2.1 },
    { action: 'like', value: true, photo: 'abc' },
  ])
    await assert.rejects(hub.stats({ ...data, ...bad }))
  assert.equal(calls, 0)
})

test('默认使用 Cloudflare，切换 GitHub 不读写统计也不发送匿名标识', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'imagestride-mirrors-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const tokens: string[] = [],
    fetched: string[] = []
  const hub = createHub(dir, () => ({
    fetch: async (url: string, opts: RequestInit) => {
      const auth = new Headers(opts.headers).get('authorization')
      if (url === endpoints.cloudflare + (opts.method === 'POST' ? 'v1/preset' : 'v2/preset?items=suit.1')) {
        assert.match(auth!, /^Bearer [a-f0-9]{64}$/)
        tokens.push(auth!)
        if (opts.method === 'POST') {
          assert.deepEqual(JSON.parse(String(opts.body)), {
            id: 'suit',
            version: 1,
            action: 'like',
            value: true,
          })
          return Response.json({
            row: { downloads: 4, likes: 2, ratingSum: 9, ratingCount: 2, liked: true, myRating: 0 },
          })
        }
        return Response.json({ rows: {} })
      }
      fetched.push(url)
      assert.equal(auth, null)
      return new Response(index())
    },
  }))
  assert.equal((await hub.read({ kind: 'preset' })).source, 'cloudflare')
  assert.equal((await hub.stats({ kind: 'preset', action: 'list', keys: ['suit.1'] })).mode, 'community')
  const vote = await hub.stats({
    kind: 'preset',
    source: 'cloudflare',
    action: 'like',
    id: 'suit',
    version: 1,
    value: true,
  })
  assert.equal(vote.rows['suit.1'].likes, 2)
  await hub.configure({ action: 'activate', kind: 'preset', id: 'official' })
  assert.equal((await hub.read({ kind: 'preset' })).source, 'official')
  for (const change of [
    { action: 'list' },
    { action: 'like', value: true },
    { action: 'rate', value: 5 },
    { action: 'download', value: true },
  ]) {
    const item = change.action === 'list' ? {} : { id: 'suit', version: 1 }
    assert.deepEqual((await hub.stats({ kind: 'preset', ...item, ...change })).rows, {})
  }
  assert.equal(new Set(tokens).size, 1)
  assert.equal(tokens.length, 2)
  assert.deepEqual(fetched, [
    endpoints.cloudflare + 'presets/index.json',
    endpoints.github + 'presets/index.json',
  ])
})

test('社区数据和本机数据分开，标识仅用于指定服务，正文有固定字段且无照片，异常时标注回退', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'imagestride-community-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const sends: { url: string; token: string; body?: string }[] = []
  const remote = { downloads: 30, likes: 1, ratingCount: 2, ratingSum: 9, liked: true, myRating: 4 }
  let invalid = false
  const hub = createHub(
    dir,
    () => {},
    async (url: string, opts: { token: string; body?: string }) => {
      sends.push({ url, token: opts.token, body: opts.body })
      if (invalid) return Buffer.from(JSON.stringify({ rows: { 'sky.1': { ...remote, ratingSum: 98765 } } }))
      return Buffer.from(JSON.stringify(opts.body ? { row: remote } : { rows: { 'sky.1': remote } }))
    },
  )
  const { id, name, url } = (await hub.configure()).sources.find((s) => s.id === 'cloudflare')
  const configure = (stats: string) =>
    hub.configure({ action: 'save', kind: 'workflow', name, id, url, stats })
  await configure('https://stats.example.com')
  const list = { action: 'list', kind: 'workflow', source: id, keys: ['sky.1'] }
  const scores = await hub.stats(list)
  assert.equal(scores.mode, 'community')
  assert.deepEqual(scores.rows['sky.1'], remote)
  const command = { action: 'rate', id: 'sky', version: 1, value: 4 }
  await hub.stats({ kind: 'workflow', source: id, ...command })
  assert.equal(sends[0].url, 'https://stats.example.com/v2/workflow?items=sky.1')
  assert.equal(sends[0].body, undefined)
  assert.deepEqual(JSON.parse(sends[1].body!), command)
  assert.match(sends[0].token, /^[a-f0-9]{64}$/)
  assert.equal(sends[0].token, sends[1].token)
  assert(!JSON.stringify(scores).includes(sends[0].token))
  invalid = true
  await configure('https://new.example.com/scores')
  const fallback = await hub.stats(list)
  assert.notEqual(sends[2].token, sends[0].token)
  assert.equal(fallback.mode, 'local')
  assert(fallback.warning)
  assert.equal(fallback.rows['sky.1'].ratingCount, 1)
  assert.equal(fallback.rows['sky.1'].downloads, 0)
})

test('自定义来源网络层仅使用公开解析地址，禁用不安全协议与请求凭据', async () => {
  const { isPublic, requestPublic } = await import('../../desktop/hub-transport.cjs')
  for (const host of [
    '::1',
    'fe80::2',
    'fd00::2',
    '::ffff:127.0.0.1',
    '127.0.0.1',
    '169.254.0.1',
    '10.0.0.1',
    '192.168.4.1',
    '172.16.1.2',
    '100.64.1.1',
    '198.18.1.1',
  ])
    assert.equal(isPublic(host), false)
  assert.equal(isPublic('1.1.1.1'), true)
  assert.equal(isPublic('2606:4700:4700::1111'), true)
  for (const url of [
    'http://example.com',
    'https://name:pass@example.com',
    'https://127.0.0.1/',
    'https://[::1]',
    'https://example.com/?a=1',
  ])
    await assert.rejects(requestPublic(url, { limit: 100 }))
})
