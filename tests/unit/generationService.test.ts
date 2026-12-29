import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import test, { mock, type TestContext } from 'node:test'
import { crc32 } from 'node:zlib'
import { PNG } from 'pngjs'
import { openLibrary } from '../../desktop/library.cjs'
import { registry } from '../../desktop/models/locations.cjs'
import { manifest } from '../../desktop/generation/catalog.cjs'
import { activate, findRuntime, installation } from '../../desktop/generation/runtime.cjs'
import { packs } from '../../desktop/generation/engine-catalog.cjs'
import { signature } from '../../desktop/generation/compatibility.cjs'
import { writeRuntime } from './generationEngineFixture.ts'
import { validateRequest } from '../../desktop/generation/request.cjs'
import { weightService } from '../../desktop/generation/weights/service.cjs'

const require = createRequire(import.meta.url)
const sample = (id: string) => Buffer.from('fixture-' + id)
const models = manifest.map((row: { id: string; folder: string; file: string }) => ({
  ...row,
  bytes: sample(row.id).length,
  sha256: createHash('sha256').update(sample(row.id)).digest('hex'),
}))

// Capture inert dependencies in these two CommonJS modules only. Restore the
// process-wide bindings immediately, even when another test already loaded them.
function isolatedModules() {
  const worker = require.resolve('../../desktop/generation/worker.cjs')
  const service = require.resolve('../../desktop/generation/service.cjs')
  const previous = [worker, service].map((id) => require.cache[id])
  const spawn = mock.method(require('node:child_process'), 'spawn', () => assert.fail('禁止启动外部进程'))
  const assets = mock.method(
    require('../../desktop/generation/assets.cjs'),
    'createAssets',
    (options: object) => weightService({ ...options, transport: () => assert.fail('禁止联网') }, models),
  )
  try {
    delete require.cache[worker]
    delete require.cache[service]
    return { ...require(worker), ...require(service), spawn }
  } finally {
    spawn.mock.restore()
    assets.mock.restore()
    for (const [i, id] of [worker, service].entries()) {
      delete require.cache[id]
      if (previous[i]) require.cache[id] = previous[i]
    }
  }
}
const { adopt, createGeneration, runWorker, spawn } = isolatedModules()

const rgba = Buffer.from([70, 30, 40, 0, 22, 2, 240, 95, 185, 39, 29, 255])
const png = PNG.sync.write({ width: 3, height: 1, data: rgba })
const request = {
  id: 'job-00001',
  provider: 'qwen-image-2.1',
  variant: 'turbo',
  width: 128,
  height: 128,
  frames: [],
  prompt: '透明背景的花朵',
  negative: '',
  seed: 7,
  steps: 8,
  cfg: 1,
  compact: true,
}

async function temp(t: TestContext) {
  const parent = await fs.realpath(tmpdir())
  const base = await fs.realpath(await fs.mkdtemp(join(parent, 'stride-generation-')))
  const library = openLibrary(':memory:', { rawExtensions: [] })
  const services: ReturnType<typeof createGeneration>[] = []
  t.after(async () => {
    for (const service of services) await service.close()
    library.close()
    assert.equal(dirname(base), parent)
    assert.match(basename(base), /^stride-generation-[a-z0-9]+$/i)
    assert.equal(await fs.realpath(base), base)
    await fs.rm(base, { recursive: true, force: true })
  })
  return { base, generated: join(base, 'generated'), library, services }
}

test('采用透明 PNG 只写入视图内的字节，透明、半透明和不透明像素均无损', async (t) => {
  const { base, generated, library } = await temp(t)
  const original = join(base, '原片.png')
  const input = PNG.sync.write({ width: 1, height: 1, data: Buffer.from([80, 120, 10, 255]) })
  await fs.writeFile(original, input)
  const [source] = await library.scan([original])
  const padded = Buffer.concat([Buffer.from('padding'), png, Buffer.from('unused bytes')])
  const view = new Uint8Array(padded.buffer, padded.byteOffset + 7, png.length)
  const entries = await Promise.all([adopt(base, view, library), adopt(base, view, library)])
  assert.equal(new Set([source, ...entries].map((item) => item.id)).size, 3)
  assert.notEqual(entries[0].name, entries[1].name)
  for (const entry of entries) {
    assert.match(entry.name, /^ImageStride-\d{4}-\d{2}-\d{2}-[0-9a-f-]+\.png$/)
    assert.equal(library.original(entry.id), join(generated, entry.name))
    assert.equal(entry.raw, false)
    assert.equal('path' in entry, false)
    const bytes = await library.read(entry.id)
    assert.deepEqual(bytes, png)
    assert.deepEqual(PNG.sync.read(bytes).data, rgba)
  }
  assert.deepEqual(await library.read(source.id), input)
  assert.deepEqual(await fs.readFile(original), input)
})

