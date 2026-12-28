import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { Readable } from 'node:stream'
import { gzipSync } from 'node:zlib'
import test, { type TestContext } from 'node:test'
import { platformTarget, parseNvidia, portableHardware } from '../../desktop/generation/portable.cjs'
import { isolatedEnv, unpackPortable } from '../../desktop/generation/portable-install.cjs'
import { createEngines } from '../../desktop/generation/engines.cjs'
import { shared, unavailable, recommended, supported } from '../../desktop/generation/compatibility.cjs'
import { createGeneration } from '../../desktop/generation/service.cjs'
import { packs } from '../../desktop/generation/engine-catalog.cjs'

const linux = platformTarget('linux', 'x64', '', '2.31')
const apple = platformTarget('darwin', 'arm64', '23.0')
const [cuda, cpu] = linux.rows
const [mac] = apple.rows
const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')

async function workspace(t: TestContext) {
  const base = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'stride-posix-')))
  t.after(() => fs.rm(base, { recursive: true, force: true }))
  return base
}

test('不同平台仅使用对应的固定引擎版本、来源、顺序和摘要', () => {
  assert.equal(platformTarget('win32', 'x64').rows, packs)
  assert.deepEqual([cpu, cuda, mac].map((row) => [row.id, row.parts.length, row.bytes, row.sha256]), [
    ['linux-cpu', 74, 495764905, '6eb97e16f8d370a6a995aa41b33265abac1aee06e53b60bccc85672cbdc2545d'],
    ['linux-cuda', 93, 3311386435, '2a221e4bbe5c87dec1e0779d9ccebf7d88e11b6e1e448da8878f78bf53ed2d97'],
    ['apple-arm64', 74, 287415648, 'fb0808811e9b5f1be1a88e10a75fa62425e7ca031b147034237b319c51d388a1'],
  ])
  const ids = new Set()
  for (const pack of [cpu, cuda, mac]) {
    const names = new Set()
    for (const [index, row] of pack.parts.entries()) {
      assert.match(row.sha256, /^[0-9a-f]{64}$/)
      assert(!ids.has(row.id) && !names.has(row.original.toLowerCase()))
      ids.add(row.id)
      names.add(row.original.toLowerCase())
      const [source] = row.sources
      assert.ok(['github.com', 'codeload.github.com', 'files.pythonhosted.org', 'download-r2.pytorch.org']
        .includes(new URL(source.url).hostname))
      assert.deepEqual(source.redirectHosts, index ? [] : ['release-assets.githubusercontent.com'])
      if (index > 1) assert.match(row.original, /\.whl$/)
    }
    assert.match(pack.parts[0].original, /^cpython-3\.12\.16/)
    assert.equal(pack.parts[1].original, 'ComfyUI-0.50.0.tar.gz')
  }
})

test('平台、系统版本和设备仅作预筛选，保留兼容 CPU 并隔离进程环境', async () => {
  assert.match(platformTarget('linux', 'x64', '', '2.30').block, /glibc/)
  assert.match(platformTarget('linux', 'arm64').block, /架构/)
  assert.match(platformTarget('darwin', 'arm64', '22.0').block, /macOS/)
  assert.match(platformTarget('darwin', 'x64', '24.0').block, /架构/)
  assert(!supported('mps', linux.rows) && !supported('nvidia', apple.rows))
  const silicon = await portableHardware(apple, { ramGiB: 32, vendor: 'intel' })
  assert.equal(recommended(silicon, apple.rows), 'mps')
  assert.equal(shared(silicon, 'mps'), true)
  assert.equal(unavailable(silicon, 'cpu'), '')
  assert.match(unavailable({ ...silicon, ramGiB: 8 }, 'mps'), /内存/)
  assert.equal(parseNvidia('GPU, N/A, 590, 12.0'), undefined)
  const card = parseNvidia('NVIDIA RTX 5070 Ti, 16384, 580.95.05, 12.0\nother, 32768, 690.1, 13.0')
  assert.equal(card.vramGiB, 16)
  assert.equal(recommended(card, linux.rows), 'nvidia')
  assert.equal(recommended({ ...card, driver: '579.9' }, linux.rows), 'cpu')
  assert.match(unavailable({ ...card, capability: 7.0 }, 'nvidia'), /CUDA/)
  const env = isolatedEnv('/private')
  assert.equal(env.HOME, '/private')
  assert.equal(env.HF_HUB_OFFLINE, '1')
  assert.equal(env.PATH, '/usr/bin:/bin')
  for (const name of ['PYTHONPATH', 'LD_PRELOAD', 'PYTORCH_ENABLE_MPS_FALLBACK', 'DYLD_LIBRARY_PATH', 'HF_TOKEN'])
    assert(!(name in env))
})

