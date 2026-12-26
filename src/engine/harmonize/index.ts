import { patchValues, type Edit } from '../../core/model.ts'
import { softResponse } from '../imaging.ts'
import { bound, burst, linear, softShift, type Meter } from './meter.ts'
import { opposedCast, preserveTexture } from './protection.ts'

export const categories = [
  { key: 'light', title: '曝光', hint: '匹配中间亮度，限制高光溢出', fields: ['exposure'] },
  { key: 'balance', title: '白平衡', hint: '从中性色估计色温与色调', fields: ['temp', 'tint'] },
  {
    key: 'tone',
    title: '影调',
    hint: '调节对比度、高光和阴影',
    fields: ['contrast', 'shadows', 'highlights'],
  },
  { key: 'color', title: '色彩', hint: '用自然饱和度平衡色彩浓淡', fields: ['vibrance'] },
] as const
type Group = (typeof categories)[number]
export type Field = Group['fields'][number]
export type Controls = Record<Group['key'], boolean> & {
  strength: number
  protect: boolean
  skin: boolean
  texture: boolean
}
export const defaults: Controls = {
  light: true,
  balance: true,
  tone: true,
  color: true,
  strength: 75,
  protect: true,
  skin: true,
  texture: true,
}
export type Plan = {
  edit: Edit
  fields: Field[]
  protected: Field[]
  notes: string[]
  basis: string
  review: boolean
  notice?: string
}

const limit = (value: number, cap: number) => bound(value, -cap, cap)
const ev = (to: number, from: number) => Math.log2(linear(Math.max(7, to)) / linear(Math.max(7, from)))
function gain(input: number, exposure: number) {
  const y = linear(input) * 2 ** exposure
  return Math.min(255, 255 * (y <= 0.0031308 ? y * 12.92 : 1.055 * y ** (1 / 2.4) - 0.055))
}

type Alignment = { paired: ReturnType<typeof burst>; restore: number }
const alignments = new WeakMap<Meter, WeakMap<Meter, { current: number; value: Alignment }>>()

// Cache small measurements only. Dragging the strength slider must not
// invert and sort every sample of every selected photo again.
function alignment(ref: Meter, src: Meter, current?: number): Alignment {
  const paired = burst(ref, src)
  if (current === undefined || !src.grid || paired?.uniform) return { paired, restore: 0 }
  let cache = alignments.get(ref)
  if (!cache) {
    cache = new WeakMap()
    alignments.set(ref, cache)
  }
  const prior = cache.get(src)
  if (prior?.current === current) return prior.value
  const value = matchSoft(ref, src, current) ?? { paired, restore: 0 }
  cache.set(src, { current, value })
  return value
}

// A soft shoulder is not a constant linear-light gain. Undo just that step
// on the small sample grid when the two frames also differ in white balance.
function matchSoft(ref: Meter, src: Meter, current: number): Alignment | undefined {
  const shift = softShift(ref, src)
  if (shift !== undefined) {
    return {
      paired: { exposure: shift, weight: 1, uniform: true, rb: 0, mg: 0 },
      restore: bound(shift, 0, 1.35),
    }
  }
  if (!current || !src.grid) return
  const inverse = softResponse(-current)
  const grid = src.grid.map((v) => Math.round(inverse(v)))
  const normalized = burst(ref, { ...src, grid })
  if (!normalized?.uniform) return
  return {
    paired: { ...normalized, exposure: normalized.exposure - current },
    restore: bound(-current, 0, 1.35),
  }
}

function exposure(
  ref: Meter,
  src: Meter,
  protect: boolean,
  notes: string[],
  { paired: gain, restore }: Alignment,
) {
  const middle = ev(ref.middle, src.middle)
  const high = ev(ref.high, src.high)
  const low = ev(ref.low, src.low)
  let suggested = middle + 0.26 * limit(high - middle, 0.7) + 0.18 * limit(low - middle, 0.7)
  if (gain) suggested += (gain.exposure - suggested) * gain.weight
  suggested = limit(suggested, 1.5)
  if (protect && src.skin) {
    if (ref.skin) {
      const both = Math.min(ref.skin.confidence, src.skin.confidence)
      const facial = ev(ref.skin.middle, src.skin.middle)
      const trust = src.skin.face && ref.skin.face ? 1 : 1 - (gain?.weight ?? 0)
      suggested += 0.82 * both * trust * (limit(facial, 1.5) - suggested)
    }
    suggested = limit(suggested, 1.35 - 0.52 * src.skin.confidence)
  }
  // Reduce exposure when bright areas would clip before the tone mapper.
  // Adjust the remaining difference with shadows, if requested.
  const cap = Math.max(restore, bound(ev(248, src.bright) + 0.09, 0.12, 1.35))
  if (suggested > cap + 0.03) notes.push('已限制高光溢出')
  return bound(suggested, -1.35, cap)
}

