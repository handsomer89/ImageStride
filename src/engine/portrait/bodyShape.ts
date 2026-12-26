import type { Body } from './types.ts'
import {
  along,
  amount,
  distance,
  field,
  midpoint,
  normal,
  region,
  type Landmarks,
  type Subject,
  type XY,
} from './shapeGeometry.ts'

export function body(p: Landmarks, a: Body): Subject | undefined {
  // MediaPipe Pose: the two shoulders and hips determine torso scale and lean.
  const l = p[11],
    r = p[12],
    hipL = p[23],
    hipR = p[24]
  if (!l || !r) return
  const upper = midpoint(l, r)
  const lower = hipL && hipR ? midpoint(hipL, hipR) : undefined
  const shoulderSpan = distance(l, r)
  // A half-length portrait still has meaningful shoulders and upper arms.
  // Never extrapolate a waist or legs below missing hips.
  const h = lower ? distance(upper, lower) : shoulderSpan * 1.35
  if (h < 15) return
  const axis = lower
    ? normal(upper, lower, h)
    : { x: (r.x - l.x) / shoulderSpan, y: (r.y - l.y) / shoulderSpan }
  const span = along(l, r, axis)
  const projected = Math.abs(span)
  if (projected < 0.16 * h || projected > 1.6 * h || projected < 0.65 * shoulderSpan) return
  // Three-quarter views foreshorten the shoulder line. Keep the falloff beyond
  // the torso contour while requiring a consistent shoulder and hip direction.
  const w = Math.max(projected, 0.56 * h)
  const group: Subject = { face: false, fields: [], guards: [] }
  const slim = amount(a.slimBody)
  const ears = p[7] && p[8] ? midpoint(p[7], p[8]) : undefined
  const down = { x: -axis.y, y: axis.x }
  const upright = lower ? 1 : ears ? Math.sign(along(ears, upper, down)) : 0
  const neck = ears ? distance(ears, upper) : 0
  const neckVisible =
    ears && neck > 0.13 * h && neck < 0.85 * h && upright * along(ears, upper, down) > 0.74 * neck
  if (neckVisible)
    field(group, region(upper, axis, 0.82 * w, 0.37 * h), 0, upright * 0.085 * neck * amount(a.neckLength))
  if (lower && hipL && hipR) {
    const hips = along(hipL, hipR, axis)
    if (Math.abs(hips) < 0.13 * h || Math.abs(hips) > 1.5 * w || span * hips <= 0) return
    const center = midpoint(upper, lower)
    group.guards.push(region(center, axis, 0.84 * w, 0.34 * h, 0.48 * h))
    field(group, region(center, axis, 0.84 * w, 0.56 * h, 0.22 * h), 0, 0, -0.14 * slim)
    field(group, region(lower, axis, 0.94 * w, 0.65 * h), 0, 0.055 * h * amount(a.torsoLength))
    field(
      group,
      region(midpoint(upper, lower, 0.64), axis, 0.77 * w, 0.38 * h),
      0,
      0,
      -0.19 * amount(a.waist),
      0.18 * amount(a.waistLength),
    )
  } else {
    group.guards.push(region(upper, axis, 0.85 * w, 0.4 * h))
  }
  function limb(start: XY | undefined, end: XY | undefined, radius: number, shrink: number) {
    if (!start || !end) return
    const length = distance(start, end)
    if (length < 0.16 * h || length > 1.7 * h) return
    const capsule = region(
      midpoint(start, end),
      normal(start, end, length),
      Math.min(radius, length * 0.6),
      0.36 * length,
      0.22 * length,
    )
    group.guards.push(capsule)
    field(group, capsule, 0, 0, -shrink)
  }
  for (const side of [0, 1]) {
    const shoulder = side ? r : l,
      hip = side ? hipR : hipL
    const elbow = p[13 + side],
      wrist = p[15 + side],
      knee = p[25 + side],
      ankle = p[27 + side]
    const sign = Math.sign(along(upper, shoulder, axis))
    // Pose index 11 is the subject's anatomical left, normally on the viewer's
    // right. Keep the pair assigned to the landmark after rotating or flipping.
    const part = (base?: number, other?: number) => amount(side === 0 ? (other ?? base) : base)
    if (ears && neckVisible) {
      const c = midpoint(midpoint(ears, upper, 0.7), shoulder, 0.33)
      field(
        group,
        region(c, axis, 0.22 * w, 0.4 * neck),
        -sign * 0.038 * w * part(a.neckWidth, a.neckWidthRight),
        0,
      )
    }
    field(
      group,
      region(shoulder, axis, 0.4 * w, 0.32 * h),
      -sign * w * (0.065 * part(a.shoulders, a.shouldersRight) + 0.019 * slim),
      -upright * 0.061 * h * part(a.shoulderLift, a.shoulderLiftRight),
    )
    const arm = 0.28 * part(a.arms, a.armsRight) + 0.055 * slim
    limb(shoulder, elbow, 0.235 * w, arm + 0.24 * part(a.upperArm, a.upperArmRight))
    limb(elbow, wrist, 0.175 * w, arm + 0.25 * part(a.forearm, a.forearmRight))
    if (!hip || !lower) continue
    const leg = 0.26 * amount(a.legs) + 0.065 * slim
    limb(hip, knee, 0.31 * w, leg + 0.24 * amount(a.thigh))
    limb(knee, ankle, 0.235 * w, leg + 0.25 * amount(a.calf))
    if (!knee || !ankle || !(a.legLength || a.thighLength || a.calfLength)) continue
    const length = distance(hip, ankle)
    const bend = distance(knee, midpoint(hip, ankle))
    // Avoid stretching across a seated subject, a folded knee or a missing foot.
    if (
      length < 0.78 * h ||
      length > 2.95 * h ||
      bend > 0.34 * w ||
      along(hip, ankle, { x: -axis.y, y: axis.x }) < 0.63 * length
    )
      continue
    const radius = Math.min(0.41 * w, length * 0.22)
    const support = region(midpoint(hip, ankle), normal(hip, ankle, length), radius, radius, 0.5 * length)
    field(group, support, 0, 0.22 * radius * amount(a.legLength), 0, 0, true)
    // Extending only the thigh moves the knee and translates the lower leg.
    // Extending only the calf begins at the knee and leaves the thigh fixed.
    const joint = along(hip, knee, { x: (ankle.x - hip.x) / length, y: (ankle.y - hip.y) / length }) / length
    if (joint > 0.25 && joint < 0.75) {
      field(group, support, 0, 0.15 * radius * amount(a.thighLength), 0, 0, true, 0, joint)
      field(group, support, 0, 0.15 * radius * amount(a.calfLength), 0, 0, true, joint, 1)
    }
  }
  return group
}
