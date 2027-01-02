// A linear 16-bit Bayer strip with an asymmetric gradient. No preview by default.
// Hand-built TIFF/DNG tags exercise demosaicing without shipping photographs.
export function makeDng(orientation = 1, width = 120, height = 80, preview, neutral = [1, 1, 1]) {
  const offset = 512
  const end = offset + width * height * 2
  const jpeg = end + 160
  const bytes = Buffer.alloc(preview ? jpeg + preview.data.length : end)
  bytes.write('II')
  bytes.writeUInt16LE(42, 2)
  bytes.writeUInt32LE(8, 4)
  const tags = [
    [256, 4, width],
    [257, 4, height],
    [258, 3, 16],
    [259, 3, 1],
    [262, 3, 32803],
    [273, 4, offset],
    [274, 3, orientation],
    [277, 3, 1],
    [278, 4, height],
    [279, 4, width * height * 2],
    [284, 3, 1],
    [33421, 3, 2, 2],
    [33422, 1, 0, 1, 1, 2],
    [50706, 1, 1, 4, 0, 0],
    [50707, 1, 1, 1, 0, 0],
    [50708, 2, ...Buffer.from('ImageStride sample\0')],
    [50710, 1, 0, 1, 2],
    [50711, 3, 1],
    [50714, 3, 64],
    [50717, 4, 16383],
    [50721, 10, 1, 0, 0, 0, 1, 0, 0, 0, 1],
    [50728, 5, ...neutral],
    [50778, 3, 21],
  ]
  writeIfd(bytes, 8, tags, 320)
  for (let i = 0; i < width * height; i++) {
    const x = Math.floor((i % width) * 120 / width)
    const y = Math.floor(Math.floor(i / width) * 80 / height)
    bytes.writeUInt16LE(700 + x * 110 + y * 12, offset + i * 2)
  }
  if (preview) {
    // Chain a reduced-resolution YCbCr image after the unmodified Bayer strip.
    bytes.writeUInt32LE(end, 10 + 12 * tags.length)
    writeIfd(bytes, end, [
      [254, 4, 1],
      [256, 4, preview.width],
      [257, 4, preview.height],
      [258, 3, 8, 8, 8],
      [259, 3, 7],
      [262, 3, 6],
      [273, 4, jpeg],
      [274, 3, orientation],
      [277, 3, 3],
      [278, 4, preview.height],
      [279, 4, preview.data.length],
      [284, 3, 1],
    ], jpeg - 6)
    bytes.set(preview.data, jpeg)
  }
  return bytes
}

function writeIfd(bytes, at, tags, place) {
  bytes.writeUInt16LE(tags.length, at)
  tags.forEach(([tag, type, ...values], index) => {
    const base = at + 2 + 12 * index
    const size = [0, 1, 1, 2, 4, 8, 0, 0, 0, 0, 8][type]
    bytes.writeUInt16LE(tag, base)
    bytes.writeUInt16LE(type, base + 2)
    bytes.writeUInt32LE(values.length, base + 4)
    const count = size * values.length
    let start = base + 8
    if (count > 4) {
      start = place
      bytes.writeUInt32LE(start, base + 8)
      place += count
    }
    for (const [i, n] of values.entries()) {
      bytes.writeUIntLE(n, start + i * size, Math.min(size, 4))
      if (size === 8) bytes.writeUInt32LE(1, start + i * size + 4)
    }
  })
}
