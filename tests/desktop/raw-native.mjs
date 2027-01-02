// Opt-in local comparison, accepts read-only RAW paths. No photos, decoded
// frames or benchmark artifacts are written to disk.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { Worker } from 'node:worker_threads'
import { decodeRawLinear } from '../../desktop/raw.cjs'
import { threadCount } from '../../desktop/raw/native.cjs'

async function digest(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

async function run(file, backend, compare = false) {
  const start = performance.now()
  const worker = new Worker(new URL('../../desktop/raw/decode.cjs', import.meta.url), {
    workerData: { file, backend, compare },
  })
  let result
  worker.on('message', (message) => { if (!message.local) result = message })
  const [code] = await once(worker, 'exit')
  const ms = Math.round(performance.now() - start)
  assert.equal(code, 0)
  assert.ok(result?.png, result?.error)
  const png = Buffer.from(result.png)
  const width = png.readUInt32BE(16)
  const height = png.readUInt32BE(20)
  const hash = createHash('sha256').update(png).digest('hex')
  console.log({ backend, compare, ms, width, height, hash })
  return { width, height, hash, camera: result.camera }
}

if (!process.argv[2]) throw Error('Supply one or more local RAW paths')
console.log({ platform: process.platform, arch: process.arch, threads: threadCount(false) })
for (const file of process.argv.slice(2)) {
  const before = await stat(file)
  const source = await digest(file)
  console.log({ source })
  const native = await run(file, 'native')
  const samePatch = await run(file, 'native', true)
  const wasm = await run(file, 'wasm')
  const start = performance.now()
  const { width, height, data, variant, stride, scale } = await decodeRawLinear(file)
  console.log({ linearMs: Math.round(performance.now() - start), variant, scale, bytes: data.byteLength })
  assert.ok(Number.isFinite(scale) && scale >= 1)
  assert.deepEqual(Object.keys(variant).sort(), ['decoder', 'version'])
  assert.equal(stride, width * 6)
  assert.equal(data.byteLength, stride * height)
  assert.deepEqual([width, height], [native.width, native.height])
  assert.equal(await digest(file), source)
  assert.equal((await stat(file)).mtimeMs, before.mtimeMs)
  // Both workers share the same deterministic PNG encoder. Matching the
  // entire file checks pixels and metadata without inflating a second frame.
  assert.deepEqual(samePatch, wasm)
  assert.deepEqual(native, wasm)
}
