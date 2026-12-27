import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import endpoint from '../../desktop/hub-endpoint.json' with { type: 'json' }
import { createSources } from '../../desktop/hub-sources.cjs'
import { createStats } from '../../desktop/hub-stats.cjs'

const root = endpoint.cloudflare
const zero = { downloads: 0, likes: 0, ratingCount: 0, ratingSum: 0, liked: false, myRating: 0 }
const list = { kind: 'preset', action: 'list' }
const vote = { kind: 'preset', id: 'sun', version: 1, action: 'like', value: true }
const sun = { ...zero, downloads: 73, likes: 8, ratingCount: 2, ratingSum: 7 }
const sky = { ...zero, downloads: 12, likes: 9, ratingCount: 1, ratingSum: 5 }
type Request = { url: string; token: string; limit: number; body?: string }

// Neither the test double nor the source manager makes a network request.
async function fixture(t: TestContext) {
  const parent = await fs.realpath(tmpdir())
  const dir = await fs.realpath(await fs.mkdtemp(join(parent, 'stride-stats-')))
  const folder = join(dir, 'stats')
  const sources = createSources(dir)
  const requests: Request[] = []
  let response: unknown = { rows: {} }
  const send = async (url: string, options: Omit<Request, 'url'>) => {
    requests.push({ url, ...options })
    if (response instanceof Error) throw response
    return Buffer.isBuffer(response) ? response : Buffer.from(JSON.stringify(response))
  }
  const open = () => createStats(folder, sources, send)
  t.after(async () => {
    assert.equal(dirname(dir), parent)
    assert.match(basename(dir), /^stride-stats-[a-z0-9]+$/i)
    assert.equal(await fs.realpath(dir), dir)
    await fs.rm(dir, { recursive: true, force: true })
  })
  return {
    folder,
    requests,
    open,
    stats: open(),
    configure: sources.configure,
    reply(data: unknown) {
      response = data
    },
  }
}

const rank = {
  kind: 'preset',
  source: 'cloudflare',
  action: 'rank',
  catalog: 'b'.repeat(64),
  order: 'downloads',
}
const entry = (id: string) => ({
  id,
  version: 1,
  title: '作品' + id,
  author: 'author',
  category: '婚纱',
  description: '示例',
  tags: [],
  sha256: 'a'.repeat(64),
})
test('日常和排行都只取当前页，v1 写入更新当前视图并沿用身份', async (t) => {
  const { requests, stats, reply } = await fixture(t)
  reply({ rows: { 'sun.1': sun, 'dark.2': zero } })
  const first = await stats({ ...list, keys: ['sun.1', 'dark.2', 'missing.1'] })
  assert.deepEqual(first, { mode: 'community', rows: { 'sun.1': sun } })
  assert.equal(requests[0].url, root + 'v2/preset?items=sun.1,dark.2,missing.1')
  assert.equal(requests[0].body, undefined)
  assert.ok(requests[0].limit <= 8 * 1024)
  reply({ rows: { 'sky.1': sky } })
  assert.deepEqual((await stats({ ...list, keys: ['sky.1'] })).rows, { 'sky.1': sky })
  assert.equal(requests[1].url, root + 'v2/preset?items=sky.1')
  assert.ok(requests.every((request) => request.url.includes('?items=')))

  assert.equal((await stats(list)).mode, 'local')
  reply({ rows: { 'sky.1': sky, 'sun.1': sun }, entries: [entry('sun'), entry('sky')] })
  const ranked = await stats(rank)
  assert.equal(requests[2].url, root + 'v2/preset?order=downloads&catalog=' + rank.catalog + '&brief=1')
  assert.deepEqual(
    ranked.entries.map((e: { id: string }) => e.id),
    ['sun', 'sky'],
  )
  assert.deepEqual(await stats(rank), ranked)
  assert.equal(requests.length, 3)
  const updated = { ...sun, likes: 9, liked: true }
  reply({ row: updated })
  const after = await stats(vote)
  assert.deepEqual(after.rows, { 'sun.1': updated, 'sky.1': sky })
  assert.equal(requests[3].url, root + 'v1/preset')
  assert.deepEqual(JSON.parse(requests[3].body!), { id: 'sun', version: 1, action: 'like', value: true })
  assert.equal(new Set(requests.map((request) => request.token)).size, 1)
  assert.match(requests[0].token, /^[a-f0-9]{64}$/)
  assert.ok(!JSON.stringify(after).includes(requests[0].token))
  reply({ rows: {} })
  const many = Array.from({ length: 24 }, (_, i) => 'row-' + i + '.1')
  await stats({ ...list, kind: 'workflow', keys: many })
  assert.equal(requests.at(-1)?.url, root + 'v2/workflow?items=' + many.join(','))
})

