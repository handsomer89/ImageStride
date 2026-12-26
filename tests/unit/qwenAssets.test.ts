import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  access,
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import test, { type TestContext } from 'node:test'
import { createAssets } from '../../desktop/generation/assets.cjs'
import { manifest, required } from '../../desktop/generation/catalog.cjs'
import { weightService } from '../../desktop/generation/weights/service.cjs'

type Item = {
  id: string
  name: string
  folder: string
  file: string
  bytes: number
  sha256: string
  sources: { url: string; label: string }[]
}
type Options = { headers: Record<string, string>; signal: AbortSignal; proxy: boolean }
type Handler = (url: string, options: Options) => unknown
type Snapshot = {
  busy: boolean
  canCancel: boolean
  external: string | null
  int4Folder: string | null
  files: Array<{
    id: string
    state: string
    received: number
    error?: string
    origin?: string
    source?: string
    localBytes?: number
    partialBytes?: number
  }>
}
const digest = (b: Buffer) => createHash('sha256').update(b).digest('hex')
const content = (id: string) => Buffer.from('ImageStride · 本地小文件 · ' + id)
const rows: Item[] = manifest.map((item: Item) => {
  const data = content(item.id)
  return {
    ...item,
    bytes: data.length,
    sha256: digest(data),
    sources: [
      { url: item.sources[0].url.split('/resolve/')[0] + '/local/' + item.id, label: '国内' },
      { url: 'https://huggingface.co/local/' + item.id, label: '上游' },
    ],
  }
})
const row = (id: string) => rows.find((r) => r.id === id)!
const state = (snapshot: Snapshot, id: string) => snapshot.files.find((f) => f.id === id)!
const response = (data: Buffer) => ({
  status: 200,
  headers: { 'content-length': String(data.length) },
  body: Readable.from([data]),
})
const noNetwork = () => assert.fail('不应联网')
async function setup(t: TestContext) {
  const root = await realpath(tmpdir())
  const work = await realpath(await mkdtemp(join(root, 'stride-qwen-')))
  const library = join(work, 'comfy', 'models')
  const privateDir = join(work, 'private')
  const stores: ReturnType<typeof weightService>[] = []
  const events: Snapshot[] = []
  const from = (id: string) => join(library, row(id).folder, row(id).file)
  const local = (id: string) => join(privateDir, row(id).file)
  const part = (id: string) => join(privateDir, '.' + row(id).file + '.part')
  const external = async (id: string, bytes = content(id)) => {
    await mkdir(dirname(from(id)), { recursive: true })
    await writeFile(from(id), bytes)
  }
  const addAll = async () => {
    for (const id of required('turbo')) await external(id)
  }
  function make(
    transport: Handler = noNetwork,
    dir: string | null = library,
    notify?: (s: Snapshot) => void,
    runtimeRoot?: () => string,
    int4Folder?: string,
  ) {
    const store = weightService(
      {
        directory: privateDir,
        external: runtimeRoot ? undefined : dir,
        runtimeRoot,
        int4Folder,
        notify: (s: Snapshot) => {
          events.push(s)
          notify?.(s)
        },
        transport,
      },
      rows,
    )
    stores.push(store)
    return store
  }
  t.after(async () => {
    for (const service of stores) await service.close()
    assert.equal(dirname(work), root)
    assert.match(basename(work), /^stride-qwen-[a-z0-9]+$/i)
    assert.equal(await realpath(work), work)
    await rm(work, { recursive: true, force: true })
  })
  return { work, library, privateDir, make, from, local, part, external, addAll, events }
}