test('引导程序拒绝损坏的 Python 归档，不调用外部解释器', async (t) => {
  const base = await workspace(t)
  const archive = join(base, 'altered.tar.gz')
  await fs.writeFile(archive, 'fake')
  await assert.rejects(unpackPortable(cpu, [archive], base, undefined, new AbortController().signal, () => {}), /校验/)
  assert.deepEqual(await fs.readdir(join(base, 'runtime')), [])
})

test('即使清单摘要正确，Python 解压仍拒绝越界、非文件和伪造的解释器', async (t) => {
  const base = await workspace(t)
  const archive = join(base, 'test.tar.gz')
  for (const [index, [name, kind]] of [
    ['python/lib/../../../escape', '0'],
    ['python/lib/device', '3'],
    ['python/bin/python3.12', '0'],
  ].entries()) {
    // The bootstrap accepts only a small USTAR subset and never invokes tar.
    const tar = Buffer.alloc(2048)
    tar.write(name)
    tar.write('00000000001', 124)
    tar.write(kind, 156)
    tar.write('!', 512)
    const data = gzipSync(tar)
    await fs.writeFile(archive, data)
    const pack = { ...cpu, parts: [{ bytes: data.length, sha256: sha(data) }] }
    const folder = join(base, 'stage-' + index)
    await fs.mkdir(folder)
    await assert.rejects(
      unpackPortable(pack, [archive], folder, undefined, new AbortController().signal, () => {}),
      index === 2 ? /校验/ : /解压/,
    )
    await assert.rejects(fs.lstat(join(folder, 'escape')), { code: 'ENOENT' })
  }
})