function tonal(ref: Meter, src: Meter, light: number, allowContrast: boolean, soft?: boolean) {
  const response = soft ? softResponse(light) : (v: number) => gain(v, light)
  const l = response(src.low),
    m = response(src.middle),
    h = response(src.high)
  const width = h - l
  if (width < 14 || ref.high - ref.low < 14) return
  const change = (ref.high - ref.low - width) / Math.max(48, width)
  const contrast = allowContrast ? limit(change * 84, 18) : 0
  const delta = contrast * (contrast < 0 ? 0.0065 : 0.004)
  const lift = Math.max(0, ref.middle - m) * 0.13
  const shadows = (m - l) * (1 + delta) - (ref.middle - ref.low) + lift
  const highlights = ref.high - ref.middle - (h - m) * (1 + delta)
  return {
    contrast,
    shadows: limit(shadows * 1.15, 24),
    highlights: limit(highlights * 1.05, 22),
  }
}

// A proposal is always relative to the target's current settings. Only
// changed, unlocked fields are passed to patchValues. An all-zero proposal
// returns the original edit and cannot clear an existing manual override.
export function propose(edit: Edit, source: Meter, reference: Meter, controls: Controls = defaults): Plan {
  const result: Plan = {
    edit,
    fields: [],
    protected: [],
    notes: [],
    basis: '按画面明暗分布估算',
    review: false,
  }
  const strength = bound(controls.strength, 0, 100) / 100
  if (!strength || !Number.isFinite(strength)) return result
  const allowed = new Set<Field>()
  for (const { key, fields } of categories) {
    if (!controls[key]) continue
    for (const name of fields) {
      if (controls.protect && edit.manual.includes(name)) result.protected.push(name)
      else allowed.add(name)
    }
  }
  if (!allowed.size) return result
  const changes: Partial<Record<Field, number>> = {}
  function assign(key: Field, offset: number) {
    if (!allowed.has(key) || !Number.isFinite(offset)) return
    const old = edit.values[key]
    const scale = key === 'exposure' ? 100 : 1
    const next = limit(Math.round((old + offset * strength) * scale) / scale, key === 'exposure' ? 5 : 100)
    if (next === old) return
    changes[key] = next || 0
    result.fields.push(key)
  }
  const skin = controls.skin ? (source.skin?.confidence ?? 0) : 0
  const alignmentPlan = alignment(reference, source, edit.softExposure ? edit.values.exposure : undefined)
  const { paired, restore } = alignmentPlan
  if (controls.skin && source.skin?.face && reference.skin?.face) result.basis = '优先参考面部亮度'
  else if (paired && paired.weight > 0.75) result.basis = '构图相近，参考同位置像素'
  const mixed = !paired?.uniform && opposedCast(reference.profile, source.profile)
  const evTarget = allowed.has('exposure')
    ? exposure(reference, source, controls.skin, result.notes, alignmentPlan)
    : 0
  const suggested = limit(edit.values.exposure + evTarget, 5) - edit.values.exposure
  let light = suggested,
    temp = 0,
    tint = 0
  if (allowed.has('temp') || allowed.has('tint')) {
    const a = reference.white,
      b = source.white
    if (mixed) result.notes.push('局部偏色方向相反，跳过白平衡')
    else if (a && b) {
      const trust = Math.min(a.confidence, b.confidence) * (1 - 0.2 * skin)
      // In the existing linear-light pipeline the red/blue ratio changes
      // by .014 EV per temp unit, and the magenta axis by .007 per tint.
      const rb = paired ? (a.rb - b.rb) * (1 - paired.weight) + paired.rb * paired.weight : a.rb - b.rb
      const mg = paired ? (a.mg - b.mg) * (1 - paired.weight) + paired.mg * paired.weight : a.mg - b.mg
      const t = allowed.has('temp') ? limit((rb / 0.014) * trust, 35 - 14 * skin) : 0
      temp = limit(edit.values.temp + t, 100) - edit.values.temp
      const m = allowed.has('tint') ? limit((mg * trust + 0.001 * temp) / 0.007, 26 - 11 * skin) : 0
      tint = limit(edit.values.tint + m, 100) - edit.values.tint
    } else result.notes.push('中性色不足，跳过白平衡')
  }
  const profile = source.profile
  const clipped =
    !!profile && profile.whiteLoss > 0.018 && profile.whiteLoss - (reference.profile?.whiteLoss ?? 0) > 0.012
  const dark =
    !!profile && profile.darkLoss > 0.25 && profile.darkLoss - (reference.profile?.darkLoss ?? 0) > 0.14
  const strongCast = mixed || clipped || dark
  if (mixed && !allowed.has('temp') && !allowed.has('tint')) result.notes.push('画面有不同色温，建议检查肤色')
  result.review = strongCast
  if (strongCast)
    result.notice = mixed
      ? '不同区域偏色方向相反，请检查肤色'
      : clipped
        ? '亮部有通道溢出，请检查白色衣料'
        : '暗部层次不足，请检查阴影'
  let guarded = false
  if (clipped) {
    result.notes.push('亮部可能过曝，建议检查白色衣料')
    if (controls.texture && allowed.has('exposure')) {
      // Clipped areas drop out of the middle quantiles. Never brighten
      // those further just because the remaining dark background dominates.
      light = Math.min(light, restore, Math.max(0, -edit.values.exposure))
      if (
        controls.skin &&
        !paired?.uniform &&
        source.skin?.face &&
        reference.skin?.face &&
        source.skin.middle > reference.skin.middle + 9
      ) {
        light = Math.min(light, bound(ev(reference.skin.middle, source.skin.middle), -0.46, 0))
        light = limit(edit.values.exposure + light, 5) - edit.values.exposure
      }
    }
  }
  if (dark) {
    result.notes.push('大面积暗部缺少层次，建议检查阴影')
    if (controls.texture) light = limit(light, 0.6)
  }
  if (controls.texture && profile?.texture) {
    // A verified soft shift has a fixed white point. Guard any extra
    // linear gain and white balance independently.
    const restoring = bound(light, 0, restore)
    const safe = preserveTexture(profile.texture, light - restoring, temp, tint)
    guarded = safe.guarded
    if (guarded) {
      result.notes.push('已减弱亮部增益，保留白衣等纹理')
      light = restoring + safe.light
      temp = safe.temp
      tint = safe.tint
    }
  }
  assign('exposure', light)
  assign('temp', temp)
  assign('tint', tint)
  if (controls.tone && (!paired?.uniform || guarded)) {
    const tone = tonal(reference, source, suggested, allowed.has('contrast'), edit.softExposure)
    const reduced = strongCast ? 0.45 : 1
    const fill = controls.texture ? Math.min(21, Math.max(0, suggested - light) * 19) : 0
    if (tone) {
      assign('contrast', tone.contrast * (1 - 0.4 * skin) * reduced)
      assign('shadows', limit(tone.shadows * (1 - 0.28 * skin) * reduced + fill, 24))
      const high = tone.highlights * (1 - 0.28 * skin) * reduced
      assign('highlights', controls.texture && (guarded || clipped) ? Math.min(high, 0) : high)
    } else if (fill > 0) assign('shadows', fill)
    else result.notes.push('反差过小，跳过影调')
  }
  if (allowed.has('vibrance') && !paired?.uniform) {
    const a = reference.color,
      b = source.color
    if (a !== undefined && b !== undefined && Math.min(a, b) >= 5) {
      assign('vibrance', limit(((a - b) * 72) / Math.max(22, b), 24 - 12 * skin) * (strongCast ? 0.45 : 1))
    } else result.notes.push('可用色彩不足，跳过色彩')
  }
  if (result.fields.length) result.edit = patchValues(edit, changes, false)
  return result
}