test('千问 2.1 默认 INT8，实验版独立匹配 INT4 编码器，各版固定修订并复用 VAE', async () => {
  assert.deepEqual(required(), ['turbo', 'text', 'vae'])
  assert.deepEqual(required('standard'), ['standard', 'text', 'vae'])
  assert.deepEqual(required('turbo4'), ['turbo4', 'text4', 'vae'])
  for (const bad of ['../file', 'text', 'text4', 'vae', 'Turbo', 'https://localhost', null, {}, ['turbo']])
    assert.throws(() => required(bad), /未知/)
  assert.equal(manifest.length, 6)
  const community = new Map([
    [
      'turbo4',
      {
        path: 'Qwen-Image-2.1-Turbo-INT4-ConvRot/resolve/ff3c5cfb09e9c2fb7b6e2049539bc73ed28d7b10',
        file: 'diffusion_models/qwen_image_2.1_turbo_int4_convrot.safetensors',
        bytes: 3666512176,
        sha256: '1ea2e40d3cdac4eb06a05bcd0dbeaf67f131ba01d3ed0519708ca61a6efed29e',
      },
    ],
    [
      'text4',
      {
        path: 'Qwen-Image-2.1-INT4ConvRot-ComfyUI/resolve/24bc7ee4fa04a19a013df8d53f66d22f6e61dc0c',
        file: 'text_encoders/qwen3vl_8b_int4_convrot.safetensors',
        bytes: 6880836952,
        sha256: 'e5487b6943ea47aafdf8a9cf5b26a34d548cdb641d14af1d2e1c1136910cab63',
      },
    ],
  ])
  for (const item of manifest) {
    assert.ok(Number.isSafeInteger(item.bytes))
    assert.ok(item.bytes > 640_000_000)
    const int4 = community.get(item.id)
    if (int4) {
      assert.equal(item.folder + '/' + item.file, int4.file)
      assert.equal(item.bytes, int4.bytes)
      assert.equal(item.sha256, int4.sha256)
      const path = '/toxicdog/' + int4.path + '/' + int4.file
      assert.deepEqual(
        item.sources.map(({ url }: { url: string }) => url),
        ['https://hf-mirror.com' + path, 'https://huggingface.co' + path],
      )
      continue
    }
    if (item.id !== 'vae') {
      assert.ok(item.bytes > 2 ** 32)
      assert.match(item.file, /int8_convrot\.safetensors$/)
    } else assert.match(item.file, /vae_bf16\.safetensors$/)
    assert.match(item.sha256, /^[0-9a-f]{64}$/)
    assert.deepEqual(
      item.sources.map((s: { url: string }) => new URL(s.url).hostname),
      ['www.modelscope.cn', 'hf-mirror.com', 'huggingface.co'],
    )
    for (const source of item.sources) {
      assert.match(source.url, /^https:\/\/[^?#]+\/Comfy-Org\/Qwen-Image-2\.1\/resolve\/[0-9a-f]{40}\//)
      assert.ok(source.url.endsWith('/' + item.folder + '/' + item.file))
    }
  }
  const size = (variant: string) =>
    manifest
      .filter((m: Item) => required(variant).includes(m.id))
      .reduce((n: number, m: Item) => n + m.bytes, 0)
  assert.equal(size('turbo'), 17283095877)
  assert.equal(size('turbo4'), 11222858816)
  assert.equal(
    digest(await readFile(new URL('../../third_party/qwen-image/LICENSE', import.meta.url))),
    '8dc973f024ff95966bea25866efa443fd16776dcb1001e681e3d467ea572b28d',
  )
})

test('选择 ComfyUI 目录、只读硬链接、单次验证与再次使用全程不复制', async (t) => {
  const { addAll, from, work, events, privateDir, library, make } = await setup(t)
  await addAll()
  const hard = join(work, 'original-encoder')
  await link(from('text'), hard)
  const store = make(noNetwork, null)
  const missing = await store.scan()
  assert.ok(missing.files.every((f: { state: string }) => f.state === 'missing'))
  assert.equal(missing.external, null)
  const scan = await store.setExternal(dirname(library))
  assert.equal(scan.external, library)
  assert.equal(state(scan, 'turbo').state, 'available')
  assert.equal(state(scan, 'text').origin, 'external')
  assert.equal(state(scan, 'standard').state, 'missing')
  state(scan, 'turbo').state = 'ready'
  assert.equal(state(store.snapshot(), 'turbo').state, 'available')
  const verified = await store.verify('turbo')
  assert.equal(verified.busy, false)
  assert.equal(verified.canCancel, false)
  for (const { id } of rows)
    assert.equal(state(verified, id).state, required().includes(id) ? 'ready' : 'missing')
  assert.ok(events.some((s) => s.busy && s.canCancel && state(s, 'text').state === 'checking'))
  events.length = 0
  assert.deepEqual(await store.resolve(), {
    diffusion: from('turbo'),
    textEncoder: from('text'),
    vae: from('vae'),
  })
  await store.install('turbo')
  assert.equal(
    events.some((s) => s.files.some((f) => f.state === 'checking' || f.state === 'downloading')),
    false,
  )
  await assert.rejects(access(privateDir))
  assert.deepEqual(await readFile(hard), content('text'))
  assert.equal(state(await store.setExternal(null), 'text').state, 'missing')
  await assert.rejects(store.resolve(), /准备并校验/)
})

test('从 INT8 切换到实验版只续传两份 INT4 组件，不混用编码器也不重复获取 VAE', async (t) => {
  const { addAll, from, make, local, part, privateDir } = await setup(t)
  await addAll()
  await mkdir(privateDir)
  const encoder = content('text4')
  await writeFile(part('text4'), encoder.subarray(0, 9))
  const calls: string[] = []
  const store = make((url, { headers, proxy }) => {
    assert.equal(proxy, false)
    assert.equal(new URL(url).host, 'hf-mirror.com')
    const id = basename(url)
    calls.push(id)
    if (id === 'turbo4') return response(content(id))
    assert.equal(id, 'text4')
    assert.equal(headers.range, 'bytes=9-')
    return {
      status: 206,
      headers: { 'content-range': 'bytes 9-' + (encoder.length - 1) + '/' + encoder.length },
      body: Readable.from([encoder.subarray(9)]),
    }
  })
  await store.verify('turbo')
  const snapshot = await store.verify('turbo4')
  assert.equal(state(snapshot, 'text').state, 'ready')
  assert.equal(state(snapshot, 'text4').state, 'missing')
  assert.equal(state(snapshot, 'text4').received, 9)
  await assert.rejects(store.resolve('turbo4'), /准备并校验/)
  const approved = { turbo4: row('turbo4').bytes, text4: encoder.length - 9 }
  await assert.rejects(store.install('turbo', { approved }), /确认模型下载量/)
  await assert.rejects(store.install('turbo4', { approved: { turbo4: approved.turbo4 } }), /下载量已更新/)
  assert.deepEqual(calls, [])
  await store.install('turbo4', { approved })
  assert.deepEqual(calls, ['turbo4', 'text4'])
  assert.deepEqual(await store.resolve('turbo4'), {
    diffusion: local('turbo4'),
    textEncoder: local('text4'),
    vae: from('vae'),
  })
  await assert.rejects(store.resolve('standard'), /准备并校验/)
  assert.equal((await store.resolve()).textEncoder, from('text'))
  assert.deepEqual(await readFile(local('text4')), encoder)
  assert.deepEqual((await readdir(privateDir)).sort(), [row('turbo4').file, row('text4').file].sort())
})

test('实验版仅复用匹配的 INT4 权重，校验失败不会用 INT8 代替', async (t) => {
  const { make, library, external, from } = await setup(t)
  for (const id of required('turbo4')) await external(id)
  const store = make(noNetwork, null, undefined, () => dirname(library))
  assert.equal((await store.scan()).external, library)
  assert.equal((await store.resolve('turbo4')).textEncoder, from('text4'))
  await assert.rejects(store.resolve('turbo'), /准备并校验/)
  await external('text')
  await external('text4', Buffer.alloc(row('text4').bytes))
  await assert.rejects(store.resolve('turbo4'), /准备并校验/)
  assert.match(state(store.snapshot(), 'text4').error!, /SHA-256/)
})

test('独立扁平目录补齐 INT4，保留主库、VAE 和原有校验结果，重启及解绑均不复制', async (t) => {
  const { addAll, work, library, from, make, privateDir } = await setup(t)
  await addAll()
  const flat = join(work, '独立 INT4 权重')
  await mkdir(flat)
  const file = (id: string) => join(flat, row(id).file)
  for (const id of ['turbo4', 'text4', 'turbo', 'text', 'vae']) await writeFile(file(id), content(id))
  const store = make()
  await store.verify()
  const persisted: (string | null)[] = []
  const save = (next: string | null) => {
    persisted.push(next)
  }
  const linked = await store.setInt4Folder(flat, save)
  assert.equal(linked.external, library)
  assert.equal(linked.int4Folder, flat)
  for (const id of required()) assert.equal(state(linked, id).state, 'ready')
  assert.equal(state(linked, 'turbo4').state, 'available')
  assert.equal(state(linked, 'text4').source, 'INT4 文件夹')
  const expected = { diffusion: file('turbo4'), textEncoder: file('text4'), vae: from('vae') }
  assert.deepEqual(await store.resolve('turbo4'), expected)
  assert.equal((await store.resolve()).diffusion, from('turbo'))
  await store.close()
  const reopened = make(noNetwork, library, undefined, undefined, flat)
  assert.deepEqual(await reopened.resolve('turbo4'), expected)
  assert.equal((await reopened.resolve()).textEncoder, from('text'))
  const removed = await reopened.setInt4Folder(null, save)
  assert.deepEqual(persisted, [flat, null])
  assert.equal(removed.int4Folder, null)
  assert.equal(removed.external, library)
  assert.equal(state(removed, 'turbo4').state, 'missing')
  assert.equal(state(removed, 'vae').state, 'ready')
  assert.equal((await reopened.resolve()).vae, from('vae'))
  await assert.rejects(reopened.resolve('turbo4'), /准备并校验/)
  await assert.rejects(access(privateDir))
  for (const id of ['turbo4', 'text4']) assert.deepEqual(await readFile(file(id)), content(id))
})

test('独立 ComfyUI 目录可只补一份组件，主库解绑后不会从补充目录读取 VAE', async (t) => {
  const { work, library, external, from, make } = await setup(t)
  await external('text4')
  await external('vae')
  const extra = join(work, '补充模型库')
  const nested = (id: string) => join(extra, row(id).folder, row(id).file)
  for (const id of ['turbo4', 'vae']) {
    await mkdir(dirname(nested(id)), { recursive: true })
    await writeFile(nested(id), content(id))
  }
  const store = make()
  await store.setInt4Folder(extra)
  const expected = { diffusion: nested('turbo4'), textEncoder: from('text4'), vae: from('vae') }
  assert.deepEqual(await store.resolve('turbo4'), expected)
  const detached = await store.setExternal(null)
  assert.equal(detached.int4Folder, extra)
  assert.equal(state(detached, 'turbo4').state, 'ready')
  assert.equal(state(detached, 'vae').state, 'missing')
  assert.equal(state(detached, 'text4').state, 'missing')
  await assert.rejects(store.resolve('turbo4'), /准备并校验/)
  await store.setExternal(library)
  assert.deepEqual(await store.resolve('turbo4'), expected)
  await writeFile(nested('turbo4'), Buffer.alloc(row('turbo4').bytes))
  await assert.rejects(store.resolve('turbo4'), /准备并校验/)
  assert.match(state(store.snapshot(), 'turbo4').error!, /SHA-256/)
  await external('turbo4')
  assert.equal((await store.resolve('turbo4')).diffusion, from('turbo4'))
})

test('无效目录或偏好写入失败不影响既有关联，断盘后重新识别，目录失效不会自动下载', async (t) => {
  const { work, library, privateDir, make, addAll } = await setup(t)
  await addAll()
  const flat = join(work, 'int4')
  const other = join(work, 'other')
  const link = join(work, 'linked')
  await mkdir(flat)
  await mkdir(other)
  await symlink(flat, link, 'junction')
  for (const id of ['turbo4', 'text4']) await writeFile(join(flat, row(id).file), content(id))
  await writeFile(join(other, row('vae').file), content('vae'))
  let downloads = 0
  const store = make(() => {
    downloads++
    return { status: 503 }
  })
  await store.setInt4Folder(flat)
  await store.resolve('turbo4')
  const fail = () => {
    throw Error('偏好写入失败')
  }
  await assert.rejects(store.setInt4Folder(undefined), /请选择/)
  await assert.rejects(store.setInt4Folder('../relative'), /本机/)
  await assert.rejects(store.setInt4Folder(privateDir), /下载目录/)
  await assert.rejects(store.setInt4Folder(other), /未找到/)
  await assert.rejects(store.setInt4Folder(link), /真实/)
  await writeFile(join(other, row('text4').file), Buffer.from('short'))
  await assert.rejects(store.setInt4Folder(other), /大小不匹配/)
  await writeFile(join(other, row('text4').file), content('text4'))
  await assert.rejects(store.setInt4Folder(other, fail), /偏好写入失败/)
  await assert.rejects(store.setInt4Folder(null, fail), /偏好写入失败/)
  assert.equal(store.snapshot().int4Folder, flat)
  assert.equal(store.snapshot().external, library)
  const moved = join(work, 'offline')
  await rename(flat, moved)
  const offline = await store.scan()
  assert.equal(offline.int4Folder, flat)
  assert.match(state(offline, 'turbo4').error!, /文件夹不可用/)
  await assert.rejects(store.install('turbo4', { approved: {} }), /下载量已更新/)
  assert.equal(downloads, 0)
  await rename(moved, flat)
  assert.equal((await store.resolve('turbo4')).textEncoder, join(flat, row('text4').file))
  await assert.rejects(access(privateDir))
})

test('打开应用后补齐共享库可重新发现，手动停用后不再自动启用', async (t) => {
  const { addAll, make, library } = await setup(t)
  const store = make()
  assert.equal((await store.scan()).external, null)
  await addAll()
  assert.equal((await store.scan()).external, library)
  assert.equal(state(await store.verify(), 'turbo').state, 'ready')
  await store.setExternal(null)
  assert.equal((await store.scan()).external, null)
  await assert.rejects(store.resolve(), /准备并校验/)
})

test('自动复用当前运行环境的 models 或桌面版共享目录，保留指定和断开的选择', async (t) => {
  const { work, make, library, external } = await setup(t)
  const other = join(work, '另一套 ComfyUI')
  const shared = join(other, 'ComfyUI-Shared', 'models')
  for (const r of rows.filter((item) => item.id !== 'standard')) {
    await external(r.id)
    await mkdir(join(shared, r.folder), { recursive: true })
    await writeFile(join(shared, r.folder, r.file), content(r.id))
  }
  let runtime = dirname(library)
  const store = make(noNetwork, null, undefined, () => runtime)
  assert.equal((await store.scan()).external, library)
  runtime = join(other, 'ComfyUI-Installs', 'ComfyUI', 'ComfyUI')
  assert.equal((await store.scan()).external, shared)
  assert.equal((await store.resolve()).vae, join(shared, row('vae').folder, row('vae').file))
  await store.setExternal(library)
  assert.equal((await store.scan()).external, library)
  await store.setExternal(null)
  assert.equal((await store.scan()).external, null)
})

test('同大小文件校验不符或已有组件消失，需重新确认每项缺口，首次点击不下载', async (t) => {
  const { make, external, from } = await setup(t)
  await external('text', Buffer.alloc(row('text').bytes))
  await external('turbo')
  const calls: string[] = []
  const store = make((url) => {
    const id = basename(url)
    calls.push(id)
    return response(content(id))
  })
  assert.equal(state(await store.scan(), 'text').state, 'available')
  const vae = row('vae').bytes
  const text = row('text').bytes
  const turbo = row('turbo').bytes
  await assert.rejects(store.install('turbo', { approved: { vae } }), /下载量已更新/)
  assert.match(state(store.snapshot(), 'text').error!, /SHA-256/)
  assert.deepEqual(calls, [])
  await unlink(from('turbo'))
  await assert.rejects(store.install('turbo', { approved: { vae, text } }), /下载量已更新/)
  assert.equal(state(store.snapshot(), 'turbo').state, 'missing')
  assert.deepEqual(calls, [])
  const done = await store.install('turbo', { approved: { vae, text, turbo } })
  assert.deepEqual(calls, ['turbo', 'text', 'vae'])
  for (const id of required()) assert.equal(state(done, id).state, 'ready')
})

test('拒绝异常下载量、其他版本的授权和不足的单项字节数', async (t) => {
  const { make } = await setup(t)
  let calls = 0
  const store = make(() => {
    calls++
    return { status: 503 }
  }, null)
  for (const approved of [
    null,
    [],
    true,
    1,
    { standard: 10 },
    { turbo: -1 },
    { text: NaN },
    { vae: 0.1 },
    { turbo: row('turbo').bytes + 1 },
    { text: '50' },
  ])
    await assert.rejects(store.install('turbo', { approved }), /确认模型下载量/)
  await assert.rejects(store.install('turbo', { approved: {} }), /下载量已更新/)
  assert.equal(calls, 0)
})

test('最后一步取消后保留完整暂存文件，重启后只用本地校验即可完成安装', async (t) => {
  const { make, external, library, part, local } = await setup(t)
  await external('turbo')
  await external('text')
  const vae = row('vae').bytes
  let calls = 0
  const store = make(
    () => {
      calls++
      return response(content('vae'))
    },
    library,
    (s) => {
      const f = state(s, 'vae')
      if (s.canCancel && f.state === 'checking' && f.received === vae) store.cancel()
    },
  )
  const interrupted = await store.install('turbo', { approved: { vae } })
  assert.equal(state(interrupted, 'vae').state, 'missing')
  assert.equal(state(interrupted, 'vae').received, vae)
  assert.deepEqual(await readFile(part('vae')), content('vae'))
  await store.close()
  const reopened = make(() => {
    calls++
    return { status: 503 }
  })
  assert.equal(state(await reopened.scan(), 'vae').received, vae)
  assert.equal(state(await reopened.verify(), 'vae').state, 'ready')
  assert.deepEqual(await readFile(local('vae')), content('vae'))
  await assert.rejects(access(part('vae')))
  assert.equal(calls, 1)
})

test('完整暂存文件若损坏，离线校验失败时不自动下载它或其他组件', async (t) => {
  const { make, external, privateDir, part } = await setup(t)
  await external('text')
  await mkdir(privateDir)
  await writeFile(part('turbo'), Buffer.alloc(row('turbo').bytes))
  let calls = 0
  const store = make(() => {
    calls++
    return { status: 503 }
  })
  const after = await store.install('turbo', { approved: { turbo: 0, vae: row('vae').bytes } })
  assert.equal(calls, 0)
  assert.equal(state(after, 'turbo').received, 0)
  assert.match(state(after, 'turbo').error!, /暂存文件/)
  assert.equal(state(after, 'vae').state, 'missing')
  await assert.rejects(access(part('turbo')))
})

test('断点缩短或拼接后的摘要不符时，需确认更新的大小才能从头下载', async (t) => {
  const { make, external, privateDir, part, local } = await setup(t)
  await external('text')
  await external('turbo')
  await mkdir(privateDir)
  const data = content('vae')
  await writeFile(part('vae'), Buffer.alloc(12))
  const requests: string[] = []
  const store = make((_url, { headers }) => {
    requests.push(headers.range ?? 'full')
    if (!headers.range) return response(data)
    return {
      status: 206,
      headers: { 'content-range': 'bytes 8-' + (data.length - 1) + '/' + data.length },
      body: Readable.from([data.subarray(8)]),
    }
  })
  assert.equal(state(await store.verify(), 'vae').received, 12)
  await writeFile(part('vae'), Buffer.alloc(8))
  const install = (vae: number) => store.install('turbo', { approved: { vae } })
  await assert.rejects(install(data.length - 12), /下载量已更新/)
  assert.deepEqual(requests, [])
  assert.equal(state(store.snapshot(), 'vae').received, 8)
  const bad = await install(data.length - 8)
  assert.equal(state(bad, 'vae').state, 'error')
  assert.equal(state(bad, 'vae').received, 0)
  assert.deepEqual(requests, ['bytes=8-'])
  assert.equal(state(await install(data.length), 'vae').state, 'ready')
  assert.deepEqual(requests, ['bytes=8-', 'full'])
  assert.deepEqual(await readFile(local('vae')), data)
})

test('所有下载源忽略 Range 时不接收完整文件，确认完整大小后才允许从头接收', async (t) => {
  const { make, external, privateDir, part, local } = await setup(t)
  await external('text')
  await external('turbo')
  await mkdir(privateDir)
  const data = content('vae')
  await writeFile(part('vae'), data.subarray(0, 7))
  let calls = 0
  let read = 0
  const store = make(() => {
    calls++
    return {
      status: 200,
      headers: { 'content-length': String(data.length) },
      body: Readable.from(
        (async function* () {
          read += data.length
          yield data
        })(),
      ),
    }
  })
  const blocked = await store.install('turbo', { approved: { vae: data.length - 7 } })
  assert.equal(calls, 2)
  assert.equal(read, 0)
  assert.match(state(blocked, 'vae').error!, /重新下载整份/)
  assert.equal(state(await store.scan(), 'vae').received, 0)
  assert.deepEqual(await readFile(part('vae')), data.subarray(0, 7))
  const ready = await store.install('turbo', { approved: { vae: data.length } })
  assert.equal(state(ready, 'vae').state, 'ready')
  assert.equal(read, data.length)
  assert.deepEqual(await readFile(local('vae')), data)
})

test('出错保留有效前缀，换源时跳过不支持断点的响应，只接收剩余字节', async (t) => {
  const { make, external, local } = await setup(t)
  await external('text')
  await external('turbo')
  const data = content('vae')
  const ranges: string[] = []
  let bytes = 0
  async function* deliver(buffer: Buffer) {
    bytes += buffer.length
    yield buffer
  }
  const store = make((_url, { headers }) => {
    ranges.push(headers.range ?? 'full')
    switch (ranges.length) {
      case 1:
        return { status: 200, body: Readable.from(deliver(data.subarray(0, 11))) }
      case 2:
        return { status: 503 }
      case 3:
        return { status: 200, body: Readable.from(deliver(data)) }
      default:
        return {
          status: 206,
          headers: { 'content-range': 'bytes 11-' + (data.length - 1) + '/' + data.length },
          body: Readable.from(deliver(data.subarray(11))),
        }
    }
  })
  const interrupted = await store.install('turbo', { approved: { vae: data.length } })
  assert.equal(state(interrupted, 'vae').state, 'error')
  assert.equal(state(interrupted, 'vae').received, 11)
  const resumed = await store.install('turbo', { approved: { vae: data.length - 11 } })
  assert.equal(state(resumed, 'vae').state, 'ready')
  assert.deepEqual(ranges, ['full', 'bytes=11-', 'bytes=11-', 'bytes=11-'])
  assert.equal(bytes, data.length)
  assert.deepEqual(await readFile(local('vae')), data)
})

test('替换模型或篡改外部同尺寸文件后不能继续推理，私有下载不会改写外部文件', async (t) => {
  const { addAll, make, work, local, from } = await setup(t)
  await addAll()
  const hits: string[] = []
  const store = make((url, { proxy }) => {
    assert.equal(proxy, false)
    hits.push(url)
    return response(content('turbo'))
  })
  await store.resolve('turbo')
  const broken = Buffer.alloc(row('turbo').bytes, 100)
  const replacement = join(work, 'new.safetensors')
  await writeFile(replacement, broken)
  await rename(replacement, from('turbo'))
  await assert.rejects(store.resolve(), /准备并校验/)
  assert.match(state(store.snapshot(), 'turbo').error!, /SHA-256/)
  assert.deepEqual(hits, [])
  const final = await store.install()
  assert.equal(state(final, 'turbo').origin, 'local')
  assert.equal(state(final, 'text').origin, 'external')
  assert.deepEqual(hits, [row('turbo').sources[0].url])
  assert.deepEqual(await readFile(from('turbo')), broken)
  assert.equal((await store.resolve()).diffusion, local('turbo'))
  await unlink(local('turbo'))
  await assert.rejects(store.resolve(), /准备并校验/)
})

test('换用标准版仅下载主权重，先试国内直连，再试上游，断点从剩余字节继续', async (t) => {
  const { addAll, make, privateDir, part, local, from } = await setup(t)
  await addAll()
  await mkdir(privateDir)
  const standard = content('standard')
  await writeFile(part('standard'), standard.subarray(0, 11))
  const calls: string[] = []
  const store = make((url, { headers, proxy }) => {
    calls.push(url)
    assert.equal(proxy, false)
    assert.equal(headers.range, 'bytes=11-')
    if (calls.length === 1) return { status: 503 }
    return {
      status: 206,
      headers: { 'content-range': 'bytes 11-' + (standard.length - 1) + '/' + standard.length },
      body: Readable.from([standard.subarray(11)]),
    }
  })
  assert.equal(state(await store.scan(), 'standard').received, 11)
  const snapshot = await store.install('standard')
  assert.deepEqual(
    calls,
    row('standard').sources.map((s) => s.url),
  )
  assert.equal(state(snapshot, 'standard').state, 'ready')
  assert.equal(state(snapshot, 'turbo').state, 'available')
  assert.deepEqual(await store.resolve('standard'), {
    diffusion: local('standard'),
    textEncoder: from('text'),
    vae: from('vae'),
  })
  assert.deepEqual(await readdir(privateDir), [row('standard').file])
  assert.deepEqual(await readFile(local('standard')), standard)
})

test('代理仅显式开启且直连全部失败后才启用，单项错误不触发其余大文件传输', async (t) => {
  const { make } = await setup(t)
  const calls: boolean[] = []
  const store = make((_url, { proxy }) => {
    calls.push(proxy)
    return { status: 503 }
  }, null)
  assert.equal(state(await store.install(), 'turbo').state, 'error')
  assert.deepEqual(calls, [false, false])
  calls.length = 0
  assert.equal(state(await store.install('turbo', { allowProxy: true }), 'turbo').state, 'error')
  assert.deepEqual(calls, [false, false, true, true])
  assert.equal(state(await store.scan(), 'turbo').state, 'error')
  assert.equal(state(store.snapshot(), 'text').state, 'missing')
})

test('校验中止与下载中止不污染状态，关闭后不接受新请求', async (t) => {
  const { addAll, make, from } = await setup(t)
  await addAll()
  let cancelCheck = true
  let begin!: () => void
  const pending = new Promise<void>((r) => {
    begin = r
  })
  const store = make(
    async () => {
      begin()
      return new Promise(() => {})
    },
    dirname(dirname(from('turbo'))),
    (s) => {
      if (cancelCheck && s.canCancel && state(s, 'turbo').state === 'checking') {
        cancelCheck = false
        store.cancel()
      }
    },
  )
  const verified = await store.verify('turbo')
  assert.equal(verified.busy, false)
  assert.equal(state(verified, 'turbo').state, 'available')
  await store.setExternal(null)
  const job = store.install('turbo')
  await pending
  await assert.rejects(store.resolve(), /模型任务/)
  await assert.rejects(store.setExternal(null), /模型任务/)
  await assert.rejects(store.setInt4Folder(null), /模型任务/)
  await assert.rejects(
    store.remove(
      'turbo',
      'partial',
      () => true,
      () => {},
    ),
    /模型任务/,
  )
  assert.equal(store.cancel().canCancel, false)
  const after = await job
  assert.equal(after.busy, false)
  assert.equal(state(after, 'turbo').state, 'missing')
  await store.close()
  await assert.rejects(store.verify(), /已关闭/)
  await assert.rejects(store.scan(), /已关闭/)
})

test('只接受可信目录和列出的版本，拒绝用目录链接或硬链接作为写入目标', async (t) => {
  const { work, privateDir, local, make, addAll, from, library } = await setup(t)
  await addAll()
  const service = make()
  await assert.rejects(service.install('unknown'), /未知/)
  await assert.rejects(service.setExternal('../models'), /本机/)
  await assert.rejects(service.setExternal(undefined), /模型目录/)
  await assert.rejects(service.setExternal(privateDir), /未找到/)
  if (process.platform === 'win32') await assert.rejects(service.setExternal('\\\\server\\share'), /本机/)
  const linkDir = join(work, 'link')
  await symlink(library, linkDir, 'junction')
  await assert.rejects(service.setExternal(linkDir), /未找到/)
  await service.setExternal(null)
  await mkdir(privateDir)
  await link(from('text'), local('text'))
  const snapshot = await service.scan()
  assert.equal(state(snapshot, 'text').state, 'error')
  assert.deepEqual(await readFile(from('text')), content('text'))
})

test('只清理单独选择的本机完整件或断点，相同组件的外部副本及其他文件保留', async (t) => {
  const { make, addAll, privateDir, local, part, from } = await setup(t)
  await addAll()
  await mkdir(privateDir)
  await writeFile(local('text'), content('text'))
  await writeFile(part('text'), content('text').subarray(0, 6))
  await writeFile(local('vae'), content('vae'))
  await writeFile(part('vae'), content('vae').subarray(0, 3))
  await writeFile(join(privateDir, 'other-file'), 'unrelated')
  const store = make()
  const listed = await store.verify()
  assert.equal(state(listed, 'text').origin, 'external')
  assert.equal(state(listed, 'text').localBytes, row('text').bytes)
  assert.equal(state(listed, 'text').partialBytes, 6)
  let releases = 0
  const release = () => {
    releases++
  }
  const kept = await store.remove('text', 'file', () => false, release)
  assert.deepEqual(kept, listed)
  assert.equal(releases, 0)
  const partial = await store.remove(
    'text',
    'partial',
    (target: object) => {
      assert.deepEqual(target, { id: 'text', name: row('text').name, file: basename(part('text')), bytes: 6 })
      return true
    },
    release,
  )
  assert.equal(state(partial, 'text').partialBytes, undefined)
  assert.equal(state(partial, 'text').localBytes, row('text').bytes)
  await assert.rejects(access(part('text')), { code: 'ENOENT' })
  assert.deepEqual(await readFile(local('text')), content('text'))
  const gone = await store.remove('vae', 'file', () => true, release)
  assert.equal(state(gone, 'vae').localBytes, undefined)
  assert.equal(state(gone, 'vae').partialBytes, 3)
  assert.equal(state(gone, 'vae').origin, 'external')
  assert.equal((await store.resolve()).vae, from('vae'))
  assert.equal(releases, 2)
  await assert.rejects(access(local('vae')), { code: 'ENOENT' })
  assert.deepEqual(await readFile(part('vae')), content('vae').subarray(0, 3))
  assert.deepEqual(await readFile(from('vae')), content('vae'))
  assert.equal(await readFile(join(privateDir, 'other-file'), 'utf8'), 'unrelated')
})

test('删除本机唯一权重后即刻失效，可按同一清单重新安装和校验', async (t) => {
  const { make, local, part, external } = await setup(t)
  await external('text')
  await external('vae')
  const store = make(() => response(content('turbo')))
  const installed = await store.install()
  assert.equal(state(installed, 'turbo').localBytes, row('turbo').bytes)
  await assert.rejects(store.remove('turbo', 'file'), /确认/)
  const result = await store.remove(
    'turbo',
    'file',
    async () => {
      // A new sibling appeared after selection. Never discard it implicitly.
      await writeFile(part('turbo'), Buffer.alloc(0))
      return true
    },
    () => {},
  )
  assert.equal(state(result, 'turbo').state, 'missing')
  assert.equal(state(result, 'turbo').partialBytes, 0)
  await assert.rejects(store.resolve(), /校验/)
  await store.remove(
    'turbo',
    'partial',
    () => true,
    () => {},
  )
  await store.install()
  assert.equal((await store.resolve()).diffusion, local('turbo'))
})

test('外部目录、补充目录、硬链接及同名目录不提供清理操作，未选择组件时拒绝', async (t) => {
  const { make, work, privateDir, addAll, local, part, from } = await setup(t)
  await addAll()
  const extra = join(work, 'read-only')
  await mkdir(extra)
  await mkdir(privateDir)
  await mkdir(local('turbo'))
  await link(from('text'), local('text'))
  await link(from('vae'), part('vae'))
  for (const id of ['turbo4', 'text4']) await writeFile(join(extra, row(id).file), content(id))
  const store = make()
  await store.setInt4Folder(extra)
  const listed = await store.scan()
  const confirm = t.mock.fn(() => true)
  const release = t.mock.fn()
  for (const f of listed.files) {
    assert.equal(f.localBytes, undefined)
    assert.equal(f.partialBytes, undefined)
    await assert.rejects(store.remove(f.id, 'file', confirm, release), /只读/)
    await assert.rejects(store.remove(f.id, 'partial', confirm, release), /只读/)
  }
  for (const id of [undefined, null, {}, ['text'], '', '__proto__', from('turbo')])
    await assert.rejects(store.remove(id, 'file', confirm, release), /有效/)
  await assert.rejects(store.remove('turbo', 'both', confirm, release), /有效/)
  assert.equal(confirm.mock.callCount(), 0)
  assert.equal(release.mock.callCount(), 0)
  for (const id of ['turbo4', 'text4'])
    assert.deepEqual(await readFile(join(extra, row(id).file)), content(id))
  assert.deepEqual(await readFile(local('text')), content('text'))
  assert.deepEqual(await readFile(part('vae')), content('vae'))
})

test('确认时锁定生成、下载和其他清理，未确认前不释放也不修改文件', async (t) => {
  const { make, privateDir, local } = await setup(t)
  await mkdir(privateDir)
  await writeFile(local('turbo'), content('turbo'))
  const store = make(noNetwork, null)
  await store.scan()
  const waiting = Promise.withResolvers<void>()
  const answer = Promise.withResolvers<boolean>()
  const release = t.mock.fn()
  const pending = store.remove(
    'turbo',
    'file',
    () => {
      waiting.resolve()
      return answer.promise
    },
    release,
  )
  await waiting.promise
  assert.equal(store.snapshot().busy, true)
  assert.equal(store.snapshot().canCancel, false)
  await assert.rejects(store.install(), /任务/)
  await assert.rejects(store.resolve(), /任务/)
  await assert.rejects(
    store.remove('turbo', 'file', () => true, release),
    /任务/,
  )
  assert.deepEqual(await readFile(local('turbo')), content('turbo'))
  answer.resolve(false)
  await pending
  assert.equal(release.mock.callCount(), 0)
  assert.equal(store.snapshot().busy, false)
})

test('确认框打开和释放驻留期间替换文件或目录，旧确认不得删除新文件', async (t) => {
  const { make, privateDir, local, work } = await setup(t)
  await mkdir(privateDir)
  const file = local('text')
  await writeFile(file, content('text'))
  const store = make(noNetwork, null)
  await store.scan()
  const release = t.mock.fn()
  const replacement = Buffer.alloc(row('text').bytes, 45)
  await assert.rejects(
    store.remove(
      'text',
      'file',
      async () => {
        await rename(file, join(work, 'original'))
        await writeFile(file, replacement)
        return true
      },
      release,
    ),
    /变化/,
  )
  assert.equal(release.mock.callCount(), 0)
  assert.deepEqual(await readFile(file), replacement)
  await assert.rejects(
    store.remove(
      'text',
      'file',
      () => true,
      async () => {
        const moved = join(work, 'moved')
        await rename(privateDir, moved)
        await symlink(moved, privateDir, 'junction')
      },
    ),
    /变化/,
  )
  assert.equal(state(store.snapshot(), 'text').localBytes, undefined)
  assert.deepEqual(await readFile(file), replacement)
})

test('确认前缓存已被替换，或确认后释放失败，保留当前文件', async (t) => {
  const { make, privateDir, part, work } = await setup(t)
  await mkdir(privateDir)
  const file = part('standard')
  await writeFile(file, 'old')
  const store = make(noNetwork, null)
  await store.scan()
  await rename(file, join(work, 'prior'))
  await writeFile(file, 'new partial')
  const confirm = t.mock.fn(() => true)
  await assert.rejects(
    store.remove('standard', 'partial', confirm, () => {}),
    /变化/,
  )
  assert.equal(confirm.mock.callCount(), 0)
  await assert.rejects(
    store.remove('standard', 'partial', confirm, () => {
      throw Error('释放失败')
    }),
    /释放失败/,
  )
  assert.equal(store.snapshot().busy, false)
  assert.equal(await readFile(file, 'utf8'), 'new partial')
})

if (process.env.IMAGESTRIDE_QWEN_TEST_MODELS) {
  test('显式提供的本机 ComfyUI 目录能通过完整校验，且未写入新缓存', async (t) => {
    const { privateDir } = await setup(t)
    const service = createAssets({
      directory: privateDir,
      external: resolve(process.env.IMAGESTRIDE_QWEN_TEST_MODELS!),
    })
    try {
      const result = await service.resolve('turbo')
      assert.ok(Object.values(result).every((file) => !String(file).startsWith(privateDir)))
      await assert.rejects(access(privateDir))
    } finally {
      await service.close()
    }
  })
}
