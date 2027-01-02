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
    const { make, model } = raw.getIParams()
    info.make = name(make)
    info.model = name(model)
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
// Highlight mode 2 normalizes by the largest WB coefficient. Undo just that
// change of scale, never the balance between channels. G2 is often absent.
function cameraScale(r, g, b, g2) {
  if (!g2) g2 = g
  if (Math.min(r, g, b, g2) <= 0) return 1
  const scale = Math.fround(Math.max(r, g, b, g2) / Math.min(r, g, b, g2))
  return Number.isFinite(scale) && scale <= 65535 ? scale : 1
}
module.exports = { cameraSummary, cameraScale }
