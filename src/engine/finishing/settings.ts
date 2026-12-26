// Exact, self-contained numeric settings. No pixels, paths or generated
// transfer tables can enter portable presets through this object.
export const channels = ['rgb', 'red', 'green', 'blue'] as const
export const primaries = ['red', 'green', 'blue'] as const
export const zones = ['shadows', 'midtones', 'highlights', 'global'] as const
export const ranges = [
  'red',
  'yellow',
  'green',
  'cyan',
  'blue',
  'magenta',
  'white',
  'neutral',
  'black',
] as const
export const postKeys = [
  'temp',
  'tint',
  'exposure',
  'contrast',
  'highlights',
  'shadows',
  'whites',
  'blacks',
  'vibrance',
  'saturation',
] as const
export type Channel = (typeof channels)[number]
export type Zone = (typeof zones)[number]
export type Range = (typeof ranges)[number]
export type Primary = (typeof primaries)[number]
export type Level = { black: number; gamma: number; white: number; outputBlack: number; outputWhite: number }
export type Wheel = { hue: number; saturation: number; luminance: number }
export type Ink = { cyan: number; magenta: number; yellow: number; black: number }
export type FinishSettings = {
  enabled: boolean
  strength: number
  levels: Record<Channel, Level>
  grade: Record<Zone, Wheel> & { balance: number; blend: number }
  selective: Record<Range, Ink> & { relative: boolean }
  calibration: Record<Primary, { hue: number; saturation: number }> & { shadowTint: number }
  post: Record<(typeof postKeys)[number], number>
}

function record<K extends string, T>(keys: readonly K[], create: (k: K) => T) {
  return Object.fromEntries(keys.map((k) => [k, create(k)])) as Record<K, T>
}
export function defaultFinish(): FinishSettings {
  return {
    enabled: true,
    strength: 100,
    levels: record(channels, () => ({ black: 0, gamma: 1, white: 255, outputBlack: 0, outputWhite: 255 })),
    grade: {
      ...record(zones, (k) => ({
        hue: { shadows: 215, midtones: 30, highlights: 45, global: 0 }[k],
        saturation: 0,
        luminance: 0,
      })),
      balance: 0,
      blend: 50,
    },
    selective: { ...record(ranges, () => ({ cyan: 0, magenta: 0, yellow: 0, black: 0 })), relative: true },
    calibration: { ...record(primaries, () => ({ hue: 0, saturation: 0 })), shadowTint: 0 },
    post: record(postKeys, () => 0),
  }
}

export const hasLevel = (v: Level) =>
  v.black !== 0 || v.gamma !== 1 || v.white !== 255 || v.outputBlack !== 0 || v.outputWhite !== 255
export const hasInk = (v: Ink) => !!(v.cyan || v.magenta || v.yellow || v.black)
export const hasWheel = (v: Wheel) => !!(v.saturation || v.luminance)
export const hasPrimary = (v: FinishSettings['calibration'][Primary]) => !!(v.hue || v.saturation)
export const groupActive = {
  levels: (v: FinishSettings) => channels.some((k) => hasLevel(v.levels[k])),
  grade: (v: FinishSettings) => zones.some((k) => hasWheel(v.grade[k])),
  selective: (v: FinishSettings) => ranges.some((k) => hasInk(v.selective[k])),
  calibration: (v: FinishSettings) =>
    !!v.calibration.shadowTint || primaries.some((k) => hasPrimary(v.calibration[k])),
  post: (v: FinishSettings) => postKeys.some((k) => v.post[k] !== 0),
}
export type FinishGroup = keyof typeof groupActive
export function hasFinish(v?: FinishSettings) {
  return (
    validFinish(v) && v.enabled && v.strength > 0 && Object.values(groupActive).some((active) => active(v))
  )
}

// Interpolate the final RGB once. Scaling a hue, black point or gamma
// numerically would change the look and can reverse a channel's endpoints.
export function scaledFinish(v: FinishSettings, percent: number): FinishSettings {
  const amount = Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0
  return { ...v, strength: Math.round(v.strength * amount) / 100 }
}

const schema = defaultFinish()
function shape<T extends object>(input: unknown, sample: T): input is T {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false
  const proto = Object.getPrototypeOf(input)
  if (proto !== Object.prototype && proto !== null) return false
  const keys = Object.keys(sample)
  return (
    Reflect.ownKeys(input).length === keys.length &&
    keys.every((key) => {
      const property = Object.getOwnPropertyDescriptor(input, key)
      if (!property?.enumerable || !('value' in property)) return false
      const child = sample[key as keyof T]
      return child && typeof child === 'object'
        ? shape(property.value, child)
        : typeof property.value === typeof child
    })
  )
}
const integer = (n: number, min = -100, max = 100) => Number.isInteger(n) && n >= min && n <= max
const byte = (n: number) => integer(n, 0, 255)
const hundredths = (n: number, min: number, max: number) =>
  Number.isFinite(n) && n >= min && n <= max && Math.round(n * 100) / 100 === n
export function validFinish(v: unknown): v is FinishSettings {
  if (!shape(v, schema) || !hundredths(v.strength, 0, 100)) return false
  for (const key of channels) {
    const { black, gamma, white, outputBlack, outputWhite } = v.levels[key]
    if (
      !byte(black) ||
      !byte(white) ||
      white <= black ||
      !hundredths(gamma, 0.1, 9.99) ||
      !byte(outputBlack) ||
      !byte(outputWhite)
    )
      return false
  }
  for (const key of zones) {
    const { hue, saturation, luminance } = v.grade[key]
    if (!integer(hue, 0, 360) || !integer(saturation, 0) || !integer(luminance)) return false
  }
  if (!integer(v.grade.balance) || !integer(v.grade.blend, 0) || !integer(v.calibration.shadowTint))
    return false
  if (!primaries.every((key) => integer(v.calibration[key].hue) && integer(v.calibration[key].saturation)))
    return false
  if (!ranges.every((key) => Object.values(v.selective[key]).every((n) => integer(n)))) return false
  return postKeys.every((key) => (key === 'exposure' ? hundredths(v.post[key], -5, 5) : integer(v.post[key])))
}
