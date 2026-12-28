import { curveLut, type CurvePoint } from '../curves.ts'

// The source is the immutable sRGB rendering of LibRaw. These are working
// tone responses, not camera-specific ICC/DCP profiles. All three preserve
// neutral greys and the endpoints, including on a subsequent local edit.
export const responses = {
  balanced: [
    [0, 0],
    [22, 9],
    [46, 22],
    [80, 63],
    [118, 118],
    [161, 175],
    [205, 217],
    [235, 236],
    [255, 255],
  ],
  portrait: [
    [0, 0],
    [20, 6],
    [41, 15],
    [68, 38],
    [90, 70],
    [122, 126],
    [149, 166],
    [166, 181],
    [190, 196],
    [216, 217],
    [238, 238],
    [255, 255],
  ],
  vivid: [
    [0, 0],
    [27, 7],
    [52, 22],
    [92, 74],
    [124, 125],
    [167, 186],
    [213, 227],
    [237, 240],
    [255, 255],
  ],
} satisfies Record<string, CurvePoint[]>
export const profileLabels = {
  balanced: '标准',
  portrait: '自然人像',
  vivid: '鲜明',
} as const
export type ProfileId = keyof typeof responses
export type RawProfile = { kind: ProfileId; amount: number }

export function validProfile(value: unknown): value is RawProfile {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 2)
    return false
  const { kind, amount } = value as RawProfile
  return (
    typeof kind === 'string' &&
    Object.hasOwn(responses, kind) &&
    Object.hasOwn(value, 'kind') &&
    Object.hasOwn(value, 'amount') &&
    Number.isInteger(amount) &&
    amount >= 0 &&
    amount <= 100
  )
}

const tables = new Map<ProfileId, Uint8Array>()
export function profileTable(profile: RawProfile) {
  let full = tables.get(profile.kind)
  if (!full) {
    full = curveLut(responses[profile.kind])
    tables.set(profile.kind, full)
  }
  return full.map((y, x) => Math.round(x + ((y - x) * profile.amount) / 100))
}

// Reuse the result of a detail pass. Never write to the immutable original
// when all other controls are off. Hidden RGB and alpha stay byte-identical.
export function profilePixels(input: ImageData, profile?: RawProfile, owned = false): ImageData {
  if (!validProfile(profile) || !profile.amount) return input
  const result = owned ? input : new ImageData(new Uint8ClampedArray(input.data), input.width, input.height)
  const { data } = result
  const lut = profileTable(profile)
  // A channel-by-channel shoulder makes warm skin and pale petals converge
  // to grey. In bright midtones transfer part of the tone adjustment as a
  // common offset, limited by the headroom of all three channels.
  const preserve = profile.kind === 'portrait' ? profile.amount / 100 : 0
  for (let p = 0; p < data.length; p += 4) {
    if (!data[p + 3]) continue
    if (preserve) {
      const r = data[p],
        g = data[p + 1],
        b = data[p + 2]
      const y = (77 * r + 150 * g + 29 * b + 128) >> 8
      if (y > 104) {
        const a = preserve * Math.min(0.78, (y - 104) * 0.011)
        const change = Math.max(-Math.min(r, g, b), Math.min(255 - Math.max(r, g, b), lut[y] - y))
        data[p] = lut[r] + a * (r + change - lut[r])
        data[p + 1] = lut[g] + a * (g + change - lut[g])
        data[p + 2] = lut[b] + a * (b + change - lut[b])
        continue
      }
    }
    data[p] = lut[data[p]]
    data[p + 1] = lut[data[p + 1]]
    data[p + 2] = lut[data[p + 2]]
  }
  return result
}
