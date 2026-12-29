import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import test, { type TestContext } from 'node:test'
import { packs } from '../../desktop/generation/engine-catalog.cjs'
import { createEngines } from '../../desktop/generation/engines.cjs'
import {
  compatibility,
  recommended,
  unavailable,
  signature,
  blockReason,
  shared,
} from '../../desktop/generation/compatibility.cjs'
import { installation } from '../../desktop/generation/runtime.cjs'
import { writeRuntime } from './generationEngineFixture.ts'

const source = (id: string) => Buffer.from('private engine fixture ' + id)
const rows = packs.map((item: { id: string }) => ({
  ...item,
  bytes: source(item.id).length,
  unpacked: 8192,
  sha256: createHash('sha256').update(source(item.id)).digest('hex'),
}))
const rejectNetwork = () => assert.fail('不应联网')
const approved = { edition: 'nvidia', bytes: rows[0].bytes }
type Transfer = (url: string, request: { headers: { range?: string }; proxy: boolean }) => unknown
type Extract = (
  archive: string,
  folder: string,
  signal: AbortSignal,
  progress: (n: number) => void,
) => Promise<void>
const extract: Extract = async (archive, folder, signal, progress) => {
  const pack = rows.find((row: { file: string }) => row.file === basename(archive))
  assert.deepEqual(await fs.readFile(archive), source(pack.id))
  signal.throwIfAborted()
  progress(25)
  await writeRuntime(folder, pack.id)
  progress(100)
}

async function setup(t: TestContext) {
  const parent = await fs.realpath(tmpdir())
  const base = await fs.realpath(await fs.mkdtemp(join(parent, 'stride-engine-')))
  const home = join(base, 'engines')
  const downloads = join(home, 'downloads')
  const engines: ReturnType<typeof createEngines>[] = []
  const stages: string[] = []
  async function open(transport: Transfer = rejectNetwork, unpack = extract, resources?: string) {
    const manager = createEngines({
      base,
      resources,
      rows,
      transport,
      extract: unpack,
      notify: () => {
        const { job } = manager.snapshot('nvidia')
        if (job) stages.push(job.stage)
      },
    })
    engines.push(manager)
    await manager.scan()
    return manager
  }
  t.after(async () => {
    for (const manager of engines) await manager.close()
    assert.equal(dirname(base), parent)
    assert.match(basename(base), /^stride-engine-[a-z0-9]+$/i)
    assert.equal(await fs.realpath(base), base)
    await fs.rm(base, { recursive: true, force: true })
  })
  return { base, home, downloads, open, stages }
}

test('三种官方引擎固定版本、字节数、下载域和上游摘要，混合显卡优先 NVIDIA', () => {
  assert.deepEqual(
    packs.map(({ id, bytes, sha256 }: { id: string; bytes: number; sha256: string }) => [id, bytes, sha256]),
    [
      ['nvidia', 1970315900, 'ee186ed7678eba4ce4afde6c1d4c0ff8eff708043fa7bf926c2bdb28e7b59f1d'],
      ['amd', 1587621825, 'e225d57f159956f0625d7118ce92f6a370e01d71751b7440c55cb3ed8baf7563'],
      ['intel', 1403003776, '85404bb9242ed73f56c0eef7eb67f766433632744ecd93bfbb4789f6a146bbc7'],
    ],
  )
  for (const item of packs) {
    assert.equal(item.sources.length, 1)
    assert.equal(
      item.sources[0].url,
      'https://github.com/Comfy-Org/ComfyUI/releases/download/v0.50.0/' + item.file,
    )
    assert.deepEqual(item.sources[0].redirectHosts, ['release-assets.githubusercontent.com'])
    assert.ok(item.unpacked > item.bytes)
  }
  const basic = { vendor: 'intel', gpu: 'Intel(R) Graphics' }
  const nvidia = { vendor: 'nvidia', gpu: 'NVIDIA RTX 5070 Ti' }
  assert.equal(recommended({ adapters: [basic, nvidia] }), 'nvidia')
  assert.equal(recommended({ adapters: [basic] }), 'cpu')
  assert.ok(unavailable({ adapters: [basic] }, 'intel'))
  assert.ok(unavailable({ adapters: [nvidia] }, 'amd'))
  assert.equal(compatibility({ adapters: [basic] }, 'intel').disabled, true)
  assert.equal(
    compatibility({ adapters: [nvidia] }, 'nvidia', { device: 'nvidia', seal: 'A' }, { signature: 'prior' })
      .checked,
    false,
  )
})

