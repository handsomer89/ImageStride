// Synthetic 320 × 240 grayscale JPEG. All 8 × 8 blocks have zero DC delta
// and no AC coefficients, so each block uses two zero bits (DC 0 and EOB).
function segment(marker, data) {
  const header = Buffer.from([0xff, marker, 0, 0])
  header.writeUInt16BE(data.length + 2, 2)
  return Buffer.concat([header, data])
}

function exif({
  little = true,
  make = 'Canon',
  model = 'EOS R6',
  lens = 'RF50mm F1.8 STM',
  taken = '2025:05:03 14:25:36',
  iso = 400,
  shutter = [1, 125],
  aperture = [28, 10],
  focalLength = [50, 1],
} = {}) {
  const u16 = (n) => {
    const b = Buffer.alloc(2)
    if (little) b.writeUInt16LE(n)
    else b.writeUInt16BE(n)
    return b
  }
  const u32 = (n) => {
    const b = Buffer.alloc(4)
    if (little) b.writeUInt32LE(n)
    else b.writeUInt32BE(n)
    return b
  }
  const ascii = (tag, s) => [tag, 2, Buffer.byteLength(s) + 1, Buffer.from(s + '\0')]
  const ratio = (tag, pair) => [tag, 5, 1, Buffer.concat(pair.map(u32))]
  const main = [
    ascii(0x010f, make),
    ascii(0x0110, model),
    ascii(0x0132, '2026:12:31 23:59:59'), // modification date, not capture
    ascii(0x013b, 'PRIVATE-AUTHOR'),
    [0x8769, 4, 1, null],
    [0x8825, 4, 1, null],
  ]
  const capture = [
    ratio(0x829a, shutter),
    ratio(0x829d, aperture),
    [0x8827, 3, 1, u16(Math.min(65535, iso))],
    ...(iso >= 65535 ? [[0x8833, 4, 1, u32(iso)]] : []),
    ascii(0x9003, taken),
    ratio(0x920a, focalLength),
    ascii(0xa431, 'PRIVATE-BODY-SERIAL'),
    ascii(0xa434, lens),
    ascii(0xa435, 'PRIVATE-LENS-SERIAL'),
  ]
  const gps = [ascii(0x0012, 'PRIVATE-GPS')]
  const length = (rows) => 2 + rows.length * 12 + 4
  const second = 8 + length(main)
  const third = second + length(capture)
  main[4][3] = u32(second)
  main[5][3] = u32(third)
  let next = third + length(gps)
  const extra = []
  function directory(rows) {
    const parts = rows.map(([tag, type, count, data]) => {
      let field
      if (data.length <= 4) {
        field = Buffer.alloc(4)
        data.copy(field)
      } else {
        field = u32(next)
        extra.push(data)
        if (data.length % 2) extra.push(Buffer.alloc(1))
        next += data.length + (data.length % 2)
      }
      return Buffer.concat([u16(tag), u16(type), u32(count), field])
    })
    return Buffer.concat([u16(rows.length), ...parts, u32(0)])
  }
  return Buffer.concat([
    Buffer.from('Exif\0\0' + (little ? 'II' : 'MM')),
    u16(42),
    u32(8),
    directory(main),
    directory(capture),
    directory(gps),
    ...extra,
  ])
}

export function jpegWithExif(options) {
  const codes = Buffer.concat([Buffer.from([1]), Buffer.alloc(16)])
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'binary')),
    segment(0xe1, exif(options)),
    segment(0xdb, Buffer.concat([Buffer.from([0]), Buffer.alloc(64, 1)])),
    segment(0xc0, Buffer.from([8, 0, 240, 1, 64, 1, 1, 0x11, 0])),
    segment(0xc4, Buffer.concat([Buffer.from([0]), codes, Buffer.from([0x10]), codes])),
    segment(0xda, Buffer.from([1, 1, 0, 0, 63, 0])),
    Buffer.alloc(300),
    Buffer.from([0xff, 0xd9]),
  ])
}
