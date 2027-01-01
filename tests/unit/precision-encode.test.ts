import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'
import { PNG } from 'pngjs'
import { createExporter, isPng } from '../../desktop/exports.cjs'
import { decodeOwnTiff, embedJpegSrgb, encodeRgb16, outputSrgbIcc } from '../../src/engine/precision/encode.ts'

const profile = Buffer.from(outputSrgbIcc)
const small = { width: 1, height: 2, data: Uint16Array.of(0, 1, 2, 65533, 65534, 65535) }
// A nonzero byteOffset, every possible 16-bit code, and an incomplete final strip.
const width = 701, height = 269
const ramp = {
  width, height,
  data: Uint16Array.from({ length: width * height * 3 + 2 }, (_, i) => i * 1531).subarray(1, -1),
}

test('PNG encodes true big-endian RGB16 in one stream across IDAT boundaries with embedded ICC', async () => {
  // Keep the compressed payload larger than one IDAT, independent of the codec.
  let seed = 1
  const noise = new Uint16Array(width * height * 3)
  for (let i = 0; i < noise.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    noise[i] = seed >>> 16
  }
  const noisy = { width, height, data: noise }
  for (const frame of [small, ramp, noisy]) {
    const blob = await encodeRgb16(frame, 'png')
    assert.equal(blob.type, 'image/png')
    const bytes = Buffer.from(await blob.arrayBuffer())
    assert.ok(isPng(bytes))
    const decoded = PNG.sync.read(bytes, { skipRescale: true })
    assert.deepEqual([decoded.width, decoded.height, decoded.depth, decoded.colorType], [frame.width, frame.height, 16, 2])
    assert.ok(decoded.data instanceof Uint16Array)
    for (let i = 0, j = 0; i < frame.data.length; i += 3, j += 4) {
      if (decoded.data[j] !== frame.data[i] || decoded.data[j + 1] !== frame.data[i + 1] ||
        decoded.data[j + 2] !== frame.data[i + 2] || decoded.data[j + 3] !== 65535) assert.fail('sample ' + i)
    }
    let profiles = 0, groups = 0
    for (let at = 8; at < bytes.length; ) {
      const end = at + 8 + bytes.readUInt32BE(at)
      const tag = bytes.toString('ascii', at + 4, at + 8)
      assert.notEqual(tag, 'sRGB')
      if (tag === 'iCCP') {
        const method = bytes.indexOf(0, at + 8) + 1
        assert.equal(bytes[method], 0)
        assert.deepEqual(inflateSync(bytes.subarray(method + 1, end)), profile)
        profiles++
      }
      if (tag === 'IDAT') groups++
      at = end + 4
    }
    assert.equal(profiles, 1)
    if (frame === noisy) assert.ok(groups > 1)
  }
})

test('TIFF stores unsigned interleaved RGB16, contiguous strips and the same sRGB profile', async () => {
  for (const frame of [small, ramp]) {
    const blob = await encodeRgb16(frame, 'tiff')
    assert.equal(blob.type, 'image/tiff')
    const file = await blob.arrayBuffer()
    const bytes = Buffer.from(file)
    assert.equal(bytes.readUInt32LE(0), 0x002a4949)
    const ifd = bytes.readUInt32LE(4)
    const tags = new Map<number, number>()
    for (let i = 0; i < bytes.readUInt16LE(ifd); i++) {
      const at = ifd + 2 + i * 12
      tags.set(bytes.readUInt16LE(at), at)
    }
    const value = (id: number) => bytes.readUInt32LE(tags.get(id)! + 8)
    const count = (id: number) => bytes.readUInt32LE(tags.get(id)! + 4)
    assert.deepEqual([256, 257, 259, 262, 274, 277, 284].map(value), [frame.width, frame.height, 1, 2, 1, 3, 1])
    assert.deepEqual([0, 2, 4].map(i => bytes.readUInt16LE(value(258) + i)), [16, 16, 16])
    assert.deepEqual(bytes.subarray(value(34675), value(34675) + count(34675)), profile)
    assert.equal(count(273), count(279))
    assert.equal(count(273), frame === small ? 1 : 2)
    const strip = (id: number, i: number) => count(id) === 1 ? value(id) : bytes.readUInt32LE(value(id) + i * 4)
    let next = bytes.length - frame.data.byteLength
    for (let i = 0; i < count(273); i++) {
      assert.equal(strip(273, i), next)
      next += strip(279, i)
    }
    assert.equal(next, bytes.length)
    assert.deepEqual(decodeOwnTiff(file), frame)
  }
})

