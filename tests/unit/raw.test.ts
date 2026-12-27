import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { crc32, inflateSync } from 'node:zlib'

const { decodeRaw, rawExtensions } = createRequire(import.meta.url)('../../desktop/raw.cjs')

import { makeDng } from '../fixtures/dng.mjs'
function unpack(png: Buffer) {
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.equal(png[24], 8)
  assert.equal(png[25], 2)
  const width = png.readUInt32BE(16),
    height = png.readUInt32BE(20)
  const chunks: Record<string, Buffer> = {}
  for (let off = 8; off < png.length; ) {
    const end = off + 8 + png.readUInt32BE(off)
    assert.equal(png.readUInt32BE(end), crc32(png.subarray(off + 4, end)))
    chunks[png.toString('ascii', off + 4, off + 8)] = png.subarray(off + 8, end)
    off = end + 4
  }
  assert.equal(chunks.sRGB[0], 0)
  assert.equal(chunks.IEND.length, 0)
  const pixels = inflateSync(chunks.IDAT)
  const stride = width * 3 + 1
  assert.equal(pixels.length, stride * height)
  for (let i = 0; i < pixels.length; i += stride) {
    assert.equal(pixels[i], 1)
    for (let j = i + 4; j < i + stride; j++) pixels[j] += pixels[j - 3]
  }
  return { width, height, at: (x: number, y: number) => pixels.readUIntBE(y * stride + 1 + 3 * x, 3) }
}

test('RAW worker develops Bayer data at full size, applies orientation once and recovers from errors', async (t) => {
  assert.ok(rawExtensions.includes('dng'))
  assert.ok(rawExtensions.every((s: string) => /^[a-z0-9]+$/.test(s)))
  const dir = await mkdtemp(join(tmpdir(), 'imagestride-raw-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const plain = join(dir, '普通照片.dng'),
    portrait = join(dir, '竖拍.dng'),
    bad = join(dir, 'bad.cr3')
  await writeFile(plain, makeDng())
  await writeFile(portrait, makeDng(6))
  await writeFile(bad, 'not a photograph')
  const [a, , b] = await Promise.all([
    decodeRaw(plain),
    assert.rejects(decodeRaw(bad), /RAW/),
    decodeRaw(portrait),
  ])
  assert.ok(Buffer.isBuffer(a) && Buffer.isBuffer(b))
  const image = unpack(a),
    rotated = unpack(b)
  assert.deepEqual([image.width, image.height, rotated.width, rotated.height], [120, 80, 80, 120])
  assert.notEqual(image.at(12, 10), image.at(90, 10))
  for (let y = 0; y < 80; y += 7) {
    for (let x = 0; x < 120; x += 5) assert.equal(image.at(x, y), rotated.at(79 - y, x))
  }
  assert.deepEqual(await readFile(portrait), makeDng(6))
})