test('校验后才解包，保留离线源包，重启加载三种安装记录，CPU 复用选定引擎', async (t) => {
  const { base, home, open, stages } = await setup(t)
  const manager = await open()
  for (const pack of rows) {
    const file = join(base, pack.file)
    await fs.writeFile(file, source(pack.id))
    const runtime = await manager.install(pack.id, undefined, { source: file })
    assert.equal(runtime.root, join(installation(home, pack), 'ComfyUI'))
    assert.equal(runtime.device, pack.id)
    assert.equal(runtime.edition, pack.id)
    assert.deepEqual(await fs.readFile(file), source(pack.id))
  }
  assert.ok(stages.includes('extracting') && stages.includes('validating'))
  assert.equal(manager.busy, false)
  const reopened = await open()
  assert.equal(reopened.resolve('cpu', 'amd').edition, 'amd')
  assert.equal(reopened.resolve('cpu', 'amd').device, 'cpu')
  assert.equal(reopened.resolve('intel').edition, 'intel')
  assert.ok(reopened.snapshot('nvidia').options.every((item: { installed: boolean }) => item.installed))
  await assert.rejects(reopened.install('nvidia', undefined, { approved }), /已存在/)
})

test('CPU 与共享内存设备按最小分段加载量排除无法运行的方案，不影响独立显卡', () => {
  const arc = { vendor: 'intel', gpu: 'Intel(R) Arc(TM) Graphics', vramGiB: 0.125, sharedGiB: 6 }
  const nvidia = { vendor: 'nvidia', gpu: 'NVIDIA RTX 5070 Ti', vramGiB: 16, sharedGiB: 6 }
  const hardware = { ramGiB: 10, adapters: [nvidia, arc] }
  assert.equal(shared(hardware, 'intel'), true)
  assert.equal(shared(hardware, 'nvidia'), false)
  assert.match(unavailable({ ramGiB: 8 }, 'cpu'), /内存/)
  const check = (device: string) => {
    const runtime = { device, seal: 'fixture' }
    return compatibility(hardware, device, runtime, {
      int4: true,
      int8: true,
      signature: signature(hardware, runtime),
    })
  }
  assert.match(blockReason(check('cpu'), 'turbo'), /内存/)
  assert.equal(blockReason(check('cpu'), 'turbo4'), '')
  assert.equal(blockReason(check('nvidia'), 'standard'), '')
})

test('拒绝把私有下载缓存当作导入源，确认清理仅影响对应包', async (t) => {
  const { downloads, open } = await setup(t)
  await fs.mkdir(downloads, { recursive: true })
  const selected = join(downloads, rows[0].file)
  const other = join(downloads, '.' + rows[1].file + '.part')
  await fs.writeFile(selected, source('nvidia'))
  await fs.writeFile(other, 'keep')
  const manager = await open()
  await assert.rejects(manager.install('nvidia', undefined, { source: selected }), /下载缓存之外/)
  assert.deepEqual(await fs.readFile(selected), source('nvidia'))
  await manager.remove('nvidia', undefined, true, () => false, assert.fail)
  assert.deepEqual(await fs.readFile(selected), source('nvidia'))
  await manager.remove('nvidia', undefined, true, () => true, assert.fail)
  await assert.rejects(fs.access(selected), { code: 'ENOENT' })
  assert.equal(await fs.readFile(other, 'utf8'), 'keep')
})

test('附带离线包只接受同版本和正确摘要，校验失败不得导入或联网', async (t) => {
  const { base, home, open } = await setup(t)
  const file = join(base, rows[0].file)
  await fs.writeFile(file, Buffer.alloc(rows[0].bytes))
  const unpack = t.mock.fn(extract)
  const manager = await open(rejectNetwork, unpack, base)
  const quote = { approved: { edition: 'nvidia', bytes: 0 } }
  assert.equal(manager.snapshot('cpu').options[0].bundled, true)
  await assert.rejects(manager.install('cpu', undefined, quote), /SHA-256/)
  assert.equal(unpack.mock.callCount(), 0)
  await assert.rejects(fs.access(installation(home, rows[0])))
  await fs.writeFile(file, source('nvidia'))
  assert.equal((await manager.install('cpu', undefined, quote)).device, 'cpu')
  assert.equal(unpack.mock.callCount(), 1)
})

