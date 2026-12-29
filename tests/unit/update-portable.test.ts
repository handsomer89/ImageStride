import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { zipSync } from 'fflate'
import { digest } from '../../desktop/update-manifest.cjs'
import { organizePortable, preparePortable, handOff } from '../../desktop/update-portable.cjs'
import {
  disk,
  describe,
  inventory,
  swap,
  verify,
  waitForExit,
} from '../../desktop/update-portable-helper.cjs'

const { copyFile, link, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } = disk.promises
const current = '1.1.0'
const version = '1.2.0'

test('显式指定资料目录时免安装版不搬动程序，也不丢失隔离参数重启', async () => {
  const app = { commandLine: { hasSwitch: (key: string) => key === 'user-data-dir' } }
  assert.equal(await organizePortable(app, []), false)
})

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(await disk.promises.realpath(tmpdir()), 'ImageStride-portable-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const root = join(dir, '独立目录 with spaces')
  const source = join(dir, 'stage')
  const archive = join(dir, 'update.zip')
  const bundle: Record<string, Buffer> = {}
  for (const [path, stamp] of [
    [root, current],
    [source, version],
  ]) {
    const files: Record<string, Buffer> = {
      'ImageStride.exe': Buffer.from('synthetic ' + stamp),
      'resources/app.asar': Buffer.from('test'.repeat(20000) + stamp),
      'resources/ImageStride-edition': Buffer.from('portable', 'utf16le'),
      'resources/帮助/说明.txt': Buffer.from('示例'),
    }
    await mkdir(join(path, 'resources/帮助'), { recursive: true })
    for (const [name, bytes] of Object.entries(files)) await writeFile(join(path, name), bytes)
    const listing = Buffer.from(await describe(path, stamp))
    await writeFile(join(path, inventory), listing)
    if (path === source) Object.assign(bundle, files, { [inventory]: listing })
  }
  async function pack(files: Record<string, Buffer>) {
    await writeFile(archive, zipSync(files))
    return digest(archive)
  }
  const options = {
    root,
    archive,
    file: await pack(bundle),
    current,
    version,
    protectedPaths: [] as string[],
  }
  return { dir, root, archive, bundle, pack, options }
}

test('免安装事务在同一盘暂存并复验，切换后原路径是新版，备份、照片、资料库、运行库与模型均保留', async (t) => {
  const { dir, root, archive, options } = await fixture(t)
  const personal = ['original.dng', 'library.sqlite3', 'weights.onnx', 'runtime.dat']
  for (const name of personal) await writeFile(join(dir, name), 'private ' + name)
  const plan = await preparePortable(options)
  assert.equal(await verify(root, current), plan.oldHash)
  const launches: string[] = []
  await swap(plan, async (path: string) => {
    assert.equal(path, root)
    assert.equal(await verify(path, version), plan.nextHash)
    launches.push(path)
  })
  assert.deepEqual(launches, [root])
  assert.equal(await verify(join(plan.work, 'previous'), current), plan.oldHash)
  for (const name of personal) assert.equal(await readFile(join(dir, name), 'utf8'), 'private ' + name)
  assert.deepEqual(await digest(archive), options.file)
})

test('启动失败回滚到原目录，两份程序均保留，辅助程序拒绝复用已占用的备份目录', async (t) => {
  const { root, options } = await fixture(t)
  const plan = await preparePortable(options)
  await assert.rejects(
    swap(plan, async () => {
      throw Error('launch')
    }),
    /launch/,
  )
  assert.equal(await verify(root, current), plan.oldHash)
  assert.equal(await verify(join(plan.work, 'next'), version), plan.nextHash)
  await writeFile(join(plan.work, 'previous'), 'do not overwrite')
  await assert.rejects(swap(plan, async () => {}))
  assert.equal(await readFile(join(plan.work, 'previous'), 'utf8'), 'do not overwrite')
  assert.equal(await verify(root, current), plan.oldHash)
})

