// node tests/desktop/resources-bench.mjs (Node 24, idle host)
// The same harness can be copied to the pre-change tree. It needs no
// originals, model weights, renderer, private profiles or network access.
import assert from 'node:assert/strict'
import { readFileSync, statSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { openLibrary } from '../../desktop/library.cjs'
import { createAssetSession } from '../../src/platform/assets.ts'
import { checkSurface } from '../../src/engine/precision/surface.ts'
import { makeProxy } from '../../src/engine/precision/proxy.ts'
import { blank } from '../../src/core/model.ts'
import { renderCpu } from '../../src/engine/precision/cpu.ts'

function stats(times) {
  times.sort((a, b) => a - b)
  return [0.5, 0.95].map(p => +times[Math.ceil(times.length * p) - 1].toFixed(3))
}

function cpu() {
  const width = 3072, height = 2048
  const data = new Uint16Array(width * height * 3)
  for (let i = 0; i < data.length; i++) data[i] = 541 * i + 11
  const source = { width, height, scale: 2, data }
  const start = performance.now()
  const proxy = makeProxy(source, width)
  const setup = performance.now() - start
  const times = []
  for (let i = 0; i < 11; i++) {
    const t = performance.now()
    checkSurface(proxy)
    times.push(performance.now() - t)
    assert.deepEqual(proxy.data, data)
  }
  const bytes = Object.values(proxy).reduce((n, a) => n + (a?.byteLength || 0), 0)
  console.log({ setup, read: stats(times), bytes })
  const small = makeProxy(source, 960)
  const edit = blank()
  edit.values.smooth = 24
  const cache = {}
  const samples = []
  for (let i = 0; i < 7; i++) {
    const next = { ...edit, values: { ...edit.values, contrast: i * 3 } }
    const start = performance.now()
    const result = renderCpu(small, next, 0, 64, cache)
    samples.push(performance.now() - start)
    assert.ok(result.data[37] > 0)
    if (i === 6) assert.deepEqual(result, renderCpu(small, next, 0, 64))
  }
  console.log({ skinFirst: samples.shift(), skin: stats(samples) })
}

function written() {
  if (process.platform === 'linux') return Number(/\nwrite_bytes: (\d+)/.exec(readFileSync('/proc/self/io', 'utf8'))[1])
  return null
}

function example(i) {
  return {
    id: 'summer-' + i,
    name: 'sample-' + i + '.dng',
    raw: true,
    thumb: 'data:image/png;base64,AAAA',
    edit: {
      values: Object.fromEntries(Array.from({ length: 60 }, (_, k) => ['param' + k, Math.sin(k + i)])),
      points: Array.from({ length: 20 }, (_, k) => [k, Math.sin(k + i)]),
    },
  }
}

async function database(count) {
  const dir = mkdtempSync(join(tmpdir(), 'stride-bench-'))
  const path = join(dir, 'library.db')
  const lib = openLibrary(path, { rawExtensions: [] })
  const conn = new DatabaseSync(path)
  const session = createAssetSession()
  let bytes = 0
  const times = []
  const send = async packet => {
    bytes += Buffer.byteLength(JSON.stringify(packet))
    const start = performance.now()
    const version = packet.deltaV2 ? await lib.saveDelta(packet) : await lib.saveTransfer(packet)
    times.push(performance.now() - start)
    return version
  }
  const save = library => session.save(library, send, lib.saveDelta && send)
  let project = {
    id: 'p', name: '照片', current: 'summer-0', photos: Array.from({ length: count }, (_, i) => example(i)),
  }
  try {
    const presets = []
    const snapshot = () => ({ active: 'p', projects: [project], presets })
    await save(snapshot())
    for (const kind of ['focus', 'grade']) {
      conn.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      const before = written()
      bytes = times.length = 0
      for (let i = 1; i <= 20; i++) {
        if (kind === 'focus') project = { ...project, current: 'summer-' + i }
        else {
          const photos = project.photos.map((p, n) => n === 20
            ? { ...p, edit: { ...p.edit, values: { ...p.edit.values, exposure: i / 10 } } }
            : p)
          project = { ...project, photos }
        }
        await save(snapshot())
      }
      const osBytes = before === null ? null : written() - before
      console.log({ count, kind, logical: bytes, wal: statSync(path + '-wal').size, osBytes, ms: stats(times) })
      assert.deepEqual(lib.load(), snapshot())
    }
  } finally {
    await lib.close()
    conn.close()
    rmSync(dir, { recursive: true, force: true })
  }
}
cpu()
await database(500)
await database(1000)
