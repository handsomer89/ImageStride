// Camera-sized fixtures, written in strips. Never allocate a full RGB frame.
import assert from 'node:assert/strict'
import { createWriteStream } from 'node:fs'
import { open } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { createDeflate, createInflate, crc32 } from 'node:zlib'
import { makeDng } from './dng.mjs'

export const sizes = {
  24: { width: 6040, height: 4032 },
  45: { width: 8256, height: 5504 },
}
export const selection = { rx: 17, ry: 21, ev: 0.7 }
const signature = Buffer.from('89504e470d0a1a0a', 'hex')
const edge = 96
const grey = 96

// Both Bayer sites in a 2x2 cell receive the same level. The lossless RGB
// chart uses one-pixel lines, including the partial tile beyond column 8191.
export function targets({ width, height, input }) {
  const step = input === 'dng' ? 2 : 1
  const probes = []
  for (const x of [32, 2048 - edge / 2, 4096 - edge / 2, width - 112]) {
    probes.push({ x, y: 32, axis: 'x', step })
    probes.push({ x, y: height - 112, axis: 'y', step })
  }
  probes.push({ x: width - 112, y: 2048 - edge / 2, axis: 'both', step })
  return probes
}

function bright(x, y, probe) {
  const u = probe.axis === 'y' ? 0 : Math.floor(x / probe.step)
  const v = probe.axis === 'x' ? 0 : Math.floor(y / probe.step)
  return (u ^ v) & 1
}

function pattern(chart) {
  const { width, height } = chart
  const probes = targets(chart)
  return (row, y) => {
    row.fill(grey)
    // The optional real-model pass measures sensor noise across successive
    // packet boundaries, well away from the radial exposure adjustment.
    if (chart.noise) {
      let seed = Math.imul(y + 23, 0x2c1b3c6d)
      const left = Math.floor(width / 5)
      for (let x = left; x < left + 128; x++) {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
        row[x] += (seed >>> 26) - 32
      }
    }
    // Occupy >1% of the sensor with a white reference for LibRaw metering.
    if (y >= height / 8 && y < height / 4) row.fill(220, Math.round(width / 16), Math.round((3 * width) / 16))
    for (const p of probes) {
      if (y < p.y || y >= p.y + edge) continue
      for (let u = 0; u < edge; u++) row[p.x + u] = bright(u, y - p.y, p) ? 204 : 24
    }
    // Asymmetric outermost columns expose flips and off-by-one crops.
    row[0] = 62 + (y & 15)
    row[width - 1] = 133 + (y & 31)
  }
}

// Use the existing Bayer fixture's IFD and calibration. Only replace the
// strip geometry. There is no preview JPEG or thumbnail in this file.
function dngHeader({ width, height }) {
  const template = makeDng()
  const tags = new Map()
  for (let i = 0; i < template.readUInt16LE(8); i++) {
    const entry = 10 + 12 * i
    tags.set(template.readUInt16LE(entry), entry + 8)
  }
  const offset = template.readUInt32LE(tags.get(273))
  for (const [tag, value] of [
    [256, width],
    [257, height],
    [278, height],
    [279, width * height * 2],
  ]) {
    assert.equal(template.readUInt16LE(tags.get(tag) - 6), 4)
    template.writeUInt32LE(value, tags.get(tag))
  }
  return template.subarray(0, offset)
}

function* strips(chart) {
  const { width, height, input } = chart
  const raw = input === 'dng'
  const stride = raw ? width * 2 : width * 3 + 1
  const row = Buffer.alloc(width)
  const draw = pattern(chart)
  if (raw) yield dngHeader(chart)
  for (let y = 0; y < height; ) {
    const lines = Math.min(8, height - y)
    const strip = Buffer.allocUnsafe(stride * lines)
    for (let k = 0, i = 0; k < lines; k++, y++) {
      draw(row, y)
      if (!raw) strip[i++] = 0
      for (let x = 0; x < width; x++) {
        const level = row[x]
        if (raw) {
          const sample = 64 + Math.round(level * level * 0.3)
          strip[i++] = sample
          strip[i++] = sample >> 8
        } else {
          // Include colour detail as well as luminance in the exterior.
          strip[i++] = level
          strip[i++] = level + (x === 0 ? 30 : 0)
          strip[i++] = level + (x === width - 1 ? 27 : 0)
        }
      }
    }
    yield strip
  }
}