test('损坏、附加数据、像素数超限的 PNG 在创建输出目录前拒绝', async (t) => {
  const { base, generated, library } = await temp(t)
  const oversized = Buffer.from(png)
  oversized.writeUInt32BE(8001, 16)
  oversized.writeUInt32BE(8000, 20)
  oversized.writeUInt32BE(crc32(oversized.subarray(12, 29)), 29)
  const corrupt = Buffer.from(png)
  corrupt[corrupt.length - 5] ^= 1
  for (const bytes of [null, 'test', png.subarray(0, 10), corrupt, Buffer.concat([png, png]), oversized])
    await assert.rejects(adopt(base, bytes, library), /PNG|生成图像/)
  await assert.rejects(fs.access(generated), { code: 'ENOENT' })
})

test('生成目录被重定向时不写入目标，也不修改已有文件', async (t) => {
  const { base, generated, library } = await temp(t)
  const elsewhere = join(base, '其他目录')
  await fs.mkdir(elsewhere)
  await fs.writeFile(join(elsewhere, '原片.png'), png)
  await fs.symlink(elsewhere, generated, 'junction')
  await assert.rejects(adopt(base, png, library), /目录|存储/)
  assert.deepEqual(await fs.readdir(elsewhere), ['原片.png'])
  assert.deepEqual(await fs.readFile(join(elsewhere, '原片.png')), png)
})

test('输出文件须独占创建，命名碰撞时不覆盖也不清理原有文件', async (t) => {
  const { base, generated, library } = await temp(t)
  const open = fs.open
  const source = Buffer.from('existing original')
  let conflict = ''
  t.mock.method(fs, 'open', async (file: string, mode: string, permissions: number) => {
    if (dirname(file) === generated) {
      assert.equal(mode, 'wx')
      conflict = file
      await fs.writeFile(file, source, { flag: 'wx' })
    }
    return open(file, mode, permissions)
  })
  await assert.rejects(adopt(base, png, library))
  assert.equal(dirname(conflict), generated)
  assert.deepEqual(await fs.readFile(conflict), source)
})

test('扫描返回空或抛错时不留孤立 PNG，清理前检查文件身份', async (t) => {
  const { base, generated } = await temp(t)
  const error = () => {
    throw Error('无法导入')
  }
  for (const scan of [async () => [], error]) {
    await assert.rejects(adopt(base, png, { scan }))
    assert.deepEqual(await fs.readdir(generated), [])
  }
  const replacement = Buffer.from('replacement')
  const scan = async ([file]: string[]) => {
    await fs.rename(file, join(base, 'moved.png'))
    await fs.writeFile(file, replacement, { flag: 'wx' })
    return []
  }
  await assert.rejects(adopt(base, png, { scan }))
  const files = await fs.readdir(generated)
  assert.equal(files.length, 1)
  assert.deepEqual(await fs.readFile(join(generated, files[0])), replacement)
})

for (const stage of ['writeFile', 'sync'] as const) {
  test('磁盘在 ' + stage + ' 时写满，清理不完整的生成图', async (t) => {
    const { base, generated } = await temp(t)
    const open = fs.open
    let attempted = false
    t.mock.method(fs, 'open', async (file: string, mode: string, permissions: number) => {
      const handle = await open(file, mode, permissions)
      if (dirname(file) === generated) {
        t.mock.method(handle, stage, async () => {
          attempted = true
          if (stage === 'writeFile') await handle.write(png.subarray(0, 16))
          throw Object.assign(Error('disk full'), { code: 'ENOSPC' })
        })
      }
      return handle
    })
    const scan = t.mock.fn()
    await assert.rejects(adopt(base, png, { scan }))
    assert.ok(attempted)
    assert.equal(scan.mock.callCount(), 0)
    assert.deepEqual(await fs.readdir(generated), [])
  })
}

