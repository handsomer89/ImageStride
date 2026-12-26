'use strict'

// Keep only the fields displayed in the workbench. LibRaw structures also
// contain BigInt fields and lazy getters for XMP, maker notes and GPS data.
// Never clone or enumerate their contents into an IPC or project payload.
function name(value) {
  if (typeof value !== 'string') return
  const cleaned = value
    .split('\0', 1)[0]
    .replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned || cleaned.length > 96 || /^(?:unknown|n\/a)$/i.test(cleaned)) return
  return cleaned
}
function measure(value, max, integer = false) {
  if (!Number.isFinite(value) || value <= 0 || value > max) return
  // LibRaw reports float32. Keep short shutters without artificial precision
  // such as 1.399999976158142 for an f/1.4 lens.
  const n = integer ? Math.round(value) : Number(value.toPrecision(6))
  return n > 0 ? n : undefined
}
function cameraSummary(raw) {
  const info = {}
  try {
    const { make, model, filters, colors, is_foveon } = raw.getIParams()
    info.make = name(make)
    info.model = name(model)
    // Match the three-colour Bayer branch of LibRaw's dcraw_process.
    if (Number.isInteger(filters) && Number.isInteger(colors))
      info.bayer = !is_foveon && filters > 1000 && colors === 3
  } catch {
    /* Incomplete EXIF must not prevent a usable RAW decode. */
  }
  try {
    const { iso_speed, focal_len, shutter, aperture } = raw.getImgOther()
    info.iso = measure(iso_speed, 10000000, true)
    info.focalLength = measure(focal_len, 100000)
    info.shutter = measure(shutter, 86400)
    info.aperture = measure(aperture, 1024)
  } catch {
    /* Some decoders do not provide exposure metadata. */
  }
  for (const key of Object.keys(info)) if (info[key] === undefined) delete info[key]
  if (Object.keys(info).length) return info
}
function checkFbdd(level) {
  if (!Number.isInteger(level) || level < 0 || level > 2) throw new RangeError('RAW 去噪级别应为 0、1 或 2')
}
module.exports = { cameraSummary, checkFbdd }