test('下载须精确确认，拒绝陌生重定向，取消后仅续传剩余字节', async (t) => {
  const { open, downloads } = await setup(t)
  const started = Promise.withResolvers<void>()
  let invalid = true
  const offsets: (string | undefined)[] = []
  const manager = await open((url, { headers, proxy }) => {
    assert.equal(proxy, false)
    if (url === rows[0].sources[0].url)
      return {
        status: 302,
        headers: {
          location: invalid
            ? 'https://invalid.example/x'
            : 'https://release-assets.githubusercontent.com/files/verified.7z',
        },
      }
    assert.equal(new URL(url).hostname, 'release-assets.githubusercontent.com')
    offsets.push(headers.range)
    if (!headers.range)
      return {
        status: 200,
        body: {
          async *[Symbol.asyncIterator]() {
            yield source('nvidia').subarray(0, 7)
            started.resolve()
            await new Promise(() => {})
          },
        },
      }
    return {
      status: 206,
      headers: { 'content-range': 'bytes 7-' + (approved.bytes - 1) + '/' + approved.bytes },
      body: Readable.from([source('nvidia').subarray(7)]),
    }
  })
  await assert.rejects(
    manager.install('nvidia', undefined, { approved: { ...approved, bytes: 1 } }),
    /重新确认/,
  )
  await assert.rejects(manager.install('nvidia', undefined, { approved }), /下载中断/)
  assert.deepEqual(offsets, [])
  invalid = false
  const running = manager.install('nvidia', undefined, { approved })
  await Promise.race([started.promise, running])
  assert.equal(manager.canCancel, true)
  manager.cancel()
  assert.equal(await running, undefined)
  assert.equal(manager.resolve('nvidia'), undefined)
  assert.equal(manager.snapshot('nvidia').options[0].received, 7)
  assert.equal((await fs.stat(join(downloads, '.' + rows[0].file + '.part'))).size, 7)
  await assert.rejects(manager.install('nvidia', undefined, { approved }), /重新确认/)
  const done = await manager.install('nvidia', undefined, {
    approved: { ...approved, bytes: approved.bytes - 7 },
  })
  assert.equal(done.device, 'nvidia')
  assert.deepEqual(offsets, [undefined, 'bytes=7-'])
  assert.deepEqual(await fs.readdir(downloads), [])
})

test('解压取消或目标被占用不激活残件，也不覆盖外部目录；重试只用已校验的缓存', async (t) => {
  const { base, home, open } = await setup(t)
  const file = join(base, '离线包.7z')
  await fs.writeFile(file, source('nvidia'))
  const target = installation(home, rows[0])
  const abort = await open(rejectNetwork, async (...args) => {
    await extract(...args)
    abort.cancel()
  })
  assert.equal(await abort.install('nvidia', undefined, { source: file }), undefined)
  assert.deepEqual(await fs.readdir(home), ['downloads'])
  const quote = { approved: { edition: 'nvidia', bytes: 0 } }
  const occupied = await open(rejectNetwork, async (...args) => {
    await extract(...args)
    await fs.mkdir(target)
    await fs.writeFile(join(target, 'keep.txt'), 'keep')
  })
  await assert.rejects(occupied.install('nvidia', undefined, quote), /未覆盖/)
  assert.equal(occupied.snapshot('nvidia').options[0].blocked, true)
  await assert.rejects(
    occupied.remove(
      'nvidia',
      undefined,
      false,
      () => true,
      () => {},
    ),
    /没有可清理/,
  )
  assert.equal(await fs.readFile(join(target, 'keep.txt'), 'utf8'), 'keep')
  await fs.rename(target, join(base, 'original'))
  const retry = await open()
  const runtime = await retry.install('nvidia', undefined, quote)
  await fs.writeFile(runtime.python, 'alter')
  await retry.scan()
  assert.equal(retry.resolve('nvidia'), undefined)
  assert.equal(retry.snapshot('nvidia').options[0].damaged, true)
  assert.deepEqual(await fs.readFile(file), source('nvidia'))
})

