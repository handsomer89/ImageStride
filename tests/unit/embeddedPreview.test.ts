import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import sharp from 'sharp'
import { openLibrary } from '../../desktop/library.cjs'
import raw from '../../desktop/raw.cjs'
import { decode } from '../../desktop/thumbnails.cjs'
import { makeDng } from '../fixtures/dng.mjs'

// The sensor contains a gradient. Only the camera preview has these four colours.
const corners = [[230, 20, 20], [20, 220, 20], [20, 20, 230], [230, 220, 20]]
async function preview(height = 320) {
  const width = 480
  const data = await sharp(Buffer.from(corners.flat()), { raw: { width: 2, height: 2, channels: 3 } })
    .resize(width, height, { fit: 'fill', kernel: 'nearest' })
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer()
  return { width, height, data }
}

test('RAW 索引使用相机 JPEG，按原片方向摆正一次，缩略图不带相机元数据', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'imagestride-embedded-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const jpeg = await preview()
  // The same JPEG advertises a rotation, even when the DNG is mirrored.
  assert.equal((await sharp(jpeg.data).metadata()).orientation, 6)
  const order = ['0123', '1032', '3210', '2301', '0213', '2031', '3120', '1302']
  for (const [i, pattern] of order.entries()) {
    const file = join(dir, 'orientation-' + (i + 1) + '.dng')
    await writeFile(file, makeDng(i + 1, 900, 600, jpeg))
    const index = await raw.indexRaw(file)
    assert.ok(index)
    assert.deepEqual([index.width, index.height], i < 4 ? [900, 600] : [600, 900])
    assert.equal(index.camera.make, 'ImageStride')
    const thumb = decode(index.thumb)
    assert.equal(thumb.type, 'image/jpeg')
    const image = sharp(thumb.data)
    assert.equal((await image.metadata()).exif, undefined)
    const { data, info } = await image.raw().toBuffer({ resolveWithObject: true })
    assert.deepEqual([info.width, info.height], i < 4 ? [340, 227] : [227, 340])
    for (let j = 0; j < 4; j++) {
      const x = Math.floor(info.width * (j % 2 ? 0.75 : 0.25))
      const y = Math.floor(info.height * (j < 2 ? 0.25 : 0.75))
      const offset = (y * info.width + x) * info.channels
      const expected = corners[Number(pattern[j])]
      assert.ok(expected.every((v, c) => Math.abs(data[offset + c] - v) <= 10), '方向 ' + (i + 1) + ' 角 ' + j)
    }
  }
})

test('错幅相机预览回退到原片，正常预览和错幅预览都不改变正式 RGB16 显影', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'imagestride-raw-preview-'))
  const library = openLibrary(':memory:', raw)
  t.after(async () => {
    library.close()
    await rm(dir, { recursive: true, force: true })
  })
  const plain = join(dir, 'sensor.dng')
  await writeFile(plain, makeDng(7, 900, 600))
  const reference = await raw.decodeRawLinear(plain)
  const sensor = await raw.indexRaw(plain)
  const good = await preview()
  const broken = { ...good, data: good.data.subarray(0, 1200) }
  for (const [name, camera] of Object.entries({ good, broken, cropped: await preview(480) })) {
    const file = join(dir, name + '.dng')
    await writeFile(file, makeDng(7, 900, 600, camera))
    const [photo] = await library.scan([file])
    const index = await library.photoIndex(photo.id)
    assert.ok(index?.thumb)
    assert.equal(index.thumb === sensor.thumb, name !== 'good')
    const frame = await library.readRawLinear(photo.id)
    assert.deepEqual([frame.width, frame.height], [600, 900])
    assert.ok(Buffer.from(frame.data).equals(Buffer.from(reference.data)))
  }
})