function chunk(kind, data) {
  const bytes = Buffer.alloc(12 + data.length)
  bytes.writeUInt32BE(data.length)
  bytes.write(kind, 4, 'ascii')
  data.copy(bytes, 8)
  bytes.writeUInt32BE(crc32(bytes.subarray(4, 8 + data.length)), 8 + data.length)
  return bytes
}

export async function writeChart(file, chart) {
  const output = createWriteStream(file, { flags: 'wx' })
  if (chart.input === 'dng') return pipeline(strips(chart), output)
  async function* frame(compressed) {
    const header = Buffer.alloc(13)
    header.writeUInt32BE(chart.width)
    header.writeUInt32BE(chart.height, 4)
    header[8] = 8
    header[9] = 2 // 8-bit RGB
    yield signature
    yield chunk('IHDR', header)
    for await (const bytes of compressed) yield chunk('IDAT', bytes)
    yield chunk('IEND', Buffer.alloc(0))
  }
  return pipeline(strips(chart), createDeflate({ level: 2 }), frame, output)
}

// Chromium writes either RGB or RGBA using adaptive PNG filters. Read and
// validate IDAT incrementally. pngjs.sync would retain multiple 182 MB frames.
async function* compressed(file, info) {
  const fd = await open(file, 'r')
  async function read(length) {
    const bytes = Buffer.allocUnsafe(length)
    for (let i = 0; i < length; ) {
      const { bytesRead } = await fd.read(bytes, i, length - i, null)
      assert.ok(bytesRead, 'PNG 文件提前结束')
      i += bytesRead
    }
    return bytes
  }
  try {
    assert.ok((await read(8)).equals(signature), '导出结果不是 PNG')
    for (;;) {
      const head = await read(8)
      const kind = head.toString('ascii', 4)
      let length = head.readUInt32BE(),
        crc = crc32(head.subarray(4))
      if (kind === 'IHDR') assert.equal(length, 13)
      if (kind === 'IEND') assert.equal(length, 0)
      while (length > 0) {
        const bytes = await read(Math.min(length, 65536))
        crc = crc32(bytes, crc)
        length -= bytes.length
        if (kind === 'IHDR') {
          assert.equal(bytes.readUInt32BE(), info.width)
          assert.equal(bytes.readUInt32BE(4), info.height)
          assert.equal(bytes[8], 8)
          assert.ok(bytes[9] === 2 || bytes[9] === 6, '需要 RGB 或 RGBA 成片')
          assert.deepEqual([...bytes.subarray(10)], [0, 0, 0])
          info.channels = bytes[9] === 2 ? 3 : 4
        }
        if (kind === 'IDAT') {
          assert.ok(info.channels)
          yield bytes
        }
      }
      assert.equal((await read(4)).readUInt32BE(), crc, kind + ' 校验失败')
      if (kind === 'IEND') return
    }
  } finally {
    await fd.close()
  }
}

function unfilter(row, above, step) {
  const mode = row[0]
  assert.ok(mode <= 4)
  if (!mode) return
  for (let i = 1; i < row.length; i++) {
    const a = i > step ? row[i - step] : 0,
      b = above[i]
    if (mode === 1) row[i] += a
    else if (mode === 2) row[i] += b
    else if (mode === 3) row[i] += (a + b) >> 1
    else {
      const c = i > step ? above[i - step] : 0
      const x = Math.abs(b - c),
        y = Math.abs(a - c),
        z = Math.abs(a + b - 2 * c)
      row[i] += x <= y && x <= z ? a : y <= z ? b : c
    }
  }
}

