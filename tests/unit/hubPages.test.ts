import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { brotliCompressSync, constants } from 'node:zlib'
import { join, dirname, basename } from 'node:path'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createHub } from '../../desktop/hub.cjs'
import { parseHubPart } from '../../desktop/hub-index.mjs'
import endpoints from '../../desktop/hub-endpoint.json' with { type: 'json' }
import bundled from '../../src/assets/presetPreviews.json' with { type: 'json' }
import { loadHub, loadHubRank, fetchPreview, fetchPreset, type HubEntry } from '../../src/core/hub.ts'

const hash = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')
const packed = (obj: unknown) =>
  brotliCompressSync(Buffer.from(JSON.stringify(obj)), { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } })
const payload = Buffer.from(
  JSON.stringify({
    format: 'ImageStride',
    version: 2,
    preset: { name: '修图 0', values: { exposure: 0.2 } },
  }),
)
const pixel = Buffer.from(
  'UklGRjwAAABXRUJQVlA4IDAAAAAQAgCdASoBAAEAAUAmJaACdLoB+AH4AAPIAP7s4y/9ZVfJUfuS//aWN1IV/CoAAAA=',
  'base64',
)
const item = (i: number) => ({
  id: 'look-' + i,
  version: 2,
  title: '修图 ' + i,
  author: '摄影',
  category: i % 2 ? '婚纱' : '肤质肤色',
  tags: ['室外'],
  description: '测试',
  sha256: hash(payload),
})
async function fixture(t: TestContext) {
  const parent = await realpath(tmpdir())
  const dir = await realpath(await mkdtemp(join(parent, 'stride-pages-')))
  const requests: string[] = []
  const files = new Map<string, Buffer>()
  const service = createHub(dir, () => ({
    fetch: async (url: string, opts: RequestInit) => {
      requests.push(url)
      assert.equal(opts.redirect, 'error')
      const file = files.get(url)
      if (!file) return new Response(null, { status: 404 })
      return new Response(file)
    },
  }))
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', {
    value: { imageStride: { hubRead: service.read, hubStats: service.stats } },
    configurable: true,
  })
  t.after(async () => {
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else Reflect.deleteProperty(globalThis, 'window')
    assert.equal(dirname(dir), parent)
    assert.match(basename(dir), /^stride-pages-[a-z0-9]+$/i)
    assert.equal(await realpath(dir), dir)
    await rm(dir, { recursive: true, force: true })
  })
  return { service, requests, files, dir }
}

test('万条目录只加载前 24 款。排行不碰搜索表，筛选不发送搜索词，翻页、旧口令和配方各按需读取', async (t) => {
  const { files, requests, service, dir } = await fixture(t)
  const base = endpoints.cloudflare + 'pages/presets/'
  const kind = 'preset'
  const all = Array.from({ length: 9999 }, (_, i) => item(i))
  all.push({ ...item(2), version: 1 })
  const search = packed({
    format: 'ImageStrideSearch',
    version: 2,
    kind,
    entries: all.map((r) => [r.id, r.version, r.title, r.category, r.author, r.tags, r.description]),
  })
  const digest = hash(search)
  files.set(base + digest + '.isidx', search)
  const more = []
  for (let i = 24; i < all.length; i += 24) {
    const page = packed({ format: 'ImageStridePage', version: 2, kind, entries: all.slice(i, i + 24) })
    more.push(hash(page))
    files.set(base + hash(page) + '.isidx', page)
  }
  const root = {
    format: 'ImageStrideDirectory',
    version: 2,
    kind,
    first: all.slice(0, 24),
    total: 9999,
    count: 10000,
    categories: ['肤质肤色', '婚纱'],
    more,
    search: digest,
  }
  const index = base + 'index.isidx'
  files.set(index, packed(root))
  const [a, b] = await Promise.all([loadHub(), loadHub()])
  assert.equal(a.entries.length, 24)
  assert.deepEqual(b.entries, a.entries)
  assert.equal(a.paging?.total, 9999)
  assert.deepEqual(requests, [index])
  const paging = a.paging!
  const rank = endpoints.cloudflare + 'v2/preset?order=downloads&catalog=' + digest + '&brief=1'
  files.set(rank, Buffer.from(JSON.stringify({ entries: all.slice(555, 579), next: '0_578', rows: {} })))
  assert.equal((await loadHubRank(paging, 'downloads')).entries[0].id, 'look-555')
  await loadHubRank(paging, 'downloads')
  assert.deepEqual(requests, [index, rank])
  const second = await paging.page(1)
  assert.equal(second[0].id, 'look-24')
  assert.equal(requests.at(-1), base + more[0] + '.isidx')
  assert.equal(requests.length, 3)
  await assert.rejects(paging.page(-1))
  await assert.rejects(paging.page(417))
  const entries = await paging.search()
  assert.equal(entries.length, 10000)
  assert.equal(entries.at(-1)?.sha256, undefined)
  assert.equal(requests.at(-1), base + digest + '.isidx')
  const filter = rank + '&include=18' + '0'.repeat(2498)
  files.set(filter, Buffer.from(JSON.stringify({ entries: ['look-7.2', 'look-0.2'], rows: {} })))
  const result = await loadHubRank(paging, 'downloads', [entries[0], entries[7]])
  assert.equal(result.entries[0].id, 'look-7')
  assert.equal(requests.at(-1), filter)
  assert.equal((await paging.detail(entries.at(-1)!)).version, 1)
  assert.equal(requests.at(-1), base + more.at(-1) + '.isidx')
  assert.equal((await paging.page(416)).length, 15)
  assert.equal(requests.length, 6)
  const recipe = endpoints.cloudflare + 'presets/look-0/2.islook'
  files.set(recipe, payload)
  assert.equal((await fetchPreset(a.entries[0])).name, '修图 0')
  assert.equal(requests.at(-1), recipe)
  assert.equal(requests.length, 7)
  files.set(index, packed({ ...root, more: [] }))
  const fallback = await loadHub(true)
  assert(fallback.warning && fallback.cached)
  await writeFile(join(dir, more[0] + '.isidx'), 'broken')
  await service.read({ kind, source: 'cloudflare', part: 'page', digest: more[0] })
  assert.equal(requests.at(-1), base + more[0] + '.isidx')
})

