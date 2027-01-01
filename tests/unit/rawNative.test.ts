import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Worker } from 'node:worker_threads'
import { PNG } from 'pngjs'
import type { RawLinearFrame } from '../../src/engine/rawLinear.ts'
import * as raw from '../../desktop/raw.cjs'
import { openLibrary } from '../../desktop/library.cjs'
import { nativePath, frameReader, threadCount } from '../../desktop/raw/native.cjs'
import { rawResources, rawTarget } from '../../desktop/raw/target.cjs'
import { makeDng } from '../fixtures/dng.mjs'

const native = { skip: existsSync(nativePath() || '') ? false : 'Run npm run build:raw for native checks' }
async function folder(t: TestContext, base = tmpdir()) {
  await mkdir(base, { recursive: true })
  const dir = await mkdtemp(join(base, 'raw-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

async function workerDecode(file: string, backend: string, fbdd = 0, recover = false, thumbnail = false) {
  const worker = new Worker(new URL('../../desktop/raw/decode.cjs', import.meta.url), {
    workerData: { file, fbdd, recover, thumbnail, backend },
  })
  let result
  worker.on('message', (message) => { if (!message.local) result = message })
  const [code] = await once(worker, 'exit')
  assert.equal(code, 0)
  assert.ok(thumbnail ? result?.preview : result?.png, result?.error)
  return result
}

test('packaging and runtime isolate platform-specific RAW resources and decline unsupported targets', () => {
  for (const [platform, binary, libs] of [
    ['win32', 'imagestride-raw.exe', ['vcomp140.dll']],
    ['linux', 'imagestride-raw', []],
  ] as const) {
    const id = platform + '-x64'
    assert.deepEqual(rawResources(platform, 'x64'), {
      from: '.cache/native-raw/' + id, to: 'native-raw/' + id, filter: [binary, ...libs],
    })
    assert.deepEqual(rawTarget(platform, 'x64'), { id, binary, libraries: libs })
  }
  assert.deepEqual(rawResources('darwin', 'arm64'), {
    from: '.cache/native-raw/darwin-arm64', to: 'native-raw/darwin-arm64',
    filter: ['imagestride-raw', 'libomp.dylib'],
  })
  for (const [os, arch] of [['darwin', 'x64'], ['win32', 'arm64'], ['linux', '../x64']]) {
    assert.equal(rawTarget(os, arch), undefined)
    assert.equal(rawResources(os, arch), undefined)
  }
  const target = rawTarget()
  if (target) assert.ok(nativePath().endsWith(join('.cache', 'native-raw', target.id, target.binary)))
  else assert.equal(nativePath(), undefined)
})

test('native thread budget respects memory pressure and leaves thumbnails single-threaded', () => {
  const gb = 1024 ** 3
  assert.equal(threadCount(false, 12, 9 * gb, 16 * gb), 4)
  assert.equal(threadCount(false, 12, 2 * gb, 16 * gb), 2)
  assert.equal(threadCount(false, 12, gb / 2, 16 * gb), 1)
  assert.equal(threadCount(false, 1, 8 * gb, 16 * gb), 1)
  assert.equal(threadCount(true, 12, 9 * gb, 16 * gb), 1)
})

test('ISR1 accepts split pipe writes but rejects wrong variants, lengths and excessive dimensions', () => {
  const header = Buffer.alloc(192)
  header.write('ISR1l')
  for (const [i, n] of [0x1603, 4, 2, 1, 3, 16, 12, 12].entries()) header.writeUInt32LE(n, 8 + 4 * i)
  function read(buffer: Buffer) {
    const reader = frameReader({ mode: 'l', fbdd: 0, recover: false, threads: 4 })
    reader.write(buffer.subarray(0, 1))
    reader.write(buffer.subarray(1, 195))
    reader.write(buffer.subarray(195))
    return reader.finish()
  }
  const input = Buffer.concat([header, Buffer.alloc(12, 7)])
  const output = read(input)
  assert.equal(output.data.buffer.byteLength, 12)
  assert.deepEqual(output.data, input.subarray(192))
  for (const offset of [0, 4, 5, 6, 7, 8, 12, 16, 20, 24, 28, 32, 36]) {
    const bad = Buffer.from(input)
    bad[offset] = 255
    assert.throws(() => read(bad), /RAW/)
  }
  for (const bad of [input.subarray(0, 63), input.subarray(0, -1), Buffer.concat([input, Buffer.alloc(1)])])
    assert.throws(() => read(bad), /RAW/)
})

test('missing native component falls back for PNG only, never promotes 8-bit data to linear', async (t) => {
  // Independent copy in the workspace resolves the same node_modules without
  // renaming or removing a real helper being used concurrently.
  const dir = await folder(t, join(process.cwd(), '.cache'))
  await cp('desktop/raw', join(dir, 'desktop/raw'), { recursive: true })
  await cp('desktop/raw.cjs', join(dir, 'desktop/raw.cjs'))
  const fallback = createRequire(import.meta.url)(join(dir, 'desktop/raw.cjs'))
  const file = join(dir, 'test.dng')
  await writeFile(file, makeDng())
  const expected = Buffer.from((await workerDecode(file, 'wasm')).png)
  const variant = { decoder: 'libraw-wasm', version: '0.22.1-Release', format: 'png', bits: 8,
    transfer: 'srgb', fbdd: 0, recover: false, fallback: true }
  assert.deepEqual(await fallback.expectedRawVariant(0, false), variant)
  let actual
  const decode = () => fallback.decodeRaw(file, 0, undefined, false, { onVariant: (value: object) => { actual = value } })
  assert.deepEqual(await decode(), expected)
  assert.deepEqual(actual, variant)
  const linear = await fallback.decodeRawLinear(file)
  assert.equal(linear.variant.decoder, 'libraw-wasm')
  assert.equal(linear.transfer, 'linear')
  assert.ok(new Set(new Uint16Array(linear.data)).size > 256)
  if (process.platform === 'linux' && process.arch === 'x64') {
    const location = join(dir, '.cache/native-raw/linux-x64')
    await mkdir(location, { recursive: true })
    await writeFile(join(location, 'imagestride-raw'), '#!/bin/sh\nexit 5\n', { mode: 0o700 })
    assert.equal((await fallback.expectedRawVariant(0, false)).decoder, 'libraw-native')
    actual = undefined
    assert.deepEqual(await decode(), expected)
    assert.deepEqual(actual, variant)
  }
})

test('native and WASM agree on full PNG, all six variants, thumbnails and filtered camera data', native, async (t) => {
  const file = join(await folder(t), '竖拍 高光.dng')
  const source = makeDng(6)
  await writeFile(file, source)
  for (const fbdd of [0, 1, 2]) {
    for (const recover of [false, true]) {
      const { variant: wasm, ...expected } = await workerDecode(file, 'wasm', fbdd, recover)
      const { variant: native, ...result } = await workerDecode(file, 'native', fbdd, recover)
      const png = { format: 'png', bits: 8, transfer: 'srgb', fbdd, recover, fallback: false }
      assert.deepEqual(wasm, { ...png, decoder: 'libraw-wasm', version: '0.22.1-Release' })
      assert.deepEqual(native, { ...png, decoder: 'libraw-native', version: '0.22.3-Release' })
      assert.deepEqual(native, await raw.expectedRawVariant(fbdd, recover))
      if (!Buffer.from(result.png).equals(Buffer.from(expected.png))) {
        const a = PNG.sync.read(Buffer.from(result.png))
        const b = PNG.sync.read(Buffer.from(expected.png))
        assert.deepEqual([a.width, a.height], [b.width, b.height])
        let changed = 0, peak = 0
        for (let i = 0; i < a.data.length; i++) {
          const delta = Math.abs(a.data[i] - b.data[i])
          if (delta) changed++
          peak = Math.max(peak, delta)
        }
        assert.fail(`PNG mismatch fbdd=${fbdd} recover=${recover}: ${changed} channels differ, max delta ${peak}/255`)
      }
      assert.deepEqual(result, expected)
    }
  }
  assert.deepEqual(await workerDecode(file, 'native', 0, false, true), await workerDecode(file, 'wasm', 0, false, true))
  assert.deepEqual(await readFile(file), source)
})

test('authorized RGB16 is linear, transferable, isolated from PNG cache and oriented exactly once', native, async (t) => {
  const dir = await folder(t)
  const library = openLibrary(':memory:', raw)
  t.after(() => library.close())
  const paths = [1, 2, 3, 4, 5, 6, 7, 8].map((i) => join(dir, '方向 ' + i + '.dng'))
  for (const [i, path] of paths.entries()) await writeFile(path, makeDng(i + 1))
  const entries = await library.scan(paths)
  await assert.rejects(library.readRawLinear(paths[0]), /未找到原片/)
  const original: RawLinearFrame = await library.readRawLinear(entries[0].id)
  await assert.rejects(library.read(entries[0].id, 0, false, true), /缓存不可用/)
  assert.equal(library.cameraInfo(entries[0].id)?.bayer, true)
  const { data, ...description } = original
  assert.deepEqual(description, {
    width: 120, height: 80, stride: 720, format: 'rgb16', channels: 3, byteOrder: 'le',
    colorSpace: 'linear-srgb', transfer: 'linear', blackLevel: 0, whiteLevel: 65535,
    orientation: 1, variant: { decoder: 'libraw-native', version: '0.22.3-Release', fbdd: 0, recover: false },
  })
  assert.equal(data.byteLength, 720 * 80)
  const view = new DataView(data)
  assert.ok(new Set(new Uint16Array(data)).size > 256)
  // Synthetic Bayer intensities increase linearly with x. Halfway between
  // two midtone values must remain halfway before any display gamma.
  const green = (x: number) => view.getUint16(40 * 720 + x * 6 + 2, true)
  assert.ok(Math.abs(2 * green(50) - green(20) - green(80)) < 150)
  const positions = [[10, 20], [109, 20], [109, 59], [10, 59], [20, 10], [59, 10], [59, 109], [20, 109]]
  for (let i = 1; i < entries.length; i++) {
    const frame = await library.readRawLinear(entries[i].id)
    assert.deepEqual([frame.width, frame.height], i < 4 ? [120, 80] : [80, 120])
    const [x, y] = positions[i]
    const at = y * frame.stride + x * 6
    assert.deepEqual(frame.data.slice(at, at + 6), data.slice(20 * 720 + 60, 20 * 720 + 66))
  }
  const edited = await library.readRawLinear(entries[0].id, { fbdd: 1, recover: true })
  assert.deepEqual(edited.variant, { ...original.variant, fbdd: 1, recover: true })
  assert.notDeepEqual(edited.data, data)
  assert.equal(structuredClone(data, { transfer: [data] }).byteLength, 720 * 80)
  assert.equal(data.byteLength, 0)
})

test('bad and cancelled requests release the shared queue and keep originals read-only', native, async (t) => {
  const dir = await folder(t)
  const file = join(dir, 'large.dng')
  const bad = join(dir, 'broken.dng')
  const good = join(dir, 'small.dng')
  await writeFile(bad, makeDng().subarray(0, 600))
  await writeFile(good, makeDng())
  await writeFile(file, makeDng(1, 3000, 2000))
  await assert.rejects(raw.decodeRawLinear(bad), /RAW/)
  await assert.rejects(raw.decodeRawLinear(good, { fbdd: -1 }), /去噪/)
  await assert.rejects(raw.decodeRawLinear(good, { recover: 1 }), /高光/)
  const active = new AbortController()
  const queued = new AbortController()
  const first = assert.rejects(raw.decodeRawLinear(file, { signal: active.signal }), { name: 'AbortError' })
  const second = assert.rejects(raw.decodeRaw(good, 0, undefined, false, queued), { name: 'AbortError' })
  queued.abort()
  await second
  await assert.rejects(raw.indexRaw(good, true, queued), { name: 'AbortError' })
  const next = raw.decodeRaw(good)
  await new Promise((resolve) => setTimeout(resolve, 80))
  active.abort()
  await first
  assert.equal((await next).readUInt32BE(16), 120)
  assert.deepEqual(await readFile(good), makeDng())
  // This module's final request emulates will-quit while a full job and
  // thumbnails are still active. The node test runner isolates each file.
  const stopping = [
    assert.rejects(raw.decodeRawLinear(file), { name: 'AbortError' }),
    assert.rejects(raw.indexRaw(file), { name: 'AbortError' }),
    assert.rejects(raw.decodeRaw(good), { name: 'AbortError' }),
  ]
  await new Promise((resolve) => setTimeout(resolve, 40))
  await raw.close()
  await Promise.all(stopping)
  await assert.rejects(raw.decodeRaw(good), { name: 'AbortError' })
})