export async function scanPng(file, chart, inspect) {
  const info = { ...chart }
  await pipeline(compressed(file, info), createInflate({ chunkSize: 65536 }), async (data) => {
    let row,
      previous,
      used = 0,
      y = 0
    for await (const bytes of data) {
      row ??= Buffer.alloc(info.width * info.channels + 1)
      previous ??= Buffer.alloc(row.length)
      for (let i = 0; i < bytes.length; ) {
        const n = bytes.copy(row, used, i, i + row.length - used)
        used += n
        i += n
        if (used !== row.length) continue
        assert.ok(y < info.height)
        unfilter(row, previous, info.channels)
        inspect(row.subarray(1), y++, info.channels)
        const old = previous
        previous = row
        row = old
        used = 0
      }
    }
    assert.equal(used, 0)
    assert.equal(y, info.height)
  })
}

// Measure each pattern in its original phase. An interpolated preview can
// retain overall contrast, but cannot reproduce alternately bright columns.
export function probes(chart) {
  const { width, height } = chart
  return [
    ...targets(chart).map((p) => ({ ...p, x: p.x + 8, y: p.y + 8 })),
    { x: width / 4 - 40, y: height / 2 - 40, axis: 'reference' },
    { x: width / 2 - 40, y: height / 2 - 40, axis: 'centre' },
  ]
}

export function meter(chart) {
  const boxes = probes(chart)
  const sums = new Float64Array(boxes.length)
  function measure(i, u, v, value) {
    const box = boxes[i]
    sums[i] += box.step ? (bright(u, v, box) ? value : -value) * 2 : value
  }
  function result() {
    const levels = Array.from(sums, (v) => Math.round((v / 6400) * 100) / 100)
    const [reference, centre] = levels.splice(-2)
    for (const [i, contrast] of levels.entries()) {
      const { x, y, axis } = boxes[i]
      assert.ok(contrast >= 110, `细线对比不足或移位 ${x},${y} ${axis} = ${contrast}`)
    }
    return { contrast: levels, reference, centre }
  }
  return { boxes, measure, result }
}

// Predict a local exposure on a neutral grey card independently of the
// application. Only lossless RGB sources qualify for exact byte comparisons.
export async function inspectLossless(file, chart, local = true) {
  const { width, height, input } = chart
  const { rx, ry, ev } = selection
  const { boxes, measure, result } = meter(chart)
  const expected = Buffer.alloc(width),
    draw = pattern(chart)
  const x2 = Float64Array.from(
    { length: width },
    (_, x) => ((x + 0.5 - width / 2) / ((width * rx) / 100)) ** 2,
  )
  const raised = Math.round(
    255 * (1.055 * (((grey / 255 + 0.055) / 1.055) ** 2.4 * 2 ** ev) ** (1 / 2.4) - 0.055),
  )
  let inside = 0,
    changedOutside = 0,
    missed = 0,
    first
  await scanPng(file, chart, (row, y, step) => {
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i],
        v = y - box.y
      if (v < 0 || v >= 80) continue
      for (let u = 0; u < 80; u++) measure(i, u, v, row[(box.x + u) * step + 1])
    }
    if (input !== 'png') return
    draw(expected, y)
    const y2 = ((y + 0.5 - height / 2) / ((height * ry) / 100)) ** 2
    for (let x = 0, i = 0; x < width; x++, i += step) {
      const selected = local && x2[x] + y2 <= 1
      const r = selected ? raised : expected[x],
        g = r + (x === 0 ? 30 : 0),
        b = r + (x === width - 1 ? 27 : 0)
      const delta = Math.max(Math.abs(row[i] - r), Math.abs(row[i + 1] - g), Math.abs(row[i + 2] - b))
      if (selected) inside++
      if (delta > (selected ? 1 : 0) || (step === 4 && row[i + 3] !== 255)) {
        if (selected) missed++
        else changedOutside++
        first ??= { x, y, selected, expected: [r, g, b], got: [...row.subarray(i, i + step)] }
      }
    }
  })
  assert.ok(!first, JSON.stringify({ changedOutside, missed, first }))
  const details = result()
  if (local) assert.ok(details.centre > details.reference + 8, '局部提亮没有生效')
  if (input === 'png') {
    if (local) assert.ok(inside > width * height * 0.1)
    return { ...details, inside, outside: width * height - inside, changedOutside, missed }
  }
  return details
}