test('GitHub 共享明度曲线按摘要和原生点格式校验，无效控制点不能通过', async (t) => {
  const { files, requests } = await fixture(t)
  const url = endpoints.github + 'presets/look-0/2.islook'
  const load = (luma: number[][]) => {
    const packet = JSON.parse(payload.toString())
    packet.preset.curves = { luma }
    const bytes = Buffer.from(JSON.stringify(packet))
    files.set(url, bytes)
    return fetchPreset({ ...item(0), kind: 'preset', source: 'official', sha256: hash(bytes) })
  }
  const luma = [[0, 0], [64, 48], [255, 255]]
  assert.deepEqual((await load(luma)).curves, { luma })
  await assert.rejects(load([[0, 0], [0, 80], [255, 255]]), /超出范围/)
  assert.deepEqual(requests, [url, url])
})

test('与随附样片相同的图零传输，重复的前后图只请求一次，GitHub 无 Cloudflare 请求', async (t) => {
  const { files, requests } = await fixture(t)
  const row: HubEntry = { ...item(1), kind: 'preset', source: 'official', previewSha256: '0'.repeat(64) }
  const pairs = Object.entries(bundled.byDigest)
  const before = pairs.find(([, name]) => !name)![0]
  for (const [digest, name] of pairs) {
    const image = name ? bundled.after[name as keyof typeof bundled.after] : bundled.before
    assert.equal(hash(Buffer.from(image.split(',')[1], 'base64')), digest)
    const pair = await fetchPreview({ ...row, beforeSha256: before, afterSha256: digest })
    assert.equal(pair?.after === image, true)
  }
  assert.equal(requests.length, 0)
  const address = endpoints.github + 'previews/' + hash(pixel) + '.webp'
  files.set(address, pixel)
  const one = { ...row, beforeSha256: hash(pixel), afterSha256: hash(pixel) }
  await Promise.all([fetchPreview(one), fetchPreview(one)])
  await fetchPreview(one)
  assert.deepEqual(requests, [address])
})

test('只接受固定路径、已验证的摘要、有限解压包，以及同一来源的旧版 404 回退', async (t) => {
  const { dir, files, requests, service } = await fixture(t)
  const req = { part: 'page', kind: 'preset', digest: 'a'.repeat(64) }
  for (const bad of [
    { ...req, kind: 'model' },
    { ...req, id: 'unsafe' },
    { ...req, part: 'start' },
    { ...req, part: 'search', digest: '../link' },
    { ...req, url: 'https://other.invalid/' },
    { ...req, part: 'image', refresh: true },
    { ...req, part: 'unknown' },
  ])
    await assert.rejects(service.read(bad))
  assert.equal(requests.length, 0)
  const base = endpoints.cloudflare + 'pages/presets/'
  for (const bytes of [
    packed({ version: 1 }),
    packed('X'.repeat(132 * 1024)),
    Buffer.concat([
      packed({ format: 'ImageStridePage', kind: 'preset', version: 2, entries: [item(0)] }),
      Buffer.from([0]),
    ]),
  ]) {
    files.set(base + hash(bytes) + '.isidx', bytes)
    await assert.rejects(service.read({ ...req, digest: hash(bytes) }))
  }
  files.set(base + req.digest + '.isidx', packed({}))
  await assert.rejects(service.read(req), /校验/)
  for (const row of [
    { ...item(0), beforeSha256: 'x' },
    { ...item(0), previewSha256: hash(pixel), afterSha256: hash(pixel) },
  ])
    assert.throws(() =>
      parseHubPart(
        { format: 'ImageStridePage', version: 2, kind: 'preset', entries: [row] },
        'preset',
        'page',
      ),
    )
  const custom: string[] = []
  const hub = createHub(
    dir,
    () => {
      throw Error('跨来源')
    },
    async (url: string) => {
      custom.push(url)
      if (url.endsWith('.isidx')) throw Object.assign(new Error('missing'), { code: 'HUB_NOT_FOUND' })
      return Buffer.from(
        JSON.stringify({ format: 'ImageStrideHub', version: 1, kind: 'preset', entries: [item(9)] }),
      )
    },
  )
  await hub.configure({
    action: 'save',
    kind: 'preset',
    url: 'https://shared.example.org/team/',
    name: '小组',
  })
  for (let i = 0; i < 2; i++) await hub.read({ kind: 'preset', part: 'start' })
  assert.deepEqual(custom, [
    'https://shared.example.org/team/pages/presets/index.isidx',
    'https://shared.example.org/team/presets/index.json',
  ])
})