test('旧版混有个人文件、手改清单或链接时拒绝搬动，原件仍可读', async (t) => {
  const { dir, root, options } = await fixture(t)
  const photo = join(root, 'private.jpg')
  await writeFile(photo, 'untouched')
  await assert.rejects(preparePortable(options))
  await writeFile(join(root, inventory), await describe(root, current))
  await assert.rejects(preparePortable(options))
  assert.equal(await readFile(photo, 'utf8'), 'untouched')
  const linked = await fixture(t)
  await link(photo, join(linked.root, 'link.jpg'))
  await assert.rejects(preparePortable(linked.options))
  const junction = await fixture(t)
  await symlink(dir, join(junction.root, 'personal'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(preparePortable(junction.options))
  assert.equal(await readFile(photo, 'utf8'), 'untouched')
})

test('退出等待期间新增文件或更改已解压程序都会阻止切换', async (t) => {
  const { root, options } = await fixture(t)
  const plan = await preparePortable(options)
  const privatePath = join(root, 'extra.raw')
  await writeFile(privatePath, 'photo')
  await assert.rejects(swap(plan, async () => {}))
  assert.equal(await readFile(privatePath, 'utf8'), 'photo')
  const next = await fixture(t)
  const swapped = await preparePortable(next.options)
  const staged = join(swapped.work, 'next')
  await writeFile(join(staged, 'ImageStride.exe'), 'tampered')
  // Even re-authoring the staged inventory cannot replace the signed data.
  await writeFile(join(staged, inventory), await describe(staged, version))
  await assert.rejects(swap(swapped, async () => {}))
  assert.equal(await verify(next.root, current), swapped.oldHash)
})

test('拒绝穿越、绝对路径、重复名、备用数据流、设备名和缺失清单，解压不会写出暂存目录', async (t) => {
  const { root, options, bundle, pack, dir } = await fixture(t)
  const old = await verify(root, current)
  const initial = await readdir(dir)
  for (const name of [
    '../../escape',
    '/rooted',
    'C:/test',
    '..\\escape',
    'IMAgeStride.exe',
    'part:stream',
    'aux.txt',
    'con .log',
    'CONOUT$',
    'bad./test',
  ]) {
    const file = await pack({ ...bundle, [name]: Buffer.from('bad') })
    await assert.rejects(preparePortable({ ...options, file }), name)
  }
  const incomplete = { ...bundle }
  delete incomplete[inventory]
  await assert.rejects(preparePortable({ ...options, file: await pack(incomplete) }))
  assert.deepEqual(await readdir(dir), initial)
  assert.equal(await verify(root, current), old)
})

test('拒绝受保护位置、版本不一致、非免安装标识和 ZIP 被替换', async (t) => {
  const { root, options, bundle, pack } = await fixture(t)
  await assert.rejects(preparePortable({ ...options, protectedPaths: [join(root, 'userData')] }))
  await assert.rejects(preparePortable({ ...options, version: current }))
  await assert.rejects(preparePortable({ ...options, version: '1.3.0' }))
  await assert.rejects(
    preparePortable({ ...options, file: { ...options.file, sha256: '0'.repeat(64) } }),
    /integrity/,
  )
  const wrong = await pack({ ...bundle, 'resources/ImageStride-edition': Buffer.from('setup', 'utf16le') })
  await assert.rejects(preparePortable({ ...options, file: wrong }))
  await writeFile(join(root, 'resources/ImageStride-edition'), 'setup', 'utf16le')
  await assert.rejects(preparePortable(options))
})

test('辅助程序只等待既有进程自然退出，不发送终止信号', async () => {
  const child = spawn(process.execPath, ['-e', 'setTimeout(()=>process.exit(31), 150)'], { stdio: 'ignore' })
  assert.ok(child.pid)
  await Promise.all([waitForExit(child.pid), once(child, 'exit')])
  assert.equal(child.exitCode, 31)
  assert.equal(child.signalCode, null)
  await assert.rejects(waitForExit(process.pid))
})

test('独立助手握手后等待旧进程退出，遇到变化保留原目录及故障记录', async (t) => {
  const { dir, root, options } = await fixture(t)
  const plan = await preparePortable(options)
  const helper = join(dir, 'helper')
  await mkdir(helper)
  await copyFile(
    new URL('../../desktop/update-portable-helper.cjs', import.meta.url),
    join(helper, 'update.cjs'),
  )
  const editor = spawn(process.execPath, ['-e', 'process.stdin.resume()'], {
    stdio: ['pipe', 'ignore', 'ignore'],
  })
  t.after(() => editor.stdin.end())
  const pid = await handOff({ ...plan, pid: editor.pid }, helper, process.execPath)
  assert.equal(await verify(root, current), plan.oldHash)
  const photo = join(root, 'new.cr3')
  await writeFile(photo, 'keep')
  editor.stdin.end()
  await waitForExit(pid)
  assert.match(await readFile(join(plan.work, 'UPDATE-FAILED.txt'), 'utf8'), /Update incomplete/)
  assert.equal(await readFile(photo, 'utf8'), 'keep')
  assert.equal(await readFile(join(root, 'ImageStride.exe'), 'utf8'), 'synthetic ' + current)
})

test('旧版可读的平铺包首次启动转入 app，失败回滚，随后只替换程序', async t => {
  const { nest } = await import('../../desktop/update-portable-helper.cjs')
  const { dir, root, options } = await fixture(t)
  const work = await mkdtemp(join(dir, 'ImageStride-layout-'))
  const plan = { root, current, oldHash: await verify(root, current), work, files: ['original.jpg'] }
  await assert.rejects(nest(plan, async () => {
    await mkdir(join(root, 'cache'))
    await writeFile(join(root, 'cache', 'keep'), 'saved')
    throw Error('loader')
  }), /loader/)
  assert.equal(await verify(root, current), plan.oldHash)
  assert.equal(await readFile(join(work, 'failed-start', 'cache', 'keep'), 'utf8'), 'saved')
  plan.work = await mkdtemp(join(dir, 'ImageStride-layout-'))
  const app = join(root, 'app')
  await nest(plan, async (folder: string, files: string[]) => {
    assert.equal(folder, app)
    assert.deepEqual(files, plan.files)
  })
  for (const name of ['models', 'diffusion', 'engines', 'cache']) {
    await mkdir(join(root, name))
    await writeFile(join(root, name, 'keep'), name)
  }
  await swap(await preparePortable({ ...options, root: app }), async (folder: string) => {
    assert.equal(folder, app)
    await verify(folder, version)
  })
  for (const name of ['models', 'diffusion', 'engines', 'cache'])
    assert.equal(await readFile(join(root, name, 'keep'), 'utf8'), name)
})
