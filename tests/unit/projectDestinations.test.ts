import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, sep } from 'node:path'
import test, { type TestContext } from 'node:test'
import { createDestinations } from '../../desktop/projects/destinations.cjs'

async function fixture(t: TestContext) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'stride-destinations-')))
  t.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'ImageStride')
  const options = { root, install: join(root, 'app'), profile: join(base, 'profile'), documents: join(base, '文档'), windows: true }
  const [first, second, other, fallback] = ['旅拍/相机 A', '旅拍/相机 B', '外拍', '自选目录'].map(s => join(base, s))
  for (const dir of [first, second, other, fallback, options.install, options.profile]) await mkdir(dir, { recursive: true })
  const a = join(first, '海边.001.jpg'), b = join(first, '海边.002.jpg'), c = join(second, '湖边.jpg')
  for (const image of [a, b, c]) await writeFile(image, 'original')
  return { ...createDestinations(options), options, first, second, other, fallback, a, b, c }
}

test('新建项目按照片、单文件夹、同级多文件夹、分散来源与手动创建分别建议位置', async t => {
  const { suggest, a, b, c, first, second, other, fallback } = await fixture(t)
  const choose = (sources: string[], valid?: string) => suggest(sources, valid, fallback, [], '新项目')
  assert.deepEqual(choose([a], a), { directory: first, name: '海边.001' })
  assert.deepEqual(choose([join(first, 'deleted.jpg'), b], b), { directory: first, name: '海边.002' })
  assert.deepEqual(choose([a, b], b), { directory: first, name: '海边.002' })
  assert.deepEqual(choose([first], a), { directory: first, name: '相机 A' })
  assert.deepEqual(choose([second, first], c), { directory: dirname(first), name: '相机 B' })
  assert.deepEqual(choose([first, other], a), { directory: fallback, name: '相机 A' })
  assert.deepEqual(choose([a, c], a), { directory: fallback, name: '海边.001' })
  assert.deepEqual(choose([]), { directory: fallback, name: '新项目' })
  assert.deepEqual((await readdir(first)).sort(), [basename(a), basename(b)])
  assert.equal(await readFile(a, 'utf8'), 'original')
})

test('项目文件与程序、资料、缓存及引擎隔离，默认目录可在 Windows 安装根与文档间回退', async t => {
  const { options, defaultDirectory, validate, suggest, a, fallback } = await fixture(t)
  const { root, install, profile, documents } = options
  const projects = join(root, 'projects')
  const docs = join(documents, 'ImageStride', 'Projects')
  assert.equal(defaultDirectory(), projects)
  assert.equal(createDestinations({ ...options, windows: false, root: profile }).defaultDirectory(), docs)
  for (const folder of [install, profile, join(root, 'cache'), join(root, 'engines')])
    assert.throws(() => validate(join(folder, 'nested'), true))
  assert.equal(suggest([install], a, fallback, []).directory, fallback)
  assert.throws(() => validate('..', true))
  assert.throws(() => validate(root + sep + '..' + sep + 'ImageStride', true))
  assert.throws(() => validate('//other-host/share', true))
  assert.throws(() => validate(join(root, 'disk-was-ejected')))
  await rm(projects, { recursive: true })
  await writeFile(projects, 'user file')
  assert.equal(defaultDirectory(), docs)
  assert.equal(createDestinations(options).migrationDirectory(), projects)
  assert.equal(await readFile(projects, 'utf8'), 'user file')
  await rm(docs, { recursive: true })
  await writeFile(docs, 'other user file')
  assert.deepEqual(suggest([], undefined, join(root, 'offline'), [], '新项目'), { directory: docs, name: '新项目' })
  assert.throws(() => validate(docs, true))
  assert.equal(await readFile(docs, 'utf8'), 'other user file')
})

test('目录链接和只读照片目录回退，无效路径不能重定向创建位置', async t => {
  const { options, validate, suggest, first, second, a, fallback } = await fixture(t)
  const link = join(second, 'redirect')
  await symlink(options.install, link, process.platform === 'win32' ? 'junction' : 'dir')
  assert.throws(() => validate(join(link, 'folder'), true))
  assert.deepEqual(await readdir(options.install), [])
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    await chmod(options.root, 0o555)
    try {
      assert.equal(createDestinations(options).migrationDirectory(), join(options.documents, 'ImageStride', 'Projects'))
    } finally { await chmod(options.root, 0o755) }
    await chmod(first, 0o555)
    try {
      assert.equal(suggest([a], a, fallback, []).directory, fallback)
      assert.equal(suggest([first], a, fallback, []).directory, fallback)
    } finally {
      await chmod(first, 0o755)
    }
  }
})

test('磁盘重名、已登记标题、旧日志和跨系统保留名不会覆盖原文件', async t => {
  const { available, filename, first } = await fixture(t)
  const file = filename(first, '相册')
  await writeFile(file, 'unchanged')
  await writeFile(filename(first, '相册 (2)') + '-journal', 'recover')
  assert.equal(available(first, '相册', ['相册 (3)']), '相册 (4)')
  assert.equal(available(first, 'album.isproject.'), 'album')
  assert.equal(available(first, 'photos', ['Photos']), 'photos (2)')
  assert.equal(available(first, 'Café', ['Cafe\u0301']), 'Café (2)')
  assert.equal(await readFile(file, 'utf8'), 'unchanged')
  for (const name of ['...', ' . ', 'NUL', 'con.raw', 'LPT³', '../a?b\\c:d.', '𠮷'.repeat(120)]) {
    const safe = available(first, name)
    const output = filename(first, safe)
    assert.equal(dirname(output), first)
    assert.ok(safe && safe.length <= 80 && safe.isWellFormed())
    assert.doesNotMatch(safe, /[\x00-\x1f<>:"/\\|?*]|[. ]$|^(nul|con|lpt³)(\.|$)/i)
    assert.ok(Buffer.byteLength(basename(output) + '-journal') <= 255)
    assert.equal(basename(output), safe + '.isproject')
    assert.match(available(first, name, [safe]), / \(2\)$/)
  }
})
