import test from 'node:test'
import assert from 'node:assert/strict'
import { crc32, inflateSync } from 'node:zlib'
import { PNG } from 'pngjs'
import { encodePng16Stream, encodeRgb16 } from '../../src/engine/precision/encode.ts'
import { readPng16 } from '../../src/engine/precision/png.ts'

function frame(width: number, height: number) {
  // Offset view, every code, and enough entropy to span multiple row and IDAT groups.
  let state = 1
  const data = new Uint16Array(width * height * 3 + 2).subarray(1, -1)
  for (let i = 0; i < data.length; i++) {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    data[i] = i < 65536 ? i : state
  }
  return { width, height, data }
}

async function inspect(blob: Blob) {
  assert.equal(blob.type, 'image/png')
  const b = Buffer.from(await blob.arrayBuffer())
  const metadata = [b.subarray(0, 8)], blocks = []
  for (let at = 8; at < b.length; ) {
    const end = at + 8 + b.readUInt32BE(at)
    assert.equal(b.readUInt32BE(end), crc32(b.subarray(at + 4, end)))
    if (b.toString('ascii', at + 4, at + 8) === 'IDAT') blocks.push(b.subarray(at + 8, end))
    else metadata.push(b.subarray(at, end + 4))
    at = end + 4
  }
  const stream = Buffer.concat(blocks)
  const { buffer, engine } = inflateSync(stream, { info: true })
  assert.equal(engine.bytesWritten, stream.length)
  return { b, metadata, blocks, rows: buffer }
}

test('streamed PNG16 preserves every sample, scanline, CRC and non-IDAT chunk through independent decoding', async () => {
  for (const [width, height] of [[1, 1], [1, 65535], [65535, 3], [701, 515]]) {
    const image = frame(width, height)
    const old = encodeRgb16(image, 'png')
    assert.ok(old instanceof Blob)
    const before = await inspect(old)
    const next = await encodePng16Stream(image)
    const after = await inspect(next)
    assert.deepEqual(after.metadata, before.metadata)
    assert.deepEqual(after.rows, before.rows)
    if (width === 701) {
      assert.ok(after.blocks.length > 2)
      assert.ok(after.blocks.every(block => block.length <= 256 * 1024))
      assert.notEqual(Buffer.compare(before.b, after.b), 0, 'actually exercised host compression')
    }
    const decoded = PNG.sync.read(after.b, { skipRescale: true })
    assert.deepEqual([decoded.width, decoded.height, decoded.depth, decoded.colorType], [width, height, 16, 2])
    for (let i = 0, j = 0; i < image.data.length; i += 3, j += 4) {
      if (decoded.data[j] !== image.data[i] || decoded.data[j + 1] !== image.data[i + 1] ||
          decoded.data[j + 2] !== image.data[i + 2] || decoded.data[j + 3] !== 65535) assert.fail('sample ' + i)
    }
    assert.deepEqual((await readPng16(next, width, height)).data, image.data)
  }
})

test('streamed PNG16 rejects wrong dimensions, depth and alpha before compression', async () => {
  const image = frame(1, 1)
  for (const change of [{ width: 0 }, { width: 65536 }, { height: 1.5 }, { height: 65536 },
    { width: 16000, height: 16000 }, { data: new Uint16Array(4) }, { data: new Uint8Array(3) }]) {
    await assert.rejects(encodePng16Stream({ ...image, ...change } as typeof image))
  }
})

test('missing, aborted, failed or empty deflate restarts RGB16 with no partial chunks', async t => {
  const image = frame(1, 1)
  const original = globalThis.CompressionStream
  t.after(() => { globalThis.CompressionStream = original })
  const expected = await encodeRgb16(image, 'png').arrayBuffer()
  for (const implementation of [
    undefined,
    class { constructor() { throw new TypeError('unsupported') } },
    class extends TransformStream { constructor() { super({ transform() {} }) } },
    class extends TransformStream { constructor() { super({ transform() { throw Error('write') } }) } },
    class extends TransformStream {
      constructor() { super({ transform() { throw new DOMException('stream failed', 'AbortError') } }) }
    },
    class extends TransformStream {
      constructor() {
        super({
          transform(_, controller) { controller.enqueue(new Uint8Array(300000)) },
          flush() { throw Error('late failure') },
        })
      }
    },
  ]) {
    Object.defineProperty(globalThis, 'CompressionStream', { value: implementation })
    assert.deepEqual(await (await encodePng16Stream(image)).arrayBuffer(), expected)
  }
})
