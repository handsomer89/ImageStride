// Native CPU smoke by default. Supply --gpu to test DirectML explicitly or
// --compact for the one-session path. Optional --sample verifies a built-in
// training photo. Uses no user images, GUI or network.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRuntime } from '../../desktop/ai/runtime.cjs'
import { validRequest } from '../../desktop/ai/client.cjs'
import { definition } from '../../desktop/models/manifest.cjs'

const args = process.argv.slice(2)
assert.ok(args.every((x) => x === '--gpu' || x === '--compact' || x === '--sample'))
const gpu = args.includes('--gpu')
const compact = args.includes('--compact')
const folder =
  process.env.IMAGESTRIDE_TEST_MODELS || fileURLToPath(new URL('../../.local/models/', import.meta.url))
const width = 832
const height = 520
const pixels = width * height
const rgba = new Uint8ClampedArray(pixels * 4)
const labels = new Uint8Array(pixels)
const left = { x: 0.29, y: 0.49, positive: true }
const right = { x: 0.74, y: 0.61, positive: true }
for (let y = 0, i = 0; y < height; y++) {
  for (let x = 0; x < width; x++, i++) {
    const u = (x - left.x * width) / 138
    const v = (y - left.y * height) / 138
    const light = 1 - 0.18 * ((u + 0.4) ** 2 + (v + 0.5) ** 2)
    if (u * u + v * v < 1) {
      labels[i] = 1
      rgba.set([255 * light, 112 * light, 38 * light, 255], i * 4)
    } else if (Math.abs(x - right.x * width) < 87 && Math.abs(y - right.y * height) < 112) {
      labels[i] = 2
      rgba.set([28, 104, 181, 255], i * 4)
    } else {
      const value = 197 - 29 * (y / height)
      rgba.set([value, value + 12, value + 16, 255], i * 4)
    }
  }
}
const runtime = createRuntime()
async function predict(frame, points, reused) {
  const request = { task: 'object', ...frame, gpu, points }
  assert.ok(validRequest(request, compact))
  const result = await runtime.infer({
    ...request,
    deviceIds: gpu ? [0] : [],
    id: 'sam-decoder',
    location: join(folder, definition('sam-decoder').file),
    encoderLocation: join(folder, definition('sam-encoder').file),
    compact,
  })
  assert.equal(result.mask.length, frame.width * frame.height)
  assert.equal(result.reused, reused)
  assert.equal(
    result.backend,
    gpu ? 'DirectML' : 'CPU',
    JSON.stringify({ backend: result.backend, fallback: result.fallback, ms: result.ms }),
  )
  assert.equal(result.fallback, false)
  return result
}
async function run(points, target, reused) {
  const result = await predict({ width, height, rgba }, points, reused)
  let hit = 0,
    union = 0,
    edge = 0
  for (let i = 0; i < pixels; i++) {
    const actual = result.mask[i] >= 128
    const expected = labels[i] === target
    if (actual && expected) hit++
    if (actual || expected) union++
    if (result.mask[i] > 0 && result.mask[i] < 255) edge++
  }
  const iou = hit / union
  const { backend, ms, fallback, score } = result
  console.log(JSON.stringify({ backend, compact, fallback, ms, reused, target, score, iou, edge }))
  assert.ok(edge > 0 && edge < pixels * 0.05)
  assert.ok(iou > 0.9, 'Selected object differs from the known silhouette')
}
async function sample() {
  const { PNG } = await import('pngjs')
  const source = PNG.sync.read(await readFile(new URL('../../src/assets/summer.png', import.meta.url)))
  const width = source.width / 2
  const height = source.height / 2
  const rgba = new Uint8ClampedArray(width * height * 4)
  const row = source.width * 4
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      for (let c = 0; c < 4; c++) {
        const j = 2 * y * row + x * 8 + c
        const d = source.data
        rgba[i++] = (d[j] + d[j + 4] + d[j + row] + d[j + row + 4]) / 4
      }
  const shirt = { x: 0.54, y: 0.78, positive: true }
  const face = { x: 0.59, y: 0.41, positive: false }
  const hair = { x: 0.4, y: 0.37, positive: false }
  const interior = Array.from({ length: 21 }, (_, i) => ({
    x: 0.47 + (i % 4) * 0.03,
    y: 0.7 + Math.floor(i / 4) * 0.038,
    positive: true,
  }))
  for (const points of [[shirt], [shirt, face, hair], [shirt, face, hair, ...interior]]) {
    const { mask, ms, score, backend, reused } = await predict(
      { width, height, rgba },
      points,
      points.length > 1,
    )
    const at = ({ x, y }) => mask[Math.floor(y * height) * width + Math.floor(x * width)]
    const area = mask.reduce((s, v) => s + v, 0) / (255 * width * height)
    console.log(
      JSON.stringify({
        sample: 'summer',
        points: points.length,
        backend,
        compact,
        ms,
        reused,
        score,
        area,
        shirt: at(shirt),
        face: at(face),
        hair: at(hair),
      }),
    )
    assert.ok(at(shirt) >= 128 && at({ x: 0.84, y: 0.84 }) < 128 && at({ x: 0.15, y: 0.15 }) < 128)
    if (points.length > 1) {
      assert.ok(at(face) < 128 && at(hair) < 128)
      assert.ok(area > 0.05 && area < 0.25)
    }
  }
}
try {
  await run([left], 1, false)
  await run([left, { ...right, positive: false }], 1, true)
  await run([right, { ...left, positive: false }], 2, true)
  if (args.includes('--sample')) await sample()
} finally {
  await runtime.clear()
}