type Prompt = {
  type: string
  buttons: string[]
  defaultId: number
  cancelId: number
  message: string
  detail: string
}
async function fixture(t: TestContext, configured = true) {
  const { base, generated, library, services } = await temp(t)
  const engines = join(base, 'engines')
  const portable = installation(engines, packs[0])
  const root = join(portable, 'ComfyUI')
  const python = join(portable, 'python_embeded', 'python.exe')
  const marker = join(root, 'comfy', 'ldm', 'qwen_image21', 'model.py')
  const fallback = join(base, 'ComfyUI', 'models')
  const storage = registry(base)
  const directories = storage.paths
  const locations = {
    paths: directories,
    fallback: configured ? fallback : undefined,
    policy: () => storage.policy('diffusion', directories.diffusion),
    checkLibrary: storage.checkLibrary,
  }
  const config = join(base, 'generation.json')
  await fs.mkdir(engines)
  const install = () => activate(engines, packs[0], new AbortController().signal, writeRuntime)
  const active = configured ? await install() : null
  const hardware = { ramGiB: 32, availableGiB: 22, vramGiB: 16, vendor: 'nvidia' }
  const capable = { available: true, int4: true, int8: true }
  const checks = active && {
    nvidia: { ...capable, signature: signature(hardware, { ...active, device: 'nvidia' }) },
  }
  for (const row of models) {
    await fs.mkdir(join(fallback, row.folder), { recursive: true })
    await fs.writeFile(join(fallback, row.folder, row.file), sample(row.id))
  }
  const initial = configured
    ? { device: 'nvidia', edition: 'nvidia', checks }
    : { runtime: await writeRuntime(base) }
  await fs.writeFile(config, JSON.stringify(initial))
  const paths: (string | null)[] = []
  type EventData = { stage?: string; id?: string; int4Folder?: string | null }
  const events: { channel: string; data: EventData }[] = []
  const prompts: Prompt[] = []
  const open = (answer: () => number = () => 0, compact = true, probe = async () => capable) => {
    const service = createGeneration({
      targetPlatform: { rows: packs }, // The fixtures exercise the existing Windows payload on every test host.
      app: {
        getPath: (key: string) => {
          assert.equal(key, 'userData')
          return base
        },
      },
      win: {
        isDestroyed: () => false,
        webContents: {
          isDestroyed: () => false,
          send: (channel: string, data: EventData) => events.push({ channel, data }),
        },
      },
      dialog: {
        showMessageBox: async (_win: unknown, options: Prompt) => {
          prompts.push(options)
          return { response: answer() }
        },
        showOpenDialog: async (_win: unknown, options: { properties: string[] }) => {
          assert.ok(['openDirectory', 'openFile'].includes(options.properties[0]))
          assert.ok(paths.length)
          const path = paths.shift()
          return { canceled: !path, filePaths: path ? [path] : [] }
        },
      },
      compact,
      locations,
      detect: async () => hardware,
      probe,
      catalog: library,
    })
    services.push(service)
    return service
  }
  const settings = async () => JSON.parse(await fs.readFile(config, 'utf8'))
  return {
    base,
    install,
    engines,
    checks,
    generated,
    portable,
    root,
    python,
    marker,
    locations,
    fallback,
    config,
    paths,
    events,
    settings,
    open,
    prompts,
  }
}

test('仅接受带有本机安装记录的专用目录，虚拟环境和外部便携版不能替代它', async (t) => {
  const { engines, root, python, marker } = await fixture(t)
  const found = await findRuntime(engines, packs[0])
  assert.equal(found.python, python)
  assert.equal(found.root, root)
  await fs.unlink(python)
  assert.equal(await findRuntime(engines, packs[0]), undefined)
  const venv = join(root, '.venv', 'Scripts', 'python.exe')
  await fs.mkdir(dirname(venv), { recursive: true })
  await fs.writeFile(venv, '')
  assert.equal(await findRuntime(engines, packs[0]), undefined)
  await fs.writeFile(python, 'inert')
  await fs.unlink(marker)
  assert.equal(await findRuntime(engines, packs[0]), undefined)
  await assert.rejects(findRuntime('../ComfyUI', packs[0]), /本机/)
})

test('拒绝旧运行环境和无效安装请求，重启恢复专用引擎和已选版本', async (t) => {
  const { open, paths, root, settings, install } = await fixture(t, false)
  const service = open()
  const manage = service.handlers.generationModels
  const before = await settings()
  const status = await manage('status')
  assert.equal(status.runtime, undefined)
  await assert.rejects(service.handlers.generationRun(request), /安装生成引擎/)
  paths.push(null)
  await manage('importEngine', 'nvidia')
  for (const action of ['library', 'disconnect']) await assert.rejects(manage(action), /未知的生成设置操作/)
  await assert.rejects(manage('runtime'), /专用/)
  await assert.rejects(manage('useEngine', 'nvidia'), /请先安装/)
  await assert.rejects(manage('installEngine', '../bad'), /有效/)
  await assert.rejects(manage('installEngine', 'nvidia'), /重新确认/)
  await assert.rejects(manage('installEngine', 'nvidia', false, { edition: 'nvidia', bytes: 2 }), /重新确认/)
  assert.deepEqual(await settings(), before)
  await install()
  const selected = await manage('useEngine', 'cpu')
  assert.deepEqual(selected.runtime, { root, version: packs[0].version, edition: 'nvidia', device: 'cpu' })
  assert.equal(selected.plan.cache.mode, 'off')
  await manage('prefer', 'standard')
  const { checks, ...saved } = await settings()
  assert.equal(checks.cpu.int8, true)
  assert.deepEqual(saved, { device: 'cpu', edition: 'nvidia', variant: 'standard' })
  await service.close()
  await assert.rejects(manage('status'), /退出/)
  const next = open().handlers.generationModels
  const persisted = await next('status')
  assert.deepEqual(persisted.runtime, selected.runtime)
  assert.equal(persisted.variant, 'standard')
  assert.equal(persisted.compact, true)
  await assert.rejects(next('download', 'standard', false), /确认/)
})

