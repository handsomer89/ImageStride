import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { unzipSync } from 'fflate'

const require = createRequire(import.meta.url)
const { safeFields, parseLine, errorCode, gpu, system } = require('../../desktop/diagnostics/schema.cjs')
const { definition } = require('../../desktop/models/manifest.cjs')
const secret = 'STRIDE_PRIVATE_FIXTURE'
const personal = {
  path: 'C:\\Users\\' + secret + '\\portrait.DNG',
  stack: 'Error at /home/' + secret + '/album.json:1',
  url: 'https://example.invalid/?token=' + secret,
  prompt: '照片 ' + secret,
  project: { title: secret, thumbnail: 'data:image/png;base64,' + secret },
  auth: 'Bearer ' + secret,
}
const line = (at: number) => JSON.stringify({ at, event: 'raw.failed', level: 'error', repeat: 1, code: 'EIO' })

test('诊断字段只保留可识别值和清单版本，异常消息、路径、凭据及像素不进入日志', () => {
  const revision = definition('denoise').sha256.slice(0, 12)
  assert.deepEqual(safeFields({
    ...personal, model: 'denoise', modelVersion: secret, rgba: new Uint8Array(16), format: 'rw2',
    backend: 'DirectML', task: 'denoise', ms: 11.9, compact: true, linear: false, fbdd: 2,
    version: '0.22.3-Release', fallback: false,
  }), {
    model: 'denoise', modelVersion: revision, format: 'rw2', backend: 'DirectML', task: 'denoise',
    ms: 12, compact: true, linear: false, fbdd: 2, version: '0.22.3-Release', fallback: false,
  })
  assert.deepEqual(safeFields({
    ...personal, model: personal.path, code: personal.stack, format: personal.path, task: personal.prompt,
    backend: personal.auth, vendor: personal.url, gpu: 'RTX 4090 ' + secret, profile: secret, reason: secret,
    os: '6.2.1-' + secret, cpu: 'Intel ' + secret, version: '1.0.0/' + secret, driver: '1.2.3.4/' + secret,
    electron: secret, platform: secret, arch: secret, fallback: 'true', compact: 1, cancelled: secret,
    count: -1, threads: 0, fbdd: 3, ms: Infinity, megapixels: NaN, ramGiB: 1e20, exitCode: 2 ** 32,
  }), {})
  assert.equal(errorCode(Object.assign(Error(secret), { code: 'EACCES' })), 'EACCES')
  assert.equal(errorCode(new TypeError(personal.path)), 'TypeError')
  assert.equal(errorCode({ message: secret, code: personal.path, name: personal.stack }), 'unknown')
  assert.equal(errorCode({ get name() { throw Error(secret) } }), 'unknown')
})

test('错误对象与诊断字段的动态属性只能使用通过白名单的那次读取值', () => {
  // Third-party exceptions can expose code/name via accessors rather than data properties.
  const changing = (value: unknown) => {
    let first = true
    return () => {
      if (!first) return personal.path
      first = false
      return value
    }
  }
  const input = Object.defineProperties({}, {
    model: { get: changing('yunet') },
    code: { get: changing('EACCES') },
    fallback: { get: changing(true) },
  })
  const exception = Object.defineProperty({}, 'code', { get: changing('EACCES') })
  const named = Object.defineProperty({}, 'name', { get: changing('TypeError') })
  const card = Object.defineProperties({}, {
    gpu: { get: changing('Graphics RTX 4080') },
    driver: { get: changing('001f0000000f1442') },
  })
  assert.equal(errorCode(named), 'TypeError')
  assert.deepEqual(safeFields(gpu(card)), { gpu: 'RTX 4080', driver: '31.0.15.5186' })
  assert.deepEqual({ fields: safeFields(input), code: errorCode(exception) }, {
    fields: { model: 'yunet', modelVersion: definition('yunet').sha256.slice(0, 12), code: 'EACCES', fallback: true },
    code: 'EACCES',
  })
})

