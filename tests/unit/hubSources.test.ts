import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { createSources } from '../../desktop/hub-sources.cjs'
import endpoint from '../../desktop/hub-endpoint.json' with { type: 'json' }

const { cloudflare } = endpoint
const official = {
  id: 'official',
  name: 'GitHub',
  official: true,
  url: 'https://raw.githubusercontent.com/handsomer89/ImageStride-Hub/main/',
}
const mirror = { id: 'cloudflare', name: 'Cloudflare', official: true, url: cloudflare, stats: cloudflare }
const defaults = {
  sources: [official, mirror],
  active: { preset: 'cloudflare', workflow: 'cloudflare', model: 'official' },
}
const idOf = (url: string) => createHash('sha256').update(url).digest('hex').slice(0, 16)
const save = (url: string, kind = 'preset', name = '团队资源') => ({ action: 'save', name, url, kind })
async function fixture(t: TestContext) {
  const parent = await fs.realpath(tmpdir())
  const root = await fs.realpath(await fs.mkdtemp(join(parent, 'stride-sources-')))
  const dir = join(root, '测试配置', 'hub')
  t.after(async () => {
    assert.equal(dirname(root), parent)
    assert.match(basename(root), /^stride-sources-[a-z0-9]+$/i)
    assert.equal(await fs.realpath(root), root)
    await fs.rm(root, { recursive: true, force: true })
  })
  return { root, dir, file: join(dir, 'hub-sources.json'), ...createSources(dir) }
}

