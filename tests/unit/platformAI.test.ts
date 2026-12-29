import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtemp, readdir, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test, { type TestContext } from 'node:test'
import { deflateRawSync } from 'node:zlib'

const require = createRequire(import.meta.url)
const { createInference } = require('../../desktop/ai/client.cjs')
const { deviceOrder } = require('../../desktop/ai/adapters.cjs')
const { createSelector } = require('../../desktop/ai/selection.cjs')
const { attempts, availableProviders } = require('../../desktop/ai/providers.cjs')
const { parseDevices } = require('../../desktop/ai/cuda/session.cjs')
const { createCudaManager } = require('../../desktop/ai/cuda/manager.cjs')
const { asset, install, verify } = require('../../desktop/ai/cuda/install.cjs')
const { safeFields } = require('../../desktop/diagnostics/schema.cjs')

async function temporary(t: TestContext) {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'imagestride-ort-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}
const nvidia = parseDevices('0 13000 8589934592 NVIDIA GeForce RTX 4070\n')[0]
const direct = { key: 'dxgi0', deviceId: 0, vramGiB: 8, gpu: nvidia.gpu }
const apple = { key: 'coreml', provider: 'coreml', deviceId: 0, gpu: 'Apple Silicon', vramGiB: 0 }

test('兼容性依赖真实执行器，CUDA、CoreML 和 DXGI 的编号互不混用', () => {
  for (const invalid of ['32 13000 1 name', '0 12000 1 name', '0 13000 0 name', '0 13000 1 a\n0 13000 1 b'])
    assert.deepEqual(parseDevices(invalid), [])
  assert.equal(nvidia.vramGiB, 8)
  assert.deepEqual(deviceOrder([nvidia, direct], 'auto'), ['cuda-0', 0])
  assert.deepEqual(deviceOrder([nvidia, direct], nvidia.key), ['cuda-0'])
  assert.deepEqual(deviceOrder([nvidia, direct], direct.key), [0])
  assert.deepEqual(deviceOrder([apple]), ['coreml'])
  const providers = (bundled: boolean) => availableProviders({
    listSupportedBackends: () => [{ name: 'coreml', bundled }, { name: 'dml', bundled }],
  })
  const input = { gpu: true, deviceIds: ['cuda-0', 0, 'coreml', 'cuda-32', 'untrusted'] }
  const plan = (request: object, bundled = true) => attempts(request, providers(bundled))
    .map(({ label }: { label: string }) => label)
  assert.deepEqual(plan(input, false), ['CPU'])
  assert.deepEqual(plan(input), ['DirectML', 'CoreML', 'CPU'])
  assert.deepEqual(plan({ ...input, cudaDirectory: 'internal' }), ['CUDA', 'DirectML', 'CoreML', 'CPU'])
  assert.deepEqual(plan({ ...input, gpu: false, cudaDirectory: 'internal' }), ['CPU'])
  for (const backend of ['CoreML', 'CUDA'])
    assert.deepEqual(safeFields({ backend, path: 'private', gpu: '/private/file' }), { backend })
})

test('同一张显卡的 CUDA 与 DirectML 分别比较冷热耗时、记忆失败和手动重试', async (t) => {
  const profile = await temporary(t)
  const selector = createSelector({ profile, version: 'test', freeMiB: () => 8192 })
  const cards = [nvidia, direct]
  await selector.load()
  const plan = (preferred = 'auto') => selector.plan({
    id: 'sface', width: 112, height: 112, gpu: true, deviceIds: deviceOrder(cards, preferred),
  }, cards, preferred, false)
  for (const [backend, sampleMs] of [['CUDA', 200], ['DirectML', 50], ['CPU', 150]]) {
    for (const cold of [true, false, false]) {
      const decision = plan()
      assert.equal(decision.record({ backend, deviceId: 0, cold, sampleMs, memoryMiB: 1, failed: [] }), 'sample')
    }
  }
  assert.deepEqual(plan().options.deviceIds, [0, 'cuda-0'])
  plan().record({ backend: 'CUDA', deviceId: 0, failed: [{ name: 'dml', deviceId: 0 }] })
  assert.deepEqual(plan().options.deviceIds, ['cuda-0'])
  assert.deepEqual(plan(direct.key).options.deviceIds, [0])
  assert.deepEqual(await readdir(profile), [])
  await selector.flush()
  assert.equal((await readdir(profile)).length, 1)
})

test('渲染层不能提交运行库目录或卡号，手动 CPU 不触发设备探测', async () => {
  const messages: Record<string, unknown>[] = []
  let probes = 0
  class Worker extends EventEmitter {
    postMessage(message: Record<string, unknown>) {
      messages.push(message)
      queueMicrotask(() => this.emit('message', { backend: message.gpu ? 'CUDA' : 'CPU', ms: 10 }))
    }
    kill() { this.emit('exit', 0) }
  }
  const client = createInference({
    utilityProcess: { fork: () => new Worker() }, store: { path: () => 'verified' },
    devices: async () => { probes++; return ['cuda-0'] },
    cudaDirectory: 'verified-directory',
  })
  const request = { task: 'identity', gpu: true, width: 112, height: 112, rgba: new Uint8Array(112 * 112 * 4),
    cudaDirectory: '/untrusted', deviceIds: ['cuda-8'] }
  await client.infer(request, 'cpu')
  assert.equal(messages[0].cudaDirectory, undefined)
  assert.equal(probes, 0)
  await client.infer(request, 'auto')
  assert.equal(messages[1].cudaDirectory, 'verified-directory')
  assert.deepEqual(messages[1].deviceIds, ['cuda-0'])
  client.close()
})

test('只读取固定压缩流并核验整包和每个库的 SHA 与长度，损坏、中止和多余文件均拒绝', async (t) => {
  const profile = await temporary(t)
  const dir = join(profile, 'ort')
  const bytes = Buffer.from('verified placeholder')
  const data = deflateRawSync(bytes)
  const archive = Buffer.concat([Buffer.from('../ignored'), data, Buffer.from('../other')])
  const entry = (value: Buffer) => ({ bytes: value.length, sha256: createHash('sha256').update(value).digest('hex') })
  const spec = { package: 'test', library: 'lib', ...entry(archive),
    files: { lib: { ...entry(bytes), offset: 10, compressed: data.length } } }
  const options = {
    signal: new AbortController().signal, spec,
    open: async ({ url }: { url: string }) => {
      assert.match(url, /^https:\/\/api\.nuget\.org\/v3-flatcontainer\/test\//)
      return { header: () => String(archive.length), status: 200, body: Readable.from([archive]) }
    },
  }
  await assert.rejects(install(dir, { ...options, signal: AbortSignal.abort() }))
  await assert.rejects(install(dir, { ...options, spec: { ...spec, sha256: 'invalid' } }))
  await assert.rejects(install(dir, { ...options, spec: { ...spec, bytes: 100 } }))
  await assert.rejects(install(dir, { ...options, spec: { ...spec,
    files: { lib: { ...spec.files.lib, sha256: 'invalid' } } } }))
  assert.deepEqual(await readdir(profile), [])
  await install(dir, options)
  assert.equal(await verify(dir, spec), join(dir, 'lib'))
  await assert.rejects(verify(dir, spec, AbortSignal.abort()))
  assert.deepEqual(await readdir(dir), ['lib'])
  await writeFile(join(dir, 'extra'), 'untrusted')
  await assert.rejects(verify(dir, spec))
  await rm(join(dir, 'extra'))
  await writeFile(join(dir, 'lib'), Buffer.alloc(bytes.length))
  await assert.rejects(verify(dir, spec))
})

test('同一时间片内等长改写 CUDA 库仍会复验，稳定后未变的组件只读取一次', async t => {
  const dir = await temporary(t)
  const lib = join(dir, 'lib')
  const bytes = Buffer.alloc(64 * 1024, 7)
  const spec = { library: 'lib', files: { lib: {
    bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
  } } }
  await writeFile(lib, bytes)
  const fs = require('node:fs')
  const inspect = fs.promises.lstat
  const stamp = await inspect(lib, { bigint: true })
  // Reproduce a coarse filesystem clock without sleeping. Both writes
  // report the same file ID, size and timestamps, even on later inspection.
  t.mock.method(fs.promises, 'lstat', (file: string, options: unknown) =>
    file === lib ? Promise.resolve(stamp) : inspect(file, options))
  let now = Number(stamp.mtimeMs)
  t.mock.method(Date, 'now', () => now)
  const reads = t.mock.method(fs, 'createReadStream')
  assert.equal(await verify(dir, spec), lib)
  const changed = Buffer.from(bytes)
  changed[12345]++
  await writeFile(lib, changed)
  now += 10_000
  await assert.rejects(verify(dir, spec), /ORT integrity/)
  await writeFile(lib, bytes)
  assert.equal(await verify(dir, spec), lib)
  assert.equal(await verify(dir, spec), lib)
  assert.equal(reads.mock.callCount(), 3)
})

test('无设备、未确认与取消均不启用 CUDA，安装过程阻止更新，成功后重新探测', { skip: !asset }, async (t) => {
  const profile = await temporary(t)
  let found = false, confirmed = false, downloads = 0
  const started = Promise.withResolvers<true>()
  const manager = createCudaManager({
    profile, supported: () => true,
    inspect: async () => found ? [nvidia] : [],
    check: async () => 'verified',
    dialog: { showMessageBox: async (_win: unknown, options: { defaultId: number }) => {
      assert.equal(options.defaultId, 0)
      return { response: Number(confirmed) }
    } },
    download: async (dir: string, { signal }: { signal: AbortSignal }) => {
      if (++downloads === 1) {
        started.resolve(true)
        await new Promise((_, reject) => signal.addEventListener('abort', reject))
      } else await mkdir(dir)
    },
  })
  assert.deepEqual(await manager.adapters(), [])
  assert.equal((await manager.action('install')).state, 'prerequisites')
  found = true
  await manager.action('install')
  assert.equal(downloads, 0)
  confirmed = true
  const pending = manager.action('install')
  assert.equal(await Promise.race([started.promise, pending]), true, 'CUDA 安装在开始下载前已结束')
  assert.equal(manager.busy, true)
  assert.equal((await manager.action('install')).state, 'downloading')
  await manager.action('cancel')
  assert.equal((await pending).state, 'missing')
  assert.equal(manager.busy, false)
  assert.equal((await manager.action('install')).state, 'ready')
  assert.deepEqual(await manager.adapters(), [nvidia])
  await manager.action('install')
  assert.equal(downloads, 2)
  manager.close()
})