test('千问主位置切换时只读复用 ComfyUI 权重，独立 INT4 目录并入主位置后取消单独关联', async (t) => {
  const { base, open, fallback, settings, locations, paths } = await fixture(t)
  const extra = join(base, 'int4', 'models')
  await fs.mkdir(extra, { recursive: true })
  for (const row of models.filter((r) => ['text4', 'turbo4'].includes(r.id)))
    await fs.writeFile(join(extra, row.file), sample(row.id))
  const service = open()
  const manage = service.handlers.generationModels
  await manage('prefer', 'standard')
  paths.push(extra)
  assert.equal((await manage('int4Folder')).int4Folder, extra)
  assert.equal((await manage('detachInt4')).int4Folder, null)
  paths.push(extra)
  await manage('int4Folder')
  locations.paths.diffusion = dirname(fallback)
  locations.fallback = undefined
  await service.reload()
  const current = await manage('verify', 'standard')
  assert.equal(current.variant, 'standard')
  assert.equal(current.int4Folder, extra)
  for (const id of ['standard', 'text', 'vae']) {
    const file = current.files.find((f: { id: string }) => f.id === id)
    assert.equal(file.state, 'ready')
    assert.equal(file.origin, 'external')
    assert.equal(file.localBytes, undefined)
  }
  locations.paths.diffusion = dirname(extra)
  await service.reload()
  const nested = await manage('status')
  assert.equal(nested.int4Folder, null)
  assert.equal((await settings()).int4Folder, null)
  for (const id of ['text4', 'turbo4']) {
    const item = nested.files.find((f: { id: string }) => f.id === id)
    assert.equal(item.state, 'available')
    assert.equal(item.origin, 'external')
  }
  locations.paths.diffusion = join(base, 'other')
  await service.reload()
  const changed = await manage('status')
  assert.ok(changed.files.every((f: { state: string }) => f.state === 'missing'))
  for (const row of models)
    assert.deepEqual(await fs.readFile(join(fallback, row.folder, row.file)), sample(row.id))
})

test('合并 INT4 关联写盘失败，主位置仍可复用模型，下次保存时补写变更', async (t) => {
  const { config, fallback, locations, open, settings } = await fixture(t)
  locations.paths.diffusion = dirname(fallback)
  locations.fallback = undefined
  await fs.writeFile(config, JSON.stringify({ ...(await settings()), int4Folder: fallback }))
  const rename = fs.rename
  const blocked = t.mock.method(fs, 'rename', async (from: string, to: string) => {
    if (to === config) throw Object.assign(Error('disk full'), { code: 'ENOSPC' })
    return rename(from, to)
  })
  const manage = open().handlers.generationModels
  const active = await manage('verify', 'turbo4')
  assert.equal(active.int4Folder, null)
  assert.equal(active.files.find((f: { id: string }) => f.id === 'turbo4').state, 'ready')
  assert.equal((await settings()).int4Folder, fallback)
  blocked.mock.restore()
  await manage('prefer', 'standard')
  assert.equal((await settings()).int4Folder, null)
})

test('配置保存失败不泄漏临时文件，运行环境和默认版保持原样', async (t) => {
  const { base, config, open, settings, paths, events } = await fixture(t)
  const manage = open().handlers.generationModels
  const before = await settings()
  const extra = join(base, 'int4')
  await fs.mkdir(extra)
  const model = models.find((row: { id: string }) => row.id === 'turbo4')
  await fs.writeFile(join(extra, model.file), sample(model.id))
  paths.push(extra)
  const rename = fs.rename
  t.mock.method(fs, 'rename', async (from: string, to: string) => {
    if (to === config) throw Object.assign(Error('disk full'), { code: 'ENOSPC' })
    return rename(from, to)
  })
  await assert.rejects(manage('useEngine', 'cpu'))
  await assert.rejects(manage('prefer', 'standard'))
  await assert.rejects(manage('int4Folder'), { code: 'ENOSPC' })
  assert.ok(events.filter((e) => e.channel === 'studio:generation-state').every((e) => !e.data.int4Folder))
  const unchanged = await manage('cancel')
  assert.equal(unchanged.int4Folder, null)
  assert.equal(unchanged.runtime.device, 'nvidia')
  assert.equal(unchanged.variant, 'turbo')
  assert.deepEqual(await settings(), before)
  assert.deepEqual(
    (await fs.readdir(base)).filter((n) => n.startsWith('generation.json.')),
    [],
  )
})