test('预设与工作流默认使用 Cloudflare，模型固定为无统计服务的 GitHub', async (t) => {
  const { configure, resolve, dir } = await fixture(t)
  const before = await configure()
  assert.deepEqual(before, defaults)
  assert.match(cloudflare, /^https:\/\/[^/?#]+(?:\/[^?#]*)?\/$/)
  before.sources[0].name = '替换'
  before.active.model = 'spoof'
  assert.deepEqual(await resolve('model'), official)
  assert.deepEqual(await resolve('preset'), mirror)
  assert.deepEqual(await resolve('workflow'), mirror)
  assert.deepEqual(await resolve('workflow', 'official'), official)
  await assert.rejects(fs.access(dir), { code: 'ENOENT' })
  const edit = { ...official, kind: 'preset', action: 'save' }
  for (const invalid of [
    { ...edit, name: '自建仓库' },
    { ...edit, url: 'https://another.example.org/' },
    { ...edit, ...mirror, id: 'official' },
    { ...edit, ...mirror, name: '备用来源' },
    { ...edit, ...mirror, url: 'https://another.example.org/' },
    { ...edit, ...mirror, official: false },
    { ...save('https://another.example.org/'), official: true },
    save('https://another.example.org/', 'workflow', 'GitHub'),
    save('https://another.example.org/', 'preset', 'Cloudflare'),
    save(cloudflare, 'preset', '伪装的镜像'),
    save('https://github.com/handsomer89/ImageStride-Hub', 'preset', '伪装的仓库'),
    { action: 'remove', id: 'official' },
    { action: 'remove', id: 'cloudflare' },
    { action: 'activate', kind: 'model', id: 'official' },
    { action: 'reset', kind: 'model' },
    { ...save('https://another.example.org/'), kind: 'model' },
    { ...edit, stats: 'http://localhost:3000' },
    { ...edit, stats: 'https://127.0.0.1/' },
    { ...edit, stats: cloudflare },
    { action: 'save', id: 'official', stats: 'https://scores.example.org/' },
    { action: 'save', id: 'official', stats: '' },
  ])
    await assert.rejects(configure(invalid))
  await assert.rejects(resolve('model', 'custom'), /官方/)
  await assert.rejects(resolve('model', 'cloudflare'), /GitHub/)
  assert.deepEqual(await resolve('workflow', 'cloudflare'), mirror)
})

test('保留 0.96 显式选择的 GitHub，忽略旧统计覆盖并在下次保存时清除', async (t) => {
  const { configure, resolve, dir, file } = await fixture(t)
  await fs.mkdir(dir, { recursive: true })
  const old = {
    active: { preset: 'official', workflow: 'official', model: 'cloudflare' },
    officialStats: { official: 'https://scores.example.org/', cloudflare: null },
    sources: [{ ...official, stats: cloudflare }],
  }
  await fs.writeFile(file, JSON.stringify(old))
  for (const kind of ['preset', 'workflow', 'model']) assert.deepEqual(await resolve(kind), official)
  const reset = await configure({ action: 'reset', kind: 'preset' })
  assert.deepEqual(reset.active, { preset: 'cloudflare', workflow: 'official', model: 'official' })
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')).officialStats, { cloudflare: null })
  assert.deepEqual(await createSources(dir).resolve('workflow'), official)
  assert.equal((await resolve('preset')).stats, undefined)
  await configure({ action: 'activate', kind: 'preset', id: 'official' })
  assert.deepEqual(await createSources(dir).resolve('preset'), official)
})

test('Cloudflare 可单独更改统计，关闭或恢复会跨重启保留，且不改变当前来源', async (t) => {
  const { configure, dir, file } = await fixture(t)
  const saved = await configure(save('https://example.org/people'))
  const switched = await configure({ action: 'activate', kind: 'workflow', id: 'cloudflare' })
  const active = { preset: saved.active.preset, workflow: 'cloudflare', model: 'official' }
  assert.deepEqual(switched.active, active)
  const custom = await configure({
    action: 'save',
    id: 'cloudflare',
    stats: 'https://scores.example.org/api',
  })
  assert.equal(custom.sources[1].stats, 'https://scores.example.org/api/')
  assert.deepEqual(custom.active, active)
  assert.deepEqual(custom.sources[0], official)
  const off = await configure({ ...mirror, action: 'save', stats: undefined })
  assert.deepEqual(off.active, active)
  assert.equal(off.sources[1].stats, undefined)
  const restarted = createSources(dir)
  assert.deepEqual(await restarted.configure(), off)
  assert.equal((await restarted.resolve('workflow')).stats, undefined)
  assert.ok(off.sources.every((row: { stats?: string }) => row.stats === undefined))
  const raw = JSON.parse(await fs.readFile(file, 'utf8'))
  assert.deepEqual(raw.officialStats, { cloudflare: null })
  const reset = await restarted.configure({ action: 'reset', kind: 'workflow' })
  assert.deepEqual(reset.active, active)
  assert.deepEqual(reset.sources, off.sources)
  assert.equal((await createSources(dir).resolve('workflow')).stats, undefined)
  await configure({ action: 'save', id: 'cloudflare', kind: 'preset', stats: cloudflare })
  const restored = await createSources(dir).configure()
  assert.deepEqual(restored.sources.slice(0, 2), defaults.sources)
  assert.equal(restored.active.preset, 'cloudflare')
  assert.equal(restored.active.model, 'official')
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')).officialStats, {})
  await assert.rejects(configure({ action: 'save', id: saved.active.preset, stats: 'https://example.org/' }))
})

test('GitHub、Gitee、静态目录和两类索引统一为固定 HTTPS 根地址，ID 由规范地址派生', async (t) => {
  const { configure, resolve } = await fixture(t)
  for (const [input, url] of [
    ['https://github.com/Studio/My-Looks.git', 'https://raw.githubusercontent.com/Studio/My-Looks/main/'],
    [
      'https://www.github.com/Studio/My-Looks/tree/v1.2/filters',
      'https://raw.githubusercontent.com/Studio/My-Looks/v1.2/filters/',
    ],
    [
      'https://github.com/Studio/My-Looks/blob/v1.2/filters/presets/index.json',
      'https://raw.githubusercontent.com/Studio/My-Looks/v1.2/filters/',
    ],
    [
      'https://raw.githubusercontent.com/Studio/My-Looks/refs/heads/main/sub/workflows/index.json',
      'https://raw.githubusercontent.com/Studio/My-Looks/main/sub/',
    ],
    ['https://gitee.com/my_team/assets', 'https://gitee.com/my_team/assets/raw/master/'],
    ['https://gitee.com/my_team/assets/tree/main/2026', 'https://gitee.com/my_team/assets/raw/main/2026/'],
    [
      'https://gitee.com/my_team/assets/blob/main/2026/workflows/index.json',
      'https://gitee.com/my_team/assets/raw/main/2026/',
    ],
    [
      'https://gitee.com/my_team/assets/raw/main/a/presets/index.json',
      'https://gitee.com/my_team/assets/raw/main/a/',
    ],
    [' HTTPS://CDN.EXAMPLE.ORG:443/a%20b/图库/ ', 'https://cdn.example.org/a%20b/%E5%9B%BE%E5%BA%93/'],
    ['https://static.example.org/presets/index.json', 'https://static.example.org/'],
    ['https://static.example.org/my/workflows/index.json', 'https://static.example.org/my/'],
  ]) {
    const state = await configure(save(input))
    assert.equal(state.active.preset, idOf(url))
    assert.equal(state.active.workflow, 'cloudflare')
    assert.deepEqual(await resolve('preset'), { name: '团队资源', id: idOf(url), url })
  }
})

test('编辑地址时同步两类引用，恢复默认仅切换指定类型，删除不碰本地内容', async (t) => {
  const { configure, resolve, dir } = await fixture(t)
  const stats = 'https://scores.example.org/app/'
  const first = await configure({ ...save('https://example.org/one'), stats })
  const id = first.active.preset
  await fs.writeFile(join(dir, 'keep.islook'), 'local')
  assert.deepEqual(await resolve('workflow', id), first.sources[2])
  assert.deepEqual(await resolve('workflow'), mirror)
  await assert.rejects(configure(save('https://example.org/one/')), /已存在/)
  assert.equal((await resolve('preset')).stats, stats)
  await configure({ action: 'activate', kind: 'workflow', id })
  const updated = await configure({ ...save('https://example.org/two', 'workflow', '更新的来源'), id })
  const next = updated.active.workflow
  assert.notEqual(next, id)
  assert.equal(updated.active.preset, next)
  assert.equal(updated.sources.length, 3)
  assert.equal((await resolve('preset')).stats, undefined)
  await assert.rejects(resolve('workflow', id), /不存在/)
  await assert.rejects(resolve('model', next), /官方/)
  const reset = await configure({ action: 'reset', kind: 'preset' })
  assert.equal(reset.active.preset, 'cloudflare')
  assert.equal(reset.active.workflow, next)
  assert.deepEqual(reset.sources, updated.sources)
  await configure({ action: 'activate', kind: 'preset', id: next })
  assert.deepEqual(await configure({ action: 'remove', id: next }), defaults)
  assert.equal(await fs.readFile(join(dir, 'keep.islook'), 'utf8'), 'local')
  await assert.rejects(resolve('preset', next), /不存在/)
})

test('来源和统计均拒绝本地地址、IP、凭据、动态参数、路径折叠及多层转义', async (t) => {
  const { configure, resolve, dir } = await fixture(t)
  for (const url of [
    'http://example.com',
    'file:///D:/private',
    'https://localhost',
    'https://a.localhost/',
    'https://intranet',
    'https://printer.local',
    'https://server.home.arpa',
    'https://127.0.0.1.nip.io',
    'https://127.1',
    'https://0177.0.0.1',
    'https://0x7f000001',
    'https://8.8.8.8/',
    'https://[::1]/',
    'https://[::ffff:127.0.0.1]/',
    'https://[2001:4860:4860::8888]/',
    'https://alice:pass@public.example/',
    'https://@example.org',
    'https://cdn.example.org:8080/',
    'https://example.org/a?q=x',
    'https://example.org/a?',
    'https://example.org/b#',
    'https://example.org//bad',
    'https://example.org/a/../b',
    'https://example.org/a/./b',
    'https://example.org/a/%2E%2e/b',
    'https://example.org/%252e%252e/path',
    'https://example.org/a%2fb',
    'https://example.org/a%5cb',
    'https://example.org/a\\b',
    'https://example.org/fo%3For',
    'https://example.org/%00',
    'https://example.org/%ZZ',
    'https://example.org/path\nsuffix',
    'https://exa\u202emple.org',
    'https://example.org/' + 'x'.repeat(2048),
  ]) {
    await assert.rejects(configure(save(url)), /HTTPS/, url)
    await assert.rejects(configure({ ...save('https://source.example.org'), stats: url }), /HTTPS/, url)
  }
  for (const request of [
    null,
    [],
    42,
    { action: 'constructor' },
    { action: 'reset', kind: '__proto__' },
    { action: 'reset', kind: 'workflow', url: 'https://example.org/' },
    { action: 'activate', kind: 'preset', id: 'https://example.org/' },
    { action: 'remove', id: '../path' },
    save('https://github.com/owner'),
    save('https://github.com/user/repo/issues/123'),
    save('https://gitee.com/user/repo/tree'),
    save('https://example.org/models/index.json'),
    save('https://example.org/', 'preset', '\u202e'),
    save('https://example.org/', 'preset', ' '),
    save('https://example.org/', 'preset', 'x'.repeat(65)),
    { ...save('https://example.org'), id: '0123456789abcdef' },
  ])
    await assert.rejects(configure(request))
  for (const bad of [null, '', '../x', 'https://example.org/', { id: 'official' }, '__proto__'])
    await assert.rejects(resolve('workflow', bad))
  await assert.rejects(resolve('constructor'))
  await assert.rejects(fs.access(dir), { code: 'ENOENT' })
})

test('损坏配置不改变官方来源，不采纳伪造标识或来源参数，读取时保留原文件', async (t) => {
  const { configure, resolve, file } = await fixture(t)
  const saved = await configure(save('https://cdn.example.org'))
  const valid = saved.sources[2]
  const bad = {
    sources: [
      { ...official, url: 'https://other.example.org/', stats: 'https://spoof.example.org/' },
      { ...mirror, name: '假镜像', url: 'https://bad.example.org/' },
      { ...valid, url: 'https://malicious.example.org/' },
      null,
      valid,
      { ...save('https://127.0.0.1/'), id: idOf('https://127.0.0.1/') },
    ],
    active: { preset: 'fake', workflow: valid.id, model: valid.id },
  }
  await fs.writeFile(file, JSON.stringify(bad))
  assert.deepEqual((await configure()).sources, [official, mirror, valid])
  assert.deepEqual(await resolve('model'), official)
  assert.deepEqual(await resolve('preset'), mirror)
  assert.deepEqual(await resolve('workflow'), valid)
  const changed = { ...official, stats: 'https://scores.example.org/' }
  await fs.writeFile(
    file,
    JSON.stringify({
      sources: [official, changed, valid, { ...valid, stats: changed.stats }],
      active: { workflow: valid.id },
    }),
  )
  assert.deepEqual(await configure(), defaults)
  await fs.writeFile(
    file,
    JSON.stringify({ officialStats: { official: 'http://localhost', cloudflare: 'https://127.1' } }),
  )
  assert.ok((await configure()).sources.every((entry: { stats?: string }) => entry.stats === undefined))
  for (const bytes of [Buffer.from('{"sources":'), Buffer.alloc(1024 ** 2 + 1), Buffer.from([0xff])]) {
    await fs.writeFile(file, bytes)
    assert.deepEqual(await configure(), defaults)
    assert.deepEqual(await fs.readFile(file), bytes)
  }
  assert.deepEqual(await configure({ action: 'reset', kind: 'preset' }), defaults)
})

test('并发查源共用一次读取，其他窗口切换来源时不能沿用旧设置', async (t) => {
  const { configure, resolve, dir, file } = await fixture(t)
  await configure({ action: 'activate', kind: 'preset', id: 'official' })
  const open = t.mock.method(fs, 'open')
  const [a, b] = await Promise.all([resolve('preset'), resolve('preset')])
  assert.deepEqual(a, official)
  assert.deepEqual(b, official)
  assert.notEqual(a, b)
  assert.equal(open.mock.calls.filter(({ arguments: args }) => args[0] === file).length, 1)
  const second = createSources(dir)
  const before = resolve('preset')
  const change = second.configure({ action: 'activate', kind: 'preset', id: 'cloudflare' })
  const after = resolve('preset')
  assert.deepEqual(await before, official)
  await change
  assert.deepEqual(await after, mirror)
})

test('同一资料目录的并发读写依序完成，写入失败不覆盖旧值或遗留临时文件', async (t) => {
  const { configure, dir, file } = await fixture(t)
  const second = createSources(dir)
  const calls = Array.from({ length: 8 }, (_, i) =>
    (i % 2 ? second.configure : configure)(
      save('https://example.org/s' + i, i % 2 ? 'workflow' : 'preset', '目录' + i),
    ),
  )
  const last = second.configure()
  await Promise.all(calls)
  const state = await last
  assert.equal(state.sources.length, 10)
  assert.equal(state.active.preset, idOf('https://example.org/s6/'))
  assert.equal(state.active.workflow, idOf('https://example.org/s7/'))
  await assert.rejects(configure({ ...save('https://example.org/s4'), id: state.active.preset }), /已存在/)
  const original = await fs.readFile(file)
  const rename = fs.rename
  const fail = t.mock.method(fs, 'rename', async (from: string, to: string) => {
    if (to === file) throw Error('模拟磁盘写入失败')
    return rename(from, to)
  })
  await assert.rejects(configure({ action: 'remove', id: state.active.workflow }), /失败/)
  fail.mock.restore()
  assert.deepEqual(await fs.readFile(file), original)
  assert.deepEqual(await fs.readdir(dir), ['hub-sources.json'])
  assert.deepEqual(await second.configure(), state)
  assert.equal((await configure({ action: 'reset', kind: 'workflow' })).active.workflow, 'cloudflare')
})

test('配置拒绝硬链接与同名目录，不改写外部文件', async (t) => {
  const { configure, root, dir, file } = await fixture(t)
  await fs.mkdir(dir, { recursive: true })
  const other = join(root, 'external.json')
  await fs.writeFile(other, 'original')
  await fs.link(other, file)
  await assert.rejects(configure(save('https://example.org/')), /存储位置/)
  assert.equal(await fs.readFile(other, 'utf8'), 'original')
  await fs.unlink(file)
  await fs.mkdir(file)
  await assert.rejects(configure({ action: 'reset', kind: 'workflow' }), /存储位置/)
  assert.deepEqual(await fs.readdir(file), [])
})

test('上级目录被重定向时不在外部创建配置文件或子目录', async (t) => {
  const { configure, root, dir } = await fixture(t)
  const other = join(root, 'foreign')
  await fs.mkdir(other)
  await fs.symlink(other, dirname(dir), 'junction')
  await assert.rejects(configure(save('https://example.org/')), /存储位置/)
  assert.deepEqual(await fs.readdir(other), [])
})