test('读取日志时拒绝附加字段、重名键、伪造等级和模型版本、异常时间与超长文本', () => {
  const original = line(100)
  const row = JSON.parse(original)
  assert.deepEqual(parseLine(original), row)
  const model = safeFields({ model: 'yunet', code: 'EIO' })
  const good = JSON.stringify({ at: 100, event: 'model.failed', level: 'error', repeat: 1,
    ...model })
  assert.deepEqual(parseLine(good), JSON.parse(good))
  for (const malformed of [
    'null', '{}', original.slice(0, -1), original + secret, original + ' ', original + ' '.repeat(1024),
    original.replace('"code"', '"code":"' + secret + '","code"'),
    JSON.stringify({ ...row, ...personal }), JSON.stringify({ ...row, event: personal.path }),
    JSON.stringify({ ...row, level: 'fatal' }), JSON.stringify({ ...row, at: -1 }),
    JSON.stringify({ ...row, repeat: 1.5 }), JSON.stringify({ ...row, repeat: 0 }),
    JSON.stringify({ ...row, code: personal.auth }), good.replace(model.modelVersion, 'ffffffffffff'),
  ]) assert.equal(parseLine(malformed), undefined)
})

test('设备摘要仅保留跨平台 CPU、GPU、驱动和系统版本中可识别的部分', (t) => {
  const os = require('node:os')
  let model = ''
  t.mock.method(os, 'cpus', () => [{ model }, { model }])
  t.mock.method(os, 'release', () => '6.12.0-' + secret)
  t.mock.method(os, 'totalmem', () => 15.94 * 2 ** 30)
  for (const [raw, cpu, platform, arch] of [
    ['Intel Core i7-13700H Processor', 'i7-13700H', 'win32', 'x64'],
    ['AMD Ryzen 7 7800X3D 8-Core', 'Ryzen 7 7800X3D', 'linux', 'x64'],
    ['Apple M3 Pro', 'M3', 'darwin', 'arm64'],
    ['Unknown hardware', 'other', 'other', 'other'],
  ]) {
    model = raw + ' ' + personal.path
    const summary = safeFields({ ...system('1.2.3', true, 'compact'), platform, arch })
    assert.deepEqual(summary, {
      version: '1.2.3', platform, arch, cpu, os: '6.12.0', threads: 2, ramGiB: 16,
      profile: 'compact', compact: true,
      ...(process.versions.electron ? { electron: process.versions.electron } : {}),
    })
  }
  for (const [vendor, name] of [['nvidia', 'RTX 4090 Ti'], ['intel', 'Arc B580'], ['amd', 'RX 7900 XTX']]) {
    const card = gpu({
      vendor, gpu: vendor + ' ' + name + ' ' + secret, driver: '001f0000000f1442',
      vramGiB: 11.91, deviceId: 3, key: secret, serial: secret,
    })
    assert.deepEqual(safeFields(card), { vendor, gpu: name, driver: '31.0.15.5186', vramGiB: 12 })
  }
  assert.deepEqual(safeFields(gpu({ vendor: secret, gpu: personal.path, driver: secret, vramGiB: NaN })), {})
})

// Each test owns an isolated events singleton. No actual dialog, account, web
// request, file manager or browser is needed for local viewing and export.
async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'stride-report-'))
  const profile = join(dir, secret)
  const downloads = join(dir, 'Downloads')
  const destination = join(dir, '另存 到这里')
  await mkdir(profile)
  await mkdir(destination)
  const paths = ['events', 'bridge'].map((name) => require.resolve('../../desktop/diagnostics/' + name + '.cjs'))
  const previous = paths.map((path) => require.cache[path])
  for (const path of paths) delete require.cache[path]
  const events = require(paths[0])
  const { diagnosticsBridge, rendererEvent } = require(paths[1])
  t.after(async () => {
    await events.close()
    for (const [i, path] of paths.entries()) {
      if (previous[i]) require.cache[path] = previous[i]
      else delete require.cache[path]
    }
    await rm(dir, { recursive: true, force: true })
  })
  const offline = t.mock.fn(() => { throw Error('offline') })
  t.mock.method(globalThis, 'fetch', offline)
  for (const module of ['node:http', 'node:https']) t.mock.method(require(module), 'request', offline)
  t.after(() => assert.equal(offline.mock.callCount(), 0))
  const app = { getPath(key: string) { assert.equal(key, 'downloads'); return downloads } }
  const win = {}
  const save = { canceled: false, filePath: join(destination, '本机诊断') }
  const dialog = { showSaveDialog: t.mock.fn(async (_win: object, _options: { defaultPath: string }) => save) }
  const shell = {
    openExternal: t.mock.fn(async (_url: string) => {}),
    showItemInFolder: t.mock.fn((_file: string) => {}),
  }
  const bridge = diagnosticsBridge({ app, win, dialog, shell })
  return { profile, downloads, destination, events, rendererEvent, bridge, shell, dialog, save, win }
}