test('空页不发送请求，拒绝重复、非法与超限条目，GitHub 禁止统计且不创建文件', async (t) => {
  const { stats, requests, folder, configure } = await fixture(t)
  assert.deepEqual((await stats({ ...list, keys: [] })).rows, {})
  for (const keys of [
    null,
    {},
    'sun.1',
    new Array(1),
    [false],
    ['sun.1', 'sun.1'],
    ['A.1'],
    ['sun.0'],
    ['sun.01'],
    ['sun.1000000'],
    ['sun.1,sky.1'],
    ['sun.1?url=x'],
    ['sun.1&actor=all'],
    ['../sun.1'],
    ['a'.repeat(49) + '.1'],
    Array.from({ length: 25 }, (_, i) => 's' + i + '.1'),
  ])
    await assert.rejects(stats({ ...list, keys }), /排名/)
  await assert.rejects(stats({ ...list, keys: ['sun.1'], url: root }), /字段/)
  await assert.rejects(stats({ ...vote, keys: ['sun.1'] }), /字段/)
  await assert.rejects(stats({ ...list, kind: 'model' }), /排名/)
  await configure({ action: 'activate', kind: 'preset', id: 'official' })
  for (const request of [
    list,
    { ...list, keys: ['sun.1'] },
    vote,
    { ...vote, action: 'download' },
    { ...vote, action: 'rate', value: 4 },
  ])
    assert.deepEqual(await stats(request), { mode: 'local', rows: {} })
  assert.equal(requests.length, 0)
  await assert.rejects(fs.access(folder), { code: 'ENOENT' })
})

test('第三方也按页查询，统计切换、团队来源和不同库不相互污染', async (t) => {
  const { stats, requests, reply, configure, open } = await fixture(t)
  const third = 'https://stats.example.org/team/'
  await configure({ action: 'save', id: 'cloudflare', stats: third })
  reply({ rows: { 'sun.1': sun } })
  const single = await stats({ ...list, keys: ['sun.1'] })
  assert.deepEqual(single, { mode: 'community', rows: { 'sun.1': sun } })
  assert.equal(requests[0].url, third + 'v2/preset?items=sun.1')
  reply({ row: { ...sun, likes: 9, liked: true } })
  await stats(vote)
  assert.equal(requests[1].url, third + 'v1/preset')
  assert.equal(requests[1].token, requests[0].token)
  await configure({ action: 'save', id: 'cloudflare', stats: '' })
  const local = await open()({ ...list, keys: ['sun.1'] })
  assert.deepEqual(local, { mode: 'local', rows: { 'sun.1': { ...zero, liked: true, likes: 1 } } })
  assert.deepEqual((await stats({ ...list, keys: ['sky.1'] })).rows, {})
  await stats({ ...vote, id: 'sky', action: 'rate', value: 4 })
  assert.deepEqual((await stats({ ...list, kind: 'workflow' })).rows, {})
  assert.equal(requests.length, 2)
  await configure({
    action: 'save',
    kind: 'preset',
    name: '自建源',
    url: 'https://cdn.example.org/',
    stats: third,
  })
  reply({ rows: { 'sun.1': sun } })
  assert.deepEqual((await stats({ ...list, keys: ['sun.1'] })).rows, { 'sun.1': sun })
  assert.equal(requests[2].url, third + 'v2/preset?items=sun.1')
  assert.notEqual(requests[2].token, requests[0].token)
  await configure({ action: 'reset', kind: 'preset' })
  await configure({ action: 'save', id: 'cloudflare', stats: root })
  reply({ row: { ...sky, ratingCount: 2, ratingSum: 9, myRating: 4 } })
  const restored = await stats({ ...vote, id: 'sky', action: 'rate', value: 4 })
  assert.equal(restored.mode, 'community')
  assert.deepEqual(Object.keys(restored.rows), ['sky.1'])
  assert.notEqual(requests[3].token, requests[0].token)
  await configure({
    action: 'save',
    kind: 'preset',
    name: '另一个目录',
    url: 'https://other.example.org/',
    stats: root,
  })
  reply({ rows: { 'sun.1': sun } })
  await stats({ ...list, keys: ['private-entry.1'] })
  assert.equal(requests.length, 4)
})