test('同时修改资源模式和默认权重不会互相覆盖，重启后均可恢复', async (t) => {
  const { open, config, settings, fallback, checks } = await fixture(t)
  await fs.writeFile(config, JSON.stringify({ ...(await settings()), external: fallback }))
  const { generationConfigure: configure, generationModels: manage } = open().handlers
  await Promise.all([configure('economy'), manage('prefer', 'turbo4')])
  assert.deepEqual(await settings(), {
    performance: 'economy',
    variant: 'turbo4',
    device: 'nvidia',
    edition: 'nvidia',
    checks,
  })
  await Promise.all([manage('prefer', 'standard'), configure('balanced')])
  const snapshot = await open().handlers.generationModels('status')
  assert.equal(snapshot.performance, 'balanced')
  assert.equal(snapshot.variant, 'standard')
  assert.equal('external' in snapshot, false)
})

test('更新设置期间拒绝生成和移除，前一项保存失败后仍可提交已排队的新选择', async (t) => {
  const { open, settings, config, prompts } = await fixture(t)
  const { generationConfigure: configure, generationModels: manage, generationRun: run } = open().handlers
  const blocked = Promise.withResolvers<void>()
  const done = Promise.withResolvers<void>()
  const rename = fs.rename
  let first = true
  t.mock.method(fs, 'rename', async (from: string, to: string) => {
    if (to === config && first) {
      first = false
      blocked.resolve()
      await done.promise
      throw Error('保存失败')
    }
    return rename(from, to)
  })
  const failed = assert.rejects(configure('economy'), /保存失败/)
  await blocked.promise
  const second = manage('prefer', 'turbo4')
  await assert.rejects(run(request), /等待/)
  await assert.rejects(manage('remove', 'vae'), /等待/)
  assert.equal(prompts.length, 0)
  done.resolve()
  await failed
  assert.equal((await second).variant, 'turbo4')
  const committed = await settings()
  assert.equal(committed.performance, undefined)
  assert.equal(committed.variant, 'turbo4')
})

test('刷新能发现环境被移除和恢复，启动前再次核对 Python，不尝试执行失效环境', async (t) => {
  const { open, python, root } = await fixture(t)
  const { generationModels, generationRun } = open().handlers
  assert.equal((await generationModels('status')).runtime.root, root)
  const prior = spawn.mock.callCount()
  await fs.unlink(python)
  await assert.rejects(generationRun(request), /环境已改变/)
  assert.equal((await generationModels('status')).runtime, undefined)
  await fs.writeFile(python, 'inert')
  assert.equal((await generationModels('status')).runtime.root, root)
  assert.equal(spawn.mock.callCount(), prior)
})

test('只在明确切换和检测时检查设备，兼容的量化可用，无效组合不能下载或生成', async (t) => {
  const { open, settings } = await fixture(t)
  const probe = mock.fn(async () => ({ available: true, int8: false, int4: true, reason: '不支持 INT8' }))
  const { generationModels: manage, generationRun: run } = open(undefined, false, probe).handlers
  const initial = await manage('status')
  assert.equal(initial.engine.options[0].checked, true)
  assert.equal(initial.engine.options[1].disabled, true)
  await assert.rejects(
    manage('installEngine', 'amd', false, { edition: 'amd', bytes: packs[1].bytes }),
    /未检测到/,
  )
  assert.equal(probe.mock.callCount(), 0)
  const cpu = await manage('useEngine', 'cpu')
  assert.equal(cpu.hardware.vramGiB, 0)
  assert.equal(cpu.runtime.device, 'cpu')
  assert.equal(cpu.variant, 'turbo4')
  assert.equal(cpu.plan.id, 'economy')
  assert.equal(probe.mock.callCount(), 1)
  await assert.rejects(manage('download', 'turbo', false, {}), /不支持 INT8/)
  await assert.rejects(manage('prefer', 'turbo'), /不支持 INT8/)
  await assert.rejects(run(request), /不支持 INT8/)
  await manage('useEngine', 'nvidia')
  assert.equal(probe.mock.callCount(), 1)
  assert.equal((await settings()).device, 'nvidia')
  const failed = open(undefined, false, async () => ({ available: false, int8: false, int4: false })).handlers
  const unavailable = await failed.generationModels('probeEngine', 'nvidia')
  assert.equal(unavailable.engine.options[0].disabled, true)
  await assert.rejects(failed.generationRun(request), /不支持/)
})