test('离线查看和另存 ZIP 仅包含脱敏事件、设备摘要及复现说明，篡改记录和个人文件被排除', async (t) => {
  const { profile, downloads, events, rendererEvent, bridge, shell, dialog, save, win } = await fixture(t)
  const root = join(profile, 'diagnostics')
  await mkdir(root)
  const history = Array.from({ length: 105 }, (_, i) => line(i))
  const forged = [JSON.stringify({ ...JSON.parse(line(106)), ...personal }), personal.path]
  await writeFile(join(root, 'events-0.jsonl'), [...history, ...forged, ''].join('\n'))
  await writeFile(join(root, 'private.txt'), secret)
  await writeFile(join(profile, 'library.sqlite3'), secret)
  events.start({ dir: profile, version: '1.2.3', profile: 'auto', compact: false })
  events.adapters([{ gpu: 'NVIDIA RTX 4090 ' + secret, vendor: 'nvidia', key: secret, vramGiB: 24 }])
  rendererEvent('main.crash', { code: 'EIO' })
  rendererEvent(secret, personal)
  rendererEvent('renderer.error', null)
  rendererEvent('precision.output', {
    ...personal, backend: 'WebGPU', code: personal.path, model: secret, format: 'dng', noise: 'neural',
    ms: 34, count: 2, version: '9.9.9', cpu: 'Intel', driver: '1.2.3.4', exitCode: 7, threads: 32,
  })
  const view = await bridge('view')
  assert.equal(view.degraded, true)
  assert.equal(view.events.length, 100)
  assert.ok(!JSON.stringify(view).includes(secret))
  const last = JSON.parse(view.events.at(-1))
  assert.deepEqual(last, {
    at: last.at, event: 'precision.output', level: 'info', repeat: 1,
    backend: 'WebGPU', format: 'dng', noise: 'neural', ms: 34, count: 2,
  })
  assert.equal((await bridge('export')).result, 'saved')
  const [parent, options] = dialog.showSaveDialog.mock.calls[0].arguments
  assert.equal(parent, win)
  assert.equal(dirname(options.defaultPath), downloads)
  assert.match(basename(options.defaultPath), /^ImageStride-diagnostics-[0-9TZ-]+\.zip$/)
  const path = save.filePath + '.zip'
  assert.deepEqual(shell.showItemInFolder.mock.calls[0].arguments, [path])
  assert.equal(shell.openExternal.mock.callCount(), 0)
  if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o077, 0)
  const bytes = await readFile(path)
  const files = unzipSync(bytes)
  assert.deepEqual(Object.keys(files).sort(), ['README.txt', 'events.jsonl', 'system.txt'])
  const read = (name: string) => new TextDecoder('utf-8', { fatal: true }).decode(files[name])
  for (const name of Object.keys(files)) {
    assert.ok(!read(name).includes(secret))
    assert.ok(!read(name).includes(profile))
  }
  const lines = read('events.jsonl').trimEnd().split('\n')
  assert.deepEqual(lines.slice(0, history.length), history)
  assert.deepEqual(lines.slice(-100), view.events)
  assert.ok(lines.every((value) => parseLine(value)))
  assert.deepEqual(lines.slice(history.length).map((entry) => JSON.parse(entry).event),
    ['app.start', 'system.gpu', 'precision.output'])
  assert.deepEqual(read('system.txt').trimEnd().split('\n'), view.summary)
  assert.match(read('system.txt'), /ImageStride 1\.2\.3/)
  assert.match(read('system.txt'), /RTX 4090/)
  assert.match(read('README.txt'), /复现说明/)
  assert.match(read('README.txt'), /GitHub Issues are public/)
  await bridge('clear')
  assert.deepEqual((await bridge('view')).events, [])
  assert.deepEqual(await readFile(path), bytes)
  assert.equal(await readFile(join(root, 'private.txt'), 'utf8'), secret)
})