test('多组件下载按剩余量授权，损坏组件单独重试，安装清缓存且替换解释器会阻止启动', async (t) => {
  const base = await workspace(t)
  const data = ['fake python', 'fake core', 'fake wheel']
  const parts = data.map((value, index) => ({ ...cpu.parts[index], bytes: value.length, sha256: sha(value) }))
  const bytes = data.join('').length
  const pack = { ...cpu, bytes, parts, unpacked: 8192, executable: sha(data[0]) }
  const urls = parts.map((row) => row.sources[0].url)
  const fetched: number[] = []
  let corrupt = true
  let extracted = false
  const engine = createEngines({
    base, rows: [pack], notify: () => {},
    transport: async (url: string) => {
      const i = urls.indexOf(url)
      assert.ok(i >= 0)
      fetched.push(i)
      const value = corrupt && i === 1 ? 'fake junk' : data[i]
      return { status: 200, body: Readable.from([Buffer.from(value)]) }
    },
    extract: async (archives: string[], folder: string) => {
      assert.deepEqual(await Promise.all(archives.map((file) => fs.readFile(file, 'utf8'))), data)
      const contents = {
        'ComfyUI/comfyui_version.py': '__version__ = "0.50.0"',
        'ComfyUI/comfy_extras/nodes_qwen.py': 'class TextEncodeQwenImage21(\nclass QwenImage21Cache(',
        'ComfyUI/comfy/ldm/qwen_image21/model.py': 'model',
        'ComfyUI/comfy/sd.py': 'sd',
        'ComfyUI/comfy/quant_ops.py': 'convrot_w4a4',
        'python/bin/python3.12': data[0],
        'python/lib/python3.12/encodings/__init__.py': 'encodings',
        'python/lib/python3.12/site-packages/comfy_kitchen/__init__.py': 'kitchen',
        'python/lib/python3.12/site-packages/torch/__init__.py': 'torch',
        'python/lib/python3.12/site-packages/torch/lib/libtorch_cpu.so': 'cpu',
      }
      for (const [relative, text] of Object.entries(contents)) {
        const file = join(folder, 'runtime', relative)
        await fs.mkdir(dirname(file), { recursive: true })
        await fs.writeFile(file, text)
      }
      extracted = true
    },
  })
  t.after(() => engine.close())
  await engine.scan()
  const install = (size: number) => engine.install('cpu', undefined, { approved: { edition: pack.id, bytes: size } })
  await assert.rejects(install(bytes - 1), /重新确认/)
  assert.deepEqual(fetched, [])
  await assert.rejects(install(bytes))
  assert.equal(extracted, false)
  const [partial] = engine.snapshot('cpu').options
  assert.equal(partial.received, data[0].length)
  assert.deepEqual(fetched, [0, 1])
  await assert.rejects(install(bytes), /重新确认/)
  corrupt = false
  const runtime = await install(bytes - partial.received)
  assert.deepEqual(fetched, [0, 1, 1, 2])
  assert.equal(runtime.device, 'cpu')
  assert.equal(runtime.isolated, true)
  assert.equal(engine.snapshot('cpu').options[0].downloadBytes, 0)
  await fs.writeFile(runtime.python, 'replacement')
  await engine.scan()
  assert.equal(engine.resolve('cpu'), undefined)
  assert(engine.snapshot('cpu').options[0].damaged)
})

// Explicitly opt in using a directory of original locked files. This never
// uses a pre-existing Python or an installed profile, nor downloads weights.
const offline = process.env.IMAGESTRIDE_TEST_POSIX_ENGINE
if (offline) test('从完整清单导入真实 CPU 引擎，运行 INT8 和 INT4 算子检测并重启', async (t) => {
  assert(isAbsolute(offline))
  assert(process.platform === 'linux' || process.platform === 'darwin')
  const base = await workspace(t)
  const stages = new Set<string>()
  const open = () => createGeneration({
    app: { getPath: () => base, isPackaged: false },
    win: {
      isDestroyed: () => false,
      webContents: {
        isDestroyed: () => false,
        send: (_: string, state: { engine?: { job?: { stage: string } } }) => {
          if (state.engine?.job) stages.add(state.engine.job.stage)
        },
      },
    },
    dialog: {
      showOpenDialog: async (_: unknown, options: { properties: string[] }) => {
        assert.deepEqual(options.properties, ['openDirectory'])
        return { filePaths: [offline], canceled: false }
      },
    },
    compact: true,
  })
  const hasCPU = (item: { device: string }) => item.device === 'cpu'
  for (const restart of [false, true]) {
    const service = open()
    try {
      const action = service.handlers.generationModels
      const current = await action('status')
      if (!restart) assert(!current.engine.options.find(hasCPU).installed)
      const result = restart ? current : await action('importEngine', 'cpu')
      const selected = result.engine.options.find(hasCPU)
      assert(selected.installed && selected.checked && !selected.disabled)
      assert(selected.int4 && selected.int8)
      assert.equal(selected.downloadBytes, 0)
      assert.equal(selected.edition, process.platform === 'linux' ? 'linux-cpu' : 'apple-arm64')
    } finally {
      await service.close()
    }
  }
  for (const name of ['checking', 'extracting', 'validating', 'probing']) assert(stages.has(name))
})