test('移除专用引擎必须明确确认，保留模型文件和其他目录', async (t) => {
  const { open, root, fallback, prompts, paths } = await fixture(t)
  let answer = 0
  const manage = open(() => answer).handlers.generationModels
  paths.push(root)
  await assert.rejects(manage('int4Folder'), /引擎目录之外/)
  const before = await manage('removeEngine', 'nvidia')
  assert.equal(before.runtime.root, root)
  assert.equal(prompts[0].defaultId, 0)
  assert.ok(prompts[0].detail.includes(dirname(root)))
  answer = 1
  assert.equal((await manage('removeEngine', 'nvidia')).runtime, undefined)
  await assert.rejects(fs.access(root), { code: 'ENOENT' })
  for (const row of models)
    assert.deepEqual(await fs.readFile(join(fallback, row.folder, row.file)), sample(row.id))
})

function mockWorker() {
  const input: Buffer[] = []
  const started = Promise.withResolvers<{ python: string; args: string[]; cwd: string }>()
  const proc = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: mock.fn(() => queueMicrotask(() => proc.emit('close', 1))),
  })
  proc.stdin.on('data', (bytes) => input.push(bytes))
  type ProcessOptions = {
    shell: boolean
    windowsHide: boolean
    cwd: string
    env: Record<string, string>
  }
  spawn.mock.mockImplementationOnce((python: string, args: string[], options: ProcessOptions) => {
    assert.equal(options.shell, false)
    assert.equal(options.windowsHide, true)
    assert.equal(options.env.TEMP, options.cwd)
    assert.equal(options.env.TMP, options.cwd)
    started.resolve({ python, args, cwd: options.cwd })
    return proc
  })
  return { proc, started: started.promise, input: () => Buffer.concat(input) }
}

test('原生清理确认框只接受固定组件，逐一标明共享方案与实际大小，取消保持完整件和下载进度', async (t) => {
  const { base, open, prompts, settings, fallback } = await fixture(t)
  const cache = join(base, 'diffusion')
  await fs.mkdir(cache)
  const filename = (id: string) => models.find((row: { id: string }) => row.id === id).file
  const local = (id: string) => join(cache, filename(id))
  const part = join(cache, '.' + filename('text') + '.part')
  for (const id of ['text', 'text4', 'vae']) await fs.writeFile(local(id), sample(id))
  await fs.writeFile(part, Buffer.from('short'))
  let answer = 0
  const manage = open(() => answer).handlers.generationModels
  const prefs = await settings()
  for (const id of [null, undefined, {}, [], local('vae'), 'unknown']) {
    await assert.rejects(manage('remove', id), /有效/)
    await assert.rejects(manage('clearPartial', id), /有效/)
  }
  await assert.rejects(manage('remove', 'turbo'), /只读/)
  await assert.rejects(manage('remove', 'text', true, { file: part }), /单独/)
  assert.equal(prompts.length, 0)
  await manage('remove', 'vae')
  await manage('remove', 'text4')
  await manage('clearPartial', 'text')
  assert.equal(prompts.length, 3)
  for (const prompt of prompts) {
    assert.equal(prompt.defaultId, 0)
    assert.equal(prompt.cancelId, 0)
    assert.equal(prompt.buttons[0], '取消')
    assert.equal(prompt.type, 'warning')
    assert.match(prompt.detail, /外部模型库/)
  }
  assert.ok(prompts[0].detail.includes(filename('vae')))
  assert.ok(prompts[0].detail.includes(sample('vae').length + ' 字节'))
  assert.match(prompts[0].detail, /Turbo INT8.*Turbo INT4.*标准 INT8/)
  assert.match(prompts[1].detail, /Turbo INT4/)
  assert.doesNotMatch(prompts[1].detail, /标准 INT8|Turbo INT8/)
  assert.match(prompts[2].detail, /Turbo INT8.*标准 INT8/)
  assert.doesNotMatch(prompts[2].detail, /Turbo INT4/)
  assert.ok(prompts[2].detail.includes(basename(part)))
  assert.match(prompts[2].detail, /5 字节/)
  assert.deepEqual(await fs.readFile(local('vae')), sample('vae'))
  assert.deepEqual(await fs.readFile(local('text4')), sample('text4'))
  assert.equal(await fs.readFile(part, 'utf8'), 'short')
  answer = 1
  await manage('clearPartial', 'text')
  await assert.rejects(fs.access(part), { code: 'ENOENT' })
  assert.deepEqual(await fs.readFile(local('text')), sample('text'))
  assert.deepEqual(await fs.readFile(join(fallback, 'text_encoders', filename('text'))), sample('text'))
  assert.deepEqual(await settings(), prefs)
})

