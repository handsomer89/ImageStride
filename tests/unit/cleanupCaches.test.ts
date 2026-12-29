import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { link, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { cleanup } from '../../desktop/uninstall.cjs'
import { packs } from '../../desktop/generation/engine-catalog.cjs'

const require = createRequire(import.meta.url)
const prefixes = require('../../desktop/uninstall/download-prefixes.json')
const { targets: { win32 }, version } = require('../../desktop/ai/cuda/assets.json')
const cuda = 'vision-ort-' + version + '-win32-x64'
const partial = 'engines/downloads/.' + packs[0].file + '.part'
const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const log = '{"at":1,"event":"app.ready","level":"info","repeat":1}\n'

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'stride-cache-'))
  t.after(async () => {
    assert.equal(await realpath(root), root)
    await rm(root, { recursive: true, force: true })
  })
  const profile = join(root, 'profile')
  await mkdir(profile)
  const put = async (name: string, data: string | Buffer) => {
    const file = join(profile, name)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, data)
    return file
  }
  const run = (models = false) => cleanup({
    profile, install: join(root, 'program'), choices: { caches: !models, models }, confirm: assert.fail,
  })
  const prefix = (row: { sha256: string }) => {
    const data = Buffer.alloc(4096, row.sha256)
    const saved = prefixes[row.sha256]
    assert.match(saved, /^[0-9a-f]{64}$/)
    prefixes[row.sha256] = sha(data)
    t.after(() => { prefixes[row.sha256] = saved })
    return data
  }
  return { root, profile, put, run, prefix }
}

test('清理会话、损坏日志和缓存，保留输入图片、生成资产和个人文件', async t => {
  const { profile, put, run } = await fixture(t)
  const work = join(profile, 'generation-temp')
  await mkdir(work)
  const session = await mkdtemp(join(work, 'session-'))
  await mkdir(join(session, 'input'))
  const key = 'cqglfspi3j5lt4rgs32vaae65ilzxarffsbldeqrewplfvghbvzm'
  const code = 'from torch._inductor import codecache\n'
  const cache = 'generation-temp/session-xY1234/torchinductor_test/'
  const remove = [
    await put(cache + 'qg/' + key + '.py', code),
    await put(cache + 'locks/' + key + '.lock', ''),
    await put('diagnostics/events-0.jsonl', 'truncated log'),
    await put(cache + 'tmp/other/kernel.so', 'broken'),
    await put('diagnostics/events-1.jsonl', log),
    await put('diagnostics/events-2.jsonl', ''),
    await put('hub/' + sha('asset') + '.islook.' + randomUUID() + '.tmp', 'asset'),
    await put('vision-backends-v1.json.' + randomUUID() + '.tmp',
      JSON.stringify([{ key: sha('key'), failed: false, cold: [], warm: [] }])),
  ]
  const keep = [
    'generated/ImageStride-2000-01-01-12345678-abc.png',
    'generation-temp/session-xY1234/input/original.png',
    'generation-temp/session-xY1234/export.jpg',
    'diagnostics/private.txt',
  ]
  const retained = await Promise.all(keep.map(name => put(name, code)))
  assert.equal(await run(true), true)
  for (const file of remove) assert.ok(existsSync(file), file)
  assert.equal(await run(), true)
  for (const file of [session, ...remove]) assert.equal(existsSync(file), false, file)
  for (const file of retained) assert.equal(await readFile(file, 'utf8'), code)
})

