import { defaultFinish, hasFinish, primaries, type Zone } from './settings.ts'

type ReadNumber = (key: string) => number | undefined
type Bound = (n: number, min?: number, max?: number) => number

// Modern Camera Raw still writes the shadow/highlight hue, saturation
// and balance using SplitToning* fields. Do not apply either section twice.
export const wheels: Record<Zone, [string, string, string]> = {
  shadows: ['SplitToningShadowHue', 'SplitToningShadowSaturation', 'ColorGradeShadowLum'],
  midtones: ['ColorGradeMidtoneHue', 'ColorGradeMidtoneSat', 'ColorGradeMidtoneLum'],
  highlights: ['SplitToningHighlightHue', 'SplitToningHighlightSaturation', 'ColorGradeHighlightLum'],
  global: ['ColorGradeGlobalHue', 'ColorGradeGlobalSat', 'ColorGradeGlobalLum'],
}

export function readFinishXmp(read: ReadNumber, fit: Bound) {
  const settings = defaultFinish()
  const { grade, calibration } = settings
  let split = false,
    modern = false
  function value(field: string, min = -100, max = 100) {
    const n = read(field)
    if (n === undefined) return
    if (field.startsWith('ColorGrade')) modern = true
    if (field.startsWith('SplitToning')) split = true
    return fit(n, min, max)
  }
  for (const zone of Object.keys(wheels) as Zone[]) {
    const [h, s, l] = wheels[zone]
    const hue = value(h, 0, 360)
    const saturation = value(s, 0)
    const luminance = value(l)
    if (hue !== undefined || saturation !== undefined || luminance !== undefined) {
      grade[zone] = { hue: hue ?? 0, saturation: saturation ?? 0, luminance: luminance ?? 0 }
    }
  }
  grade.balance = value('SplitToningBalance') ?? 0
  grade.blend = value('ColorGradeBlending', 0) ?? (split && !modern ? 100 : 50)
  calibration.shadowTint = value('ShadowTint') ?? 0
  for (const key of primaries) {
    const prefix = key[0].toUpperCase() + key.slice(1)
    calibration[key].hue = value(prefix + 'Hue') ?? 0
    calibration[key].saturation = value(prefix + 'Saturation') ?? 0
  }
  // Many XMP files include neutral camera defaults. Avoid replacing a
  // user's existing finishing layer just because those defaults were listed.
  return hasFinish(settings) ? settings : undefined
}