test('生成期间禁止清理，取消保留驻留引擎，确认后先释放再删除本机副本', async (t) => {
  const { base, open, prompts } = await fixture(t)
  t.mock.method(require('node:os'), 'totalmem', () => 32 * 1024 ** 3)
  t.mock.method(require('node:os'), 'freemem', () => 22 * 1024 ** 3)
  const cache = join(base, 'diffusion')
  const vae = join(cache, models.find((row: { id: string }) => row.id === 'vae').file)
  await fs.mkdir(cache)
  await fs.writeFile(vae, sample('vae'))
  let answer = 0
  const { generationModels: manage, generationRun } = open(() => answer, false).handlers
  const { started, proc } = mockWorker()
  const job = generationRun({ ...request, compact: false })
  await Promise.race([started, job])
  await assert.rejects(manage('remove', 'vae'), /等待/)
  assert.equal(prompts.length, 0)
  proc.stdout.write('{"stage":"result","width":128,"height":128,"bytes":65536,"cache":"gpu"}\n')
  proc.stdout.write(Buffer.alloc(65536))
  await job
  const unchanged = await manage('remove', 'vae')
  assert.match(prompts[0].detail, /释放驻留/)
  assert.equal(proc.kill.mock.callCount(), 0)
  assert.equal(unchanged.cache.resident, true)
  assert.deepEqual(await fs.readFile(vae), sample('vae'))
  let stopped = false
  const unlink = fs.unlink
  t.mock.method(fs, 'unlink', async (file: string) => {
    if (file === vae) stopped = proc.kill.mock.callCount() === 1
    return unlink(file)
  })
  answer = 1
  const removed = await manage('remove', 'vae')
  assert.equal(stopped, true)
  assert.equal(removed.cache.resident, false)
  assert.equal(proc.kill.mock.callCount(), 1)
  assert.equal(removed.files.find((row: { id: string }) => row.id === 'vae').origin, 'external')
  await assert.rejects(fs.access(vae), { code: 'ENOENT' })
})

test('第二次生成仍在检查权重时取消，也释放上次的驻留进程', async (t) => {
  const { open, fallback } = await fixture(t)
  t.mock.method(require('node:os'), 'totalmem', () => 32 * 1024 ** 3)
  t.mock.method(require('node:os'), 'freemem', () => 22 * 1024 ** 3)
  const {
    generationModels: manage,
    generationRun: run,
    generationCancel: cancel,
  } = open(() => 0, false).handlers
  const { started, proc } = mockWorker()
  const job = run({ ...request, compact: false })
  await Promise.race([started, job])
  proc.stdout.write('{"stage":"result","width":128,"height":128,"bytes":65536,"cache":"gpu"}\n')
  proc.stdout.write(Buffer.alloc(65536))
  await job
  assert.equal((await manage('status')).cache.resident, true)
  const inResolve = Promise.withResolvers<void>()
  const proceed = Promise.withResolvers<void>()
  const lstat = fs.lstat
  const before = spawn.mock.callCount()
  const check = t.mock.method(fs, 'lstat', async (file: string, opts?: { bigint?: boolean }) => {
    if (file.startsWith(fallback)) {
      inResolve.resolve()
      await proceed.promise
    }
    return lstat(file, opts)
  })
  const second = run({ ...request, id: 'test-run-2', compact: false })
  await Promise.race([inResolve.promise, second])
  cancel('test-run-2')
  proceed.resolve()
  await assert.rejects(second, /取消/)
  check.mock.restore()
  assert.equal(proc.kill.mock.callCount(), 1)
  assert.equal(spawn.mock.callCount(), before)
  const state = await manage('status')
  assert.equal(state.cache.resident, false)
  assert.equal(state.running, false)
  assert.equal(state.busy, false)
})

test('零输入生成只传参数，分片进度和 RGBA 完整返回，加入项目前不写入图片', async (t) => {
  const { open, events, base, python, root, generated } = await fixture(t)
  const worker = mockWorker()
  const { generationRun, generationAdopt } = open().handlers
  const job = generationRun(request)
  const started = await Promise.race([worker.started, job])
  assert.equal(started.python, python)
  assert.equal(started.args.at(-1), root)
  assert.ok(started.args.includes('-I'))
  assert.equal(dirname(started.cwd), join(base, 'generation-temp'))
  const input = worker.input()
  assert.equal(input.indexOf(10), input.length - 1)
  const header = JSON.parse(input.toString())
  assert.deepEqual(header.images, [])
  assert.equal(header.prompt, request.prompt)
  assert.equal('frames' in header, false)
  assert.equal('path' in header, false)
  const pixels = Buffer.alloc(128 * 128 * 4, rgba)
  const result = { stage: 'result', width: 128, height: 128, bytes: pixels.length, elapsed: 3, peakMiB: 41 }
  worker.proc.stdout.write('{"stage":"sam')
  worker.proc.stdout.write('pling","step":4,"steps":8,"device":"mock"}\n')
  worker.proc.stdout.write(Buffer.concat([Buffer.from(JSON.stringify(result) + '\n'), pixels.subarray(0, 7)]))
  worker.proc.stdout.write(pixels.subarray(7))
  worker.proc.emit('close', 0)
  const output = await job
  assert.deepEqual(Buffer.from(output.rgba), pixels)
  assert.deepEqual([output.device, output.elapsed, output.peakMiB], ['mock', 3, 41])
  const progress = events.filter((e) => e.channel === 'studio:generation-progress')
  assert.deepEqual(
    progress.map((e) => e.data.stage),
    ['checking', 'sampling'],
  )
  assert.ok(progress.every((e) => e.data.id === request.id))
  await assert.rejects(fs.access(generated), { code: 'ENOENT' })
  assert.deepEqual(await fs.readdir(dirname(started.cwd)), [])
  const added = await generationAdopt(png)
  assert.deepEqual(await fs.readFile(join(generated, added.name)), png)
})

