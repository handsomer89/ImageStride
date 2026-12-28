const fs = require('node:fs')
const path = require('node:path')
const { deflateSync, crc32 } = require('node:zlib')
// The two forward strokes follow the ImageStride wordmark.
const u32 = (n) => {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(n)
  return b
}
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data])
  return Buffer.concat([u32(data.length), body, u32(crc32(body))])
}
function png(n) {
  const pixels = Buffer.alloc((4 * n + 1) * n)
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      let coverage = 0,
        ink = 0
      for (let a = 0; a < 4; a++)
        for (let b = 0; b < 4; b++) {
          const x = ((i + (a + 0.5) / 4) * 32) / n,
            y = ((j + (b + 0.5) / 4) * 32) / n
          if (Math.hypot(Math.max(0, Math.abs(x - 16) - 9), Math.max(0, Math.abs(y - 16) - 9)) > 6.5) continue
          coverage++
          const k = x + (y - 16) * 0.58
          if (y > 8 && y < 24 && ((k > 8.6 && k < 14.5) || (k > 17.5 && k < 23.4))) ink++
        }
      const mix = ink / (coverage || 1)
      pixels.set(
        [26 + mix * 126, 27 + mix * 186, 30 + mix * 53, Math.round((255 * coverage) / 16)],
        (4 * n + 1) * j + 4 * i + 1,
      )
    }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([u32(n), u32(n), Buffer.from([8, 6, 0, 0, 0])])),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
const sizes = [16, 24, 32, 48, 64, 128, 256]
const entries = Buffer.alloc(6 + 16 * sizes.length)
entries.writeUInt16LE(1, 2)
entries.writeUInt16LE(sizes.length, 4)
let offset = entries.length
const images = sizes.map((n, i) => {
  const data = png(n),
    k = 6 + i * 16
  entries[k] = entries[k + 1] = n % 256
  entries.writeUInt16LE(1, k + 4)
  entries.writeUInt16LE(32, k + 6)
  entries.writeUInt32LE(data.length, k + 8)
  entries.writeUInt32LE(offset, k + 12)
  offset += data.length
  return data
})
if (process.platform === 'win32') {
  fs.writeFileSync(path.join(__dirname, '../desktop/icon.ico'), Buffer.concat([entries, ...images]))
} else {
  const dir = path.join(__dirname, '../.cache/icons')
  fs.mkdirSync(dir, {recursive: true})
  fs.writeFileSync(path.join(dir, 'icon.png'), png(1024))
}