test('断网、超限、未请求的记录和错误数据仅回退到同一页的本机记录', async (t) => {
  const { stats, requests, reply } = await fixture(t)
  reply(new Error('offline'))
  await stats(vote)
  await stats({ ...vote, id: 'sky', action: 'download' })
  const keys = ['sun.1']
  reply({ rows: { 'sun.1': sun } })
  assert.deepEqual((await stats({ ...list, keys })).rows, { 'sun.1': sun })
  for (const bad of [
    new Error('offline'),
    Buffer.from([255]),
    Buffer.alloc(8 * 1024 + 1, 32),
    { rows: { 'sky.1': sky } },
    { rows: { 'sun.1': sun, 'sky.1': sky } },
    { rows: { 'sun.1': { ...sun, actor: 'private' } } },
    { rows: { 'sun.1': { ...sun, liked: 1 } } },
    { rows: { 'sun.1': { ...sun, ratingSum: 11 } } },
    { rows: { 'sun.1': { ...sun, ratingCount: 1, ratingSum: 4, myRating: 5 } } },
    { rows: { 'sun.1': sun }, meta: 'private' },
  ]) {
    reply(bad)
    const fallback = await stats({ ...list, keys })
    assert.equal(fallback.mode, 'local')
    assert.ok(fallback.warning)
    assert.deepEqual(fallback.rows, { 'sun.1': { ...zero, likes: 1, liked: true } })
  }
  assert.ok(requests.every((request) => request.url.endsWith('?items=sun.1') || request.body))
  const unlike = await stats({ ...vote, value: false })
  assert.deepEqual(unlike.rows, { 'sun.1': zero })
  assert.match(unlike.warning, /本机/)
})

test('每页最多 24 条，按游标继续，过滤只使用位置位图，访问其他来源不读取 Cloudflare', async (t) => {
  const { stats, reply, requests, configure } = await fixture(t)
  const entries = Array.from({ length: 24 }, (_, i) => entry('r' + i))
  const page = { entries, rows: { 'r0.1': sky }, next: '0_23' }
  const filtered = { ...rank, order: 'rating', include: 'f'.repeat(2500) }
  reply(page)
  assert.equal((await stats(filtered)).next, page.next)
  assert.equal(requests.length, 1)
  reply({ entries: [entry('last')], rows: {} })
  const end = await stats({ ...filtered, after: page.next })
  assert.equal(end.next, undefined)
  assert.equal(end.entries[0].id, 'last')
  assert.equal(
    requests[1].url,
    root +
      'v2/preset?order=rating&catalog=' +
      rank.catalog +
      '&brief=1&after=0_23&include=' +
      filtered.include,
  )
  await stats(filtered)
  assert.equal(requests.length, 2)
  reply({ row: { ...sun, liked: true } })
  await stats(vote)
  reply(page)
  await stats(filtered)
  assert.equal(requests.length, 4)
  for (const request of [
    { order: 'foo' },
    { query: 'private' },
    { catalog: 'a' },
    { after: '0_1&extra=1' },
    { after: '1_12345' },
    { include: 'e'.repeat(2501) },
    { include: ['a'] },
    { keys: [] },
    { source: 'official' },
  ])
    await assert.rejects(stats({ ...rank, ...request }))
  await configure({ action: 'save', id: 'cloudflare', stats: 'https://stats.example.org/' })
  assert.equal((await stats(filtered)).next, page.next)
  assert.equal(requests.length, 5)
  assert.ok(requests.at(-1)?.url.startsWith('https://stats.example.org/v2/preset?order=rating&'))
})

test('排行响应超限、摘要异常、意外记录以及不前进的游标不触发全榜回退', async (t) => {
  const { stats, reply, requests } = await fixture(t)
  const entries = Array.from({ length: 24 }, (_, i) => entry('r' + i))
  const full = { entries, rows: {}, next: '0_23' }
  for (const bad of [
    { ...full, entries: [...entries, entry('overflow')] },
    { ...full, entries: [...entries.slice(1), entry('r3')] },
    { ...full, entries: [{ ...entry('r4'), sha256: 'invalid' }] },
    { ...full, rows: { 'other.1': sky } },
    { ...full, next: 'see-more' },
    full,
    { ...full, next: '1_42', debug: true },
    Buffer.alloc(128 * 1024 + 1),
    Error('offline'),
  ]) {
    reply(bad)
    await assert.rejects(stats({ ...rank, after: '0_23' }), /排行榜/)
  }
  assert.equal(requests.length, 9)
  assert.ok(
    requests.every((r) => r.url.includes('?order=downloads&catalog=') && r.url.endsWith('&after=0_23')),
  )
})