test('送入透明图层和参考图时保持通道和顺序，不夹带缓冲区中的其他字节', async (t) => {
  const { open } = await fixture(t)
  const layer = Buffer.alloc(128 * 128 * 4, rgba)
  const view = Buffer.concat([Buffer.from('before'), layer, Buffer.from('after')]).subarray(6, -5)
  const reference = Buffer.alloc(128 * 160 * 4, 156)
  const { started, proc, input } = mockWorker()
  const job = open().handlers.generationRun({
    ...request,
    frames: [
      { width: 128, height: 128, rgba: view },
      { width: 128, height: 160, rgba: reference },
    ],
  })
  await Promise.race([started, job])
  const packet = input()
  const split = packet.indexOf(10)
  assert.deepEqual(JSON.parse(packet.toString('utf8', 0, split)).images, [
    [128, 128],
    [128, 160],
  ])
  assert.deepEqual(packet.subarray(split + 1), Buffer.concat([layer, reference]))
  proc.stdout.write('{"stage":"result","width":128,"height":128,"bytes":65536}\n')
  proc.stdout.write(layer)
  proc.emit('close', 0)
  assert.deepEqual(Buffer.from((await job).rgba), layer)
})

test('只取消匹配的任务，任务期间不能更改默认模型，结束后释放会话目录', async (t) => {
  const { open, base } = await fixture(t)
  const { generationRun, generationModels, generationCancel } = open().handlers
  const { started, proc } = mockWorker()
  const job = generationRun(request)
  await Promise.race([started, job])
  generationCancel('another-job')
  assert.equal(proc.kill.mock.callCount(), 0)
  assert.equal((await generationModels('status')).running, true)
  await assert.rejects(generationModels('prefer', 'standard'), /等待/)
  await assert.rejects(generationRun({ ...request, id: 'second-job' }), /等待/)
  generationCancel(request.id)
  await assert.rejects(job, /已取消/)
  assert.equal(proc.kill.mock.callCount(), 1)
  assert.equal((await generationModels('status')).running, false)
  assert.equal((await generationModels('prefer', 'standard')).variant, 'standard')
  assert.deepEqual(await fs.readdir(join(base, 'generation-temp')), [])
})

test('引擎结束到清理会话之间收到取消，不把迟到的像素交回编辑器', async (t) => {
  const { open } = await fixture(t)
  const { generationRun, generationCancel } = open().handlers
  const { started, proc } = mockWorker()
  const job = generationRun(request)
  await Promise.race([started, job])
  proc.stdout.write('{"stage":"result","width":128,"height":128,"bytes":65536}\n')
  proc.stdout.write(Buffer.alloc(65536))
  proc.emit('close', 0)
  generationCancel(request.id)
  await assert.rejects(job, /已取消/)
})

test('提前取消不会创建进程，显存错误和输出缺损带有可理解的提示', async (t) => {
  const { base } = await temp(t)
  const folder = join(base, 'sessions')
  const run = (signal: AbortSignal) =>
    runWorker({
      ...validateRequest(request),
      runtime: { root: base, python: join(base, 'mock-python'), device: 'nvidia', edition: 'nvidia' },
      script: 'fixture.py',
      folder,
      weights: {},
      signal,
    })
  const prior = spawn.mock.callCount()
  await assert.rejects(run(AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(spawn.mock.callCount(), prior)
  for (const [message, reason] of [
    ['{"stage":"diffusion"}\n{"stage":"error","code":"memory"}\n', /显存不足.*diffusion/],
    ['{"stage":"result","width":128,"height":128,"bytes":65536}\nshort', /提前退出/],
    ['{"stage":"result","width":128,"height":128,"bytes":32}\n', /尺寸/],
    ['not a message\n', /无法识别/],
  ] as const) {
    const { started, proc } = mockWorker()
    const job = run(new AbortController().signal)
    await Promise.race([started, job])
    proc.stdout.write(message)
    proc.emit('close', 0)
    await assert.rejects(job, reason)
    assert.deepEqual(await fs.readdir(folder), [])
  }
})