test('操作限制在固定 Issues 地址，离线打开失败不泄露异常，取消对话框不会留文件', async (t) => {
  const { bridge, shell, dialog, destination, save } = await fixture(t)
  assert.equal((await bridge()).degraded, true)
  save.canceled = true
  assert.equal((await bridge('export')).result, 'canceled')
  save.canceled = false
  save.filePath = ''
  assert.equal((await bridge('export')).result, 'canceled')
  assert.deepEqual(await readdir(destination), [])
  assert.equal(shell.showItemInFolder.mock.callCount(), 0)
  assert.equal(dialog.showSaveDialog.mock.callCount(), 2)
  for (const action of [personal.url, { action: 'issues', url: personal.url }, 'upload', 'login'])
    assert.equal((await bridge(action)).result, 'failed')
  assert.equal(shell.openExternal.mock.callCount(), 0)
  shell.openExternal.mock.mockImplementationOnce(async () => { throw Error(personal.path) })
  const failed = await bridge('issues', personal.url)
  assert.equal(failed.result, 'failed')
  assert.ok(!JSON.stringify(failed).includes(secret))
  assert.equal((await bridge('issues')).result, undefined)
  const url = 'https://github.com/handsomer89/ImageStride/issues'
  assert.deepEqual(shell.openExternal.mock.calls.map((call) => call.arguments), [[url], [url]])
})

test('导出拒绝覆盖和并发另存，写入失败清理残件，重试直接使用所选 ZIP 后缀', async (t) => {
  const { bridge, events, profile, shell, dialog, destination, save } = await fixture(t)
  events.start({ dir: profile, version: '1.2.3' })
  save.filePath = join(destination, '保持原样.ZIP')
  await writeFile(save.filePath, secret)
  assert.equal((await bridge('export')).result, 'failed')
  assert.equal(await readFile(save.filePath, 'utf8'), secret)
  const gate = Promise.withResolvers<typeof save>()
  dialog.showSaveDialog.mock.mockImplementationOnce(() => gate.promise)
  const waiting = bridge('export')
  assert.equal((await bridge('export')).result, 'failed')
  assert.equal((await bridge('issues')).result, 'failed')
  assert.equal(shell.openExternal.mock.callCount(), 0)
  gate.resolve({ canceled: true, filePath: '' })
  assert.equal((await waiting).result, 'canceled')
  const fs = require('node:fs/promises')
  const open = fs.open
  save.filePath = join(destination, '失败重试.ZIP')
  const fault = t.mock.method(fs, 'open', async (target: string, ...args: unknown[]) => {
    const handle = await open(target, ...args)
    if (target !== save.filePath) return handle
    return {
      close: () => handle.close(),
      async writeFile() {
        await handle.writeFile('partial')
        throw Object.assign(Error(personal.path), { code: 'ENOSPC' })
      },
    }
  })
  const failed = await bridge('export')
  assert.equal(failed.result, 'failed')
  assert.ok(!JSON.stringify(failed).includes(secret))
  fault.mock.restore()
  assert.deepEqual(await readdir(destination), ['保持原样.ZIP'])
  assert.equal(shell.showItemInFolder.mock.callCount(), 0)
  assert.equal((await bridge('export')).result, 'saved')
  assert.ok(unzipSync(await readFile(save.filePath))['events.jsonl'])
  assert.deepEqual(shell.showItemInFolder.mock.calls[0].arguments, [save.filePath])
})

test('接近轮换上限时导出完整四份日志，预览仍只取最近一百条', async (t) => {
  const { profile, events, bridge, save } = await fixture(t)
  const root = join(profile, 'diagnostics')
  const { fileLimit } = require('../../desktop/diagnostics/storage.cjs')
  await mkdir(root)
  let rows = 0
  for (let i = 0; i < 4; i++) {
    const row = line(1_800_000_000_000 - i) + '\n'
    const n = Math.floor(fileLimit / row.length)
    rows += n
    await writeFile(join(root, 'events-' + i + '.jsonl'), row.repeat(n))
  }
  events.start({ dir: profile, version: '1.2.3', profile: 'compact', compact: true })
  assert.equal((await bridge('view')).events.length, 100)
  const result = await bridge('export')
  assert.equal(result.result, 'saved')
  assert.equal(result.degraded, false)
  const data = Buffer.from(unzipSync(await readFile(save.filePath + '.zip'))['events.jsonl']).toString()
  assert.equal(data.trimEnd().split('\n').length, rows + 1)
  assert.ok(data.startsWith(line(1_799_999_999_997)))
  assert.equal(JSON.parse(data.trimEnd().split('\n').at(-1)!).event, 'app.start')
})