test('旧引擎维持可用直到新目录安装后通过设备测试，取消和测试失败可重试且不重下', async t => {
  const { activate } = await import('../../desktop/generation/runtime.cjs')
  const { base, home } = await setup(t)
  const root = join(base, 'new')
  await fs.mkdir(home)
  await fs.mkdir(join(root, 'engines'), { recursive: true })
  const setupEngine = (dir: string) => activate(dir, packs[0], new AbortController().signal, writeRuntime)
  const first = await setupEngine(home)
  const manager = createEngines({ base: root, previous: base, notify() {}, transport: rejectNetwork })
  const reinstall = (confirm: () => boolean, probe: () => boolean | Promise<boolean>) =>
    manager.reinstall('nvidia', 'nvidia', confirm, probe)
  assert.equal((await manager.previous())[0].id, 'nvidia')
  await reinstall(() => false, assert.fail)
  assert.equal(manager.resolve('nvidia').root, first.root)
  const replacement = await setupEngine(join(root, 'engines'))
  await assert.rejects(reinstall(() => true, () => { throw Error('probe') }), /probe/)
  assert.equal(manager.resolve('nvidia').root, first.root)
  const offline = replacement.root + '.offline'
  await assert.rejects(reinstall(() => true, async () => {
    await fs.rename(replacement.root, offline)
    return true
  }), /目录发生变化/)
  assert.equal(manager.resolve('nvidia').root, first.root)
  await fs.rename(offline, replacement.root)
  await reinstall(() => true, () => true)
  assert.equal(manager.resolve('nvidia').root, replacement.root)
  assert.deepEqual(await manager.previous(), [])
  await assert.rejects(fs.stat(first.python), { code: 'ENOENT' })
  await manager.close()
})

for (const interrupted of [false, true])
test((interrupted ? '清理中断' : '安装损坏') + '后只修复有收据的新位置，设备测试通过前保留旧引擎', async t => {
  const { activate, receipt, retired } = await import('../../desktop/generation/runtime.cjs')
  const { layout } = await import('../../desktop/uninstall/engine.cjs')
  const { base, home } = await setup(t)
  const root = join(base, 'new'), next = join(root, 'engines'), pack = rows[0]
  await fs.mkdir(home)
  await fs.mkdir(next, { recursive: true })
  const install = (dir: string) => activate(dir, pack, new AbortController().signal, writeRuntime)
  const first = await install(home)
  const broken = await install(next)
  const target = installation(next, pack)
  await fs.unlink(broken.python)
  const extra = 'ComfyUI/models/weights.bin'
  await fs.mkdir(dirname(join(target, extra)), { recursive: true })
  await fs.writeFile(join(target, extra), 'user model')
  await fs.writeFile(join(first.root, 'personal.py'), 'user code')
  let downloads = 0
  const manager = createEngines({ base: root, previous: base, rows: [pack], extract, layout: layout(packs[0]),
    notify() {}, transport() {
      ++downloads
      return { status: 200, body: Readable.from([source(pack.id)]) }
    } })
  t.after(() => manager.close())
  const reinstall = (confirm, probe = assert.fail) => manager.reinstall(pack.id, pack.id, confirm, probe)
  await reinstall((_, folder, bytes, repair) => {
    assert.equal(folder, target)
    assert.ok(repair)
    assert.equal(bytes, pack.bytes)
    return false
  })
  assert.ok(await fs.stat(join(target, receipt)))
  await assert.rejects(manager.remove(pack.id, undefined, false, assert.fail, assert.fail), /存储管理/)
  await fs.rename(join(target, receipt), join(target, 'private'))
  await assert.rejects(reinstall(assert.fail), /目录发生变化/)
  assert.equal(await fs.readFile(join(target, extra), 'utf8'), 'user model')
  await fs.rename(join(target, 'private'), join(target, receipt))
  await assert.rejects(reinstall(async () => {
    await fs.rename(target, target + '.away')
    await fs.mkdir(target)
    return true
  }), /目录发生变化/)
  await fs.rmdir(target)
  await fs.rename(target + '.away', target)
  assert.equal(manager.resolve(pack.id).python, first.python)
  assert.equal(downloads, 0)
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    await fs.chmod(target, 0o555)
    try { await assert.rejects(reinstall(() => true), /权限/) }
    finally { await fs.chmod(target, 0o755) }
    assert.equal(manager.resolve(pack.id).python, first.python)
  }
  // Simulate interrupted cleanup between receipt retirement and payload removal.
  if (interrupted) await fs.rename(join(target, receipt), join(target, retired))
  await assert.rejects(reinstall(() => true, () => { throw Error('probe') }), /probe/)
  assert.equal(manager.resolve(pack.id).python, first.python)
  assert.equal(await fs.readFile(first.python, 'utf8'), 'inert')
  const leftovers = (await fs.readdir(next)).find(name => name.includes('.preserved-'))
  assert.equal(await fs.readFile(join(next, leftovers!, extra), 'utf8'), 'user model')
  await reinstall((_, folder, bytes) => folder === target && bytes === 0, runtime => runtime.python === broken.python)
  assert.equal(downloads, 1)
  assert.equal(manager.resolve(pack.id).python, broken.python)
  assert.deepEqual(await manager.previous(), [])
  assert.equal(await fs.readFile(join(first.root, 'personal.py'), 'utf8'), 'user code')
})