test('ICC matrix adapts sRGB primaries to D50 with the piecewise transfer curve', () => {
  assert.equal(profile.readUInt32BE(0), profile.length)
  assert.equal(profile.toString('ascii', 12, 24), 'mntrRGB XYZ ')
  assert.equal(profile.toString('ascii', 36, 40), 'acsp')
  const tags = new Map<string, Buffer>()
  for (let i = 0; i < profile.readUInt32BE(128); i++) {
    const at = 132 + i * 12, start = profile.readUInt32BE(at + 4)
    tags.set(profile.toString('ascii', at, at + 4), profile.subarray(start, start + profile.readUInt32BE(at + 8)))
  }
  const fixed = (tag: string, i: number) => tags.get(tag)!.readInt32BE(8 + 4 * i) / 65536
  for (const c of 'rgb') {
    const tag = c + 'TRC'
    assert.equal(tags.get(tag)!.readUInt16BE(8), 3)
    const [g, a, b, slope, d] = [1, 2, 3, 4, 5].map(i => fixed(tag, i))
    for (const x of [0, 1 / 65535, 0.02, 0.04045, 0.5, 1]) {
      const y = x < d ? slope * x : (a * x + b) ** g
      const expected = x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
      assert.ok(Math.abs(y - expected) < 1 / 65535)
    }
  }
  for (let i = 0; i < 3; i++) {
    const white = fixed('rXYZ', i) + fixed('gXYZ', i) + fixed('bXYZ', i)
    assert.ok(Math.abs(white - [0.9642, 1, 0.8249][i]) < 2 / 65535)
  }
})

test('JPEG preserves JFIF and scan data, replacing any previous ICC exactly once', async () => {
  // A synthetic 2×1 RGB gradient encoded with libjpeg.
  const raw = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAABAAIDAREAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACP/EABsQAAAHAQAAAAAAAAAAAAAAAAABAwUGNXSy/8QAFQEBAQAAAAAAAAAAAAAAAAAAAwn/xAAcEQAABwEBAAAAAAAAAAAAAAAAAgUHNnSzAwT/2gAMAwEAAhEDEQA/AAPIb9y2LdmKNNhB0ap58SAHEmCtZ76nH//Z', 'base64')
  const jpeg = (data: Buffer) => new Blob([data], { type: 'image/jpeg' })
  const tagged = await embedJpegSrgb(jpeg(raw))
  const bytes = Buffer.from(await tagged.arrayBuffer())
  const app = raw.readUInt16BE(4) + 4
  assert.equal(bytes.readUInt16BE(app), 0xffe2)
  const end = app + 2 + bytes.readUInt16BE(app + 2)
  assert.equal(bytes.toString('ascii', app + 4, app + 18), 'ICC_PROFILE\0\x01\x01')
  assert.deepEqual(bytes.subarray(app + 18, end), profile)
  assert.deepEqual(Buffer.concat([bytes.subarray(0, app), bytes.subarray(end)]), raw)
  assert.deepEqual(Buffer.from(await (await embedJpegSrgb(tagged)).arrayBuffer()), bytes)
  await assert.rejects(embedJpegSrgb(jpeg(raw.subarray(0, -2))))
  await assert.rejects(embedJpegSrgb(await encodeRgb16(small, 'png')))
})

test('wrong pixel layout, dimensions, extension, TIFF headers and truncation fail closed', async (t) => {
  for (const override of [{ width: 0 }, { height: 2.5 }, { data: new Uint16Array(5) }, { data: new Uint8Array(6) }])
    await assert.rejects(encodeRgb16({ ...small, ...override } as typeof small, 'png'))
  const dir = await mkdtemp(join(tmpdir(), 'imagestride-tiff-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const exporter = createExporter({ window: {}, shell: {}, dialog: {
    showOpenDialog: async () => ({ filePaths: [dir] }),
  } })
  const folder = await exporter.pickExportFolder()
  const data = Buffer.from(await (await encodeRgb16(small, 'tiff')).arrayBuffer())
  for (const offset of [0, 8, 18, 78, data.indexOf(profile)]) {
    const bad = Buffer.from(data)
    bad[offset] ^= 1
    assert.throws(() => decodeOwnTiff(Uint8Array.from(bad).buffer))
    await assert.rejects(exporter.writeExport(folder, 'x.tiff', bad))
  }
  await assert.rejects(exporter.writeExport(folder, 'x.tif', data.subarray(0, -1)))
  await assert.rejects(exporter.writeExport(folder, 'x.png', data))
  await assert.rejects(exporter.writeExport(folder, 'x.tif', new Uint8Array(await (await encodeRgb16(small, 'png')).arrayBuffer())))
  assert.deepEqual(await readdir(dir), [])
  for (const name of ['x.TIF', '照片.tiff']) {
    assert.equal(await exporter.writeExport(folder, name, data), name)
    assert.deepEqual(await readFile(join(dir, name)), data)
  }
})
