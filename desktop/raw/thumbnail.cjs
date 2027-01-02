'use strict'

const sharp = require('sharp')

// Use only in-memory raster decoders. No SVG, external paths or persistent
// libvips cache. All inputs belong to the current, authorised import.
sharp.cache(false)
sharp.concurrency(1) // Leave the other cores available for the selected photo.
sharp.block({ operation: ['VipsForeignLoad'] })
sharp.unblock({ operation: ['Jpeg', 'Png', 'Webp', 'Heif'].map(name => 'VipsForeignLoad' + name + 'Buffer') })

async function thumbnail(bytes, sensor) {
  const image = sharp(bytes, { limitInputPixels: 160_000_000, ...sensor?.pixels })
  const { width, height } = sensor ?? (await image.metadata()).autoOrient
  image.resize(340, 340, { fit: 'inside', withoutEnlargement: true })
  if (!sensor) image.autoOrient()
  else if (!sensor.pixels) {
    // LibRaw flip bits mirror sensor axes before transposing. Ignore the
    // camera JPEG's own EXIF to avoid rotating the same portrait twice.
    const { flip } = sensor
    if (flip & 1) image.flop()
    if (Boolean(flip & 2) !== Boolean(flip & 4)) image.flip()
    if (flip & 4) image.rotate(90)
  }
  const { data, info } = await image.flatten({ background: 'white' }).jpeg({ quality: 88 }).toBuffer({ resolveWithObject: true })
  // A camera may bake a rotation or a substantially different crop into
  // the JPEG. Never infer original geometry from a preview.
  if (sensor && Math.abs(info.width * height / (info.height * width) - 1) > 0.05) return
  return { width, height, camera: sensor?.camera, thumb: 'data:image/jpeg;base64,' + data.toString('base64') }
}

module.exports = { thumbnail }
