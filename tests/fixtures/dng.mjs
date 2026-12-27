// A linear 16-bit Bayer strip with an asymmetric gradient and NO embedded JPEG.
// Hand-built TIFF/DNG tags exercise demosaicing without shipping photographs.
export function makeDng(orientation = 1, width = 120, height = 80) {
  const offset = 512
  const bytes = Buffer.alloc(offset + width * height * 2)
  bytes.write('II')
  bytes.writeUInt16LE(42, 2)
  bytes.writeUInt32LE(8, 4)
  let place = 320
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
    [50728, 5, 1, 1, 1],
    [50778, 3, 21],
  ]
  bytes.writeUInt16LE(tags.length, 8)
  tags.forEach(([tag, type, ...values], index) => {
    const base = 10 + 12 * index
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
  for (let i = 0; i < width * height; i++) {
    const x = Math.floor((i % width) * 120 / width)
    const y = Math.floor(Math.floor(i / width) * 80 / height)
    bytes.writeUInt16LE(700 + x * 110 + y * 12, offset + i * 2)
  }
  return bytes
}