test('运行库开关清除已识别的 CUDA 暂存件和引擎断点，默认缓存选项保留续传进度', async t => {
  const { profile, put, run, prefix } = await fixture(t)
  const engine = prefix(packs[0])
  const staging = cuda + '.tmp-4Fa7nx'
  const remove = [
    await put(staging + '/runtime.nupkg', prefix(win32)),
    await put(partial, Buffer.concat([engine, Buffer.from('more')])),
    await put(partial + '.' + randomUUID(), engine),
  ]
  for (const name of Object.keys(win32.files))
    remove.push(await put(staging + '/' + name, prefix(win32.files[name])))
  for (const pack of packs.slice(1))
    remove.push(await put('engines/downloads/.' + pack.file + '.part', prefix(pack)))
  const keep = [
    await put(cuda + '.tmp-user/runtime.nupkg', engine),
    await put(partial + '.private', engine),
    await put('engines/downloads/other.7z.part', engine),
    await put('engines/downloads/original.jpg', engine),
  ]
  assert.equal(await run(), true)
  for (const file of remove) assert.ok(existsSync(file), file)
  assert.equal(await run(true), true)
  for (const file of [...remove, join(profile, staging)]) assert.equal(existsSync(file), false, file)
  for (const file of keep) assert.deepEqual(await readFile(file), engine)
})

test('断点指纹不符、有效安装目录里的截断 DLL 和不完整整包全部保留', async t => {
  const { put, run, prefix } = await fixture(t)
  const wrong = Buffer.from(prefix(packs[0]))
  wrong[4095] ^= 1
  const keep = [
    await put(partial, wrong),
    await put(partial + '.' + randomUUID(), wrong.subarray(0, 4095)),
    await put('engines/downloads/' + packs[0].file, wrong),
    await put(cuda + '/onnxruntime.dll', prefix(win32.files['onnxruntime.dll'])),
    await put(cuda + '.tmp-1fwB7z/runtime.nupkg', wrong),
  ]
  const values = await Promise.all(keep.map(file => readFile(file)))
  assert.equal(await run(true), false)
  for (const [i, file] of keep.entries()) assert.deepEqual(await readFile(file), values[i])
})

test('缓存和安装下载避开目录联接与多重硬链接，仍处理其他安全文件', async t => {
  const { root, profile, put, run, prefix } = await fixture(t)
  const other = join(root, 'outside')
  await mkdir(other)
  const archive = prefix(win32)
  await writeFile(join(other, 'runtime.nupkg'), archive)
  await symlink(other, join(profile, cuda + '.tmp-xyz123'), 'junction')
  const hard = await put(partial, prefix(packs[0]))
  await link(hard, join(other, 'external.7z'))
  const linked = await put('diagnostics/events-0.jsonl', log)
  await link(linked, join(other, 'external.jsonl'))
  const regular = await put('diagnostics/events-1.jsonl', log)
  assert.equal(await run(), false)
  assert.equal(existsSync(regular), false)
  assert.equal(await run(true), false)
  assert.ok(existsSync(linked) && existsSync(hard))
  assert.deepEqual(await readFile(join(other, 'runtime.nupkg')), archive)
})

test('分层卸载只清理专用缓存，保留资料和外部链接，勾选模型才清除引擎断点', async t => {
  const { root, profile, put, prefix } = await fixture(t)
  const base = join(root, 'ImageStride')
  const install = join(base, 'app')
  const hub = join(base, 'cache', 'hub')
  await mkdir(install, { recursive: true })
  const keep = await Promise.all(['generated/image.png', 'hub/hub-sources.json', 'Local Storage/data']
    .map(name => put(name, 'keep')))
  for (const name of ['last-raw-v1.cache', 'diagnostics/events-0.jsonl', 'hub/broken.isidx']) {
    const file = join(base, 'cache', name)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, 'truncated')
  }
  await symlink(join(profile, 'Local Storage'), join(hub, 'link'), 'junction')
  const checkpoint = join(base, partial)
  await mkdir(dirname(checkpoint), { recursive: true })
  await writeFile(checkpoint, prefix(packs[0]))
  const run = (models: boolean) => cleanup({ profile, root: base, install, choices: { caches: !models, models }, confirm: assert.fail })
  assert.equal(await run(false), true)
  for (const file of [join(base, 'cache', 'last-raw-v1.cache'), join(base, 'cache', 'diagnostics'), join(hub, 'broken.isidx')])
    assert.ok(!existsSync(file))
  assert.ok(existsSync(checkpoint))
  assert.equal(await run(true), true)
  assert.ok(!existsSync(checkpoint))
  for (const file of keep) assert.equal(await readFile(file, 'utf8'), 'keep')
})
