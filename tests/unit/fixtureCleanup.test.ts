import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  rmdir,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { fixtureCleanup } from '../desktop/fixture-cleanup.mjs'

const local = fileURLToPath(new URL('../../.local', import.meta.url))
const content = 'synthetic'
const sha256 = createHash('sha256').update(content).digest('hex')
const models = ['copy', 'changed', 'unverified', 'unique', 'offline'].map((name) => ({
  file: name + '.onnx',
  bytes: content.length,
  sha256,
}))
const exited = { exitCode: 0, signalCode: null }

async function setup(t: TestContext) {
  await mkdir(local, { recursive: true })
  assert.equal(relative(local, await realpath(local)), '')
  const work = await mkdtemp(join(local, 'fixture-cleanup-'))
  t.after(async () => {
    assert.equal(dirname(work), local)
    assert.equal(relative(work, await realpath(work)), '')
    assert.ok((await lstat(work)).isDirectory())
    await rm(work, { recursive: true })
  })
  const source = join(work, 'source')
  await mkdir(source)
  let finish!: () => Promise<void>
  const tracker = fixtureCleanup(models, {
    once(event: string, fn: () => Promise<void>) {
      assert.equal(event, 'beforeExit')
      finish = fn
    },
  })
  return { work, source, profile: join(work, 'profile'), ...tracker, finish }
}

test('Node 正常结束时自动回收测试缓存，保留脚本最后写出的报告', async (t) => {
  const { profile, work, source } = await setup(t)
  const script = `
    import { mkdir, writeFile, copyFile } from 'node:fs/promises'
    import { join } from 'node:path'
    import { prime, watchFixture } from './tests/desktop/model-cache.mjs'
    const [profile, work] = process.argv.slice(1)
    await prime(profile, [])
    watchFixture(profile, { exitCode: 0, signalCode: null })
    await mkdir(join(profile, 'GrShaderCache'))
    const index = join(profile, 'GrShaderCache', 'index')
    await writeFile(index, 'result')
    await copyFile(index, join(work, 'report.txt'))
  `
  await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script, profile, work], {
    cwd: dirname(local),
    env: { ...process.env, IMAGESTRIDE_TEST_MODELS: source },
    windowsHide: true,
  })
  assert.equal(existsSync(join(profile, 'GrShaderCache', 'index')), false)
  assert.equal(await readFile(join(work, 'report.txt'), 'utf8'), 'result')
})

test('同一资料库重启后再回收缓存，只删有可信来源的模型副本，保留数据库、导出、报告', async (t) => {
  const { work, source, profile, prepare, watchFixture, finish } = await setup(t)
  const modelsDir = prepare(profile, source)
  watchFixture(profile, exited)
  const gpu = join(profile, 'GPUCache')
  const offline = join(profile, 'offline-models')
  await mkdir(gpu)
  await mkdir(offline)
  for (const model of models) {
    await writeFile(join(model.file === 'offline.onnx' ? offline : modelsDir, model.file), content)
    if (model.file !== 'unique.onnx') await writeFile(join(source, model.file), content)
  }
  await writeFile(join(modelsDir, 'changed.onnx'), 'different')
  await writeFile(join(source, 'unverified.onnx'), 'different')
  const report = join(work, 'report.json')
  const library = join(profile, 'library.sqlite3')
  const image = join(gpu, 'export.png')
  const custom = join(modelsDir, 'custom.onnx')
  const cache = join(gpu, 'data_2')
  for (const file of [library, image, custom, cache]) await writeFile(file, content)
  assert.equal(prepare(profile, source), modelsDir)
  watchFixture(profile, exited)
  assert.ok(existsSync(join(modelsDir, 'copy.onnx')))
  assert.ok(existsSync(cache))
  await writeFile(report, content)
  await finish()
  for (const path of [cache, join(offline, 'offline.onnx'), join(modelsDir, 'copy.onnx')])
    assert.equal(existsSync(path), false)
  for (const file of [image, library, report, custom, join(source, 'copy.onnx')])
    assert.equal(await readFile(file, 'utf8'), content)
  for (const name of ['changed', 'unique', 'unverified'])
    assert.ok(existsSync(join(modelsDir, name + '.onnx')))
})

for (const mode of ['旧目录', '未启动', '重启未退出', '标记异常']) {
  test('保留测试资料库的缓存 · ' + mode, async (t) => {
    const { source, profile, prepare, watchFixture, finish } = await setup(t)
    if (mode === '旧目录') await mkdir(profile)
    prepare(profile, source)
    const cache = join(profile, 'GPUCache', 'index')
    await mkdir(dirname(cache))
    await writeFile(cache, content)
    if (mode !== '未启动') watchFixture(profile, exited)
    if (mode === '重启未退出') watchFixture(profile, { exitCode: null, signalCode: null })
    if (mode === '标记异常') await writeFile(join(profile, '.imagestride-test'), '0'.repeat(36))
    await finish()
    assert.equal(await readFile(cache, 'utf8'), content)
  })
}

test('拒绝越界目录和目录联接，不穿透链接清理模型或缓存', async (t) => {
  const { work, source, profile, prepare, watchFixture, finish } = await setup(t)
  assert.throws(() => prepare(join(local, '..', 'unowned', 'profile'), source), /\.local/)
  const dir = prepare(profile, source)
  watchFixture(profile, exited)
  await rmdir(dir)
  const external = join(work, 'unrelated')
  await mkdir(external)
  await writeFile(join(external, 'data_0'), content)
  await writeFile(join(external, 'copy.onnx'), content)
  await writeFile(join(source, 'copy.onnx'), content)
  const links = [dir, join(profile, 'GPUCache')]
  for (const link of links) await symlink(external, link, process.platform === 'win32' ? 'junction' : 'dir')
  assert.throws(() => prepare(profile, source), /测试模型目录/)
  await finish()
  for (const link of links) await unlink(link)
  for (const file of ['data_0', 'copy.onnx'])
    assert.equal(await readFile(join(external, file), 'utf8'), content)
})
