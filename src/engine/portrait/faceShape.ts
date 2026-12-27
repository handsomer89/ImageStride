import type { Shape } from './types.ts'
import {
  along,
  amount,
  distance,
  field,
  midpoint,
  region,
  type Landmarks,
  type Subject,
  type XY,
} from './shapeGeometry.ts'

export function face(p: Landmarks, a: Shape): Subject | undefined {
  const left = p[234],
    right = p[454],
    top = p[10],
    chin = p[152]
  if (!left || !right || !top || !chin) return
  const w = distance(left, right),
    h = distance(top, chin)
  if (w < 14 || w < 0.43 * h || w > 1.45 * h) return
  const axis = { x: (right.x - left.x) / w, y: (right.y - left.y) / w }
  const vertical = along(top, chin, { x: -axis.y, y: axis.x })
  const center = midpoint(top, chin),
    cheeks = midpoint(left, right)
  if (Math.abs(vertical) < 0.72 * h || distance(center, cheeks) > 0.33 * h) return
  const group: Subject = { face: true, fields: [], guards: [region(center, axis, 0.69 * w, 0.7 * h)] }
  const place = (point: XY, dx: number) => ({ x: point.x + axis.x * dx, y: point.y + axis.y * dx })
  const add = (c: XY, rx: number, ry: number, dx: number, dy: number, sx = 0, sy = 0) =>
    field(group, region(c, axis, rx, ry), dx, dy, sx, sy)
  // Only use the visible side when detection is partial or strongly foreshortened.
  const sidePoint = (i: number, side: number) => {
    const q = p[i]
    if (q && distance(q, center) < 0.73 * h && along(cheeks, q, axis) * side > 0.12 * w) return q
  }
  const small = -0.085 * amount(a.smallFace)
  add(center, 0.87 * w, 0.82 * h, 0, 0, small, small)
  add(midpoint(top, chin, 0.55), 0.52 * w, 0.29 * h, 0, 0, 0, 0.15 * amount(a.midFace))
  add(midpoint(top, chin, 0.82), 0.51 * w, 0.33 * h, 0, 0, 0, 0.14 * amount(a.lowerFace))
  add(midpoint(top, chin, 0.94), 0.63 * w, 0.34 * h, 0, 0.035 * h * amount(a.jawLength))
  add(chin, 0.33 * w, 0.24 * h, 0, 0.045 * h * amount(a.chin) + 0.022 * h * amount(a.vFace))
  // Preserve the old full-width edit for the shared component. Only the
  // difference is side-specific, avoiding a jump when unlocking the slider.
  const leftHeight = amount(a.forehead)
  const rightHeight = amount(a.foreheadRight ?? a.forehead)
  const sharedHeight =
    leftHeight * rightHeight > 0
      ? Math.sign(leftHeight) * Math.min(Math.abs(leftHeight), Math.abs(rightHeight))
      : 0
  add(top, 0.57 * w, 0.31 * h, 0, -0.047 * h * sharedHeight)

  for (const sign of [-1, 1]) {
    // Side follows the landmark index even when the image is mirrored.
    const id = (l: number, r: number) => (sign > 0 ? r : l)
    const side = (base?: number, override?: number) => amount(sign > 0 ? (override ?? base) : base)
    const contour = (l: number, r: number, width: number, height: number, x: number) => {
      const q = sidePoint(id(l, r), sign)
      if (q) add(q, width * w, height * h, sign * x * w, 0)
    }
    contour(132, 361, 0.28, 0.32, -0.052 * side(a.slimFace, a.slimFaceRight))
    contour(172, 397, 0.24, 0.21, -0.046 * side(a.jaw, a.jawRight) - 0.027 * amount(a.vFace))
    contour(127, 356, 0.22, 0.19, 0.036 * side(a.temple, a.templeRight))
    contour(93, 323, 0.22, 0.18, -0.039 * side(a.cheekbone, a.cheekboneRight))
    contour(234, 454, 0.41, 0.52, 0.052 * side(a.faceWidth, a.faceWidthRight))
    contour(21, 251, 0.32, 0.23, 0.044 * side(a.foreheadWidth, a.foreheadWidthRight))
    const heightDelta = (sign > 0 ? rightHeight : leftHeight) - sharedHeight
    if (heightDelta) add(place(top, sign * 0.19 * w), 0.38 * w, 0.31 * h, 0, -0.047 * h * heightDelta)
    const jaw = sidePoint(id(172, 397), sign)
    if (jaw)
      add(
        midpoint(chin, jaw, 0.43),
        0.21 * w,
        0.15 * h,
        -sign * 0.033 * w * side(a.chinPoint, a.chinPointRight),
        0,
      )

    // The brow arch and the brow tail are independent. Thickness scales
    // about the midpoint between the upper and lower brow boundaries.
    const tail = sidePoint(id(70, 300), sign),
      head = p[id(107, 336)]
    const peak = p[id(105, 334)],
      under = p[id(52, 282)]
    if (tail && head && peak && under) {
      const len = sign * along(head, tail, axis)
      const arc = midpoint(peak, under)
      if (len > 0.11 * w && len < 0.49 * w && distance(midpoint(head, tail), arc) < 0.47 * len) {
        add(
          arc,
          0.85 * len,
          0.32 * len,
          -sign * 0.075 * len * side(a.browDistance, a.browDistanceRight),
          -0.082 * len * side(a.browHeight, a.browHeightRight),
          0,
          0.34 * side(a.browThickness, a.browThicknessRight),
        )
        add(tail, 0.54 * len, 0.38 * len, 0, 0.098 * len * side(a.browTilt, a.browTiltRight))
        add(arc, 0.4 * len, 0.3 * len, 0, -0.085 * len * side(a.browArch, a.browArchRight))
      }
    }
    const outer = sidePoint(id(33, 263), sign),
      inner = p[id(133, 362)]
    if (!outer || !inner) continue
    const eye = distance(inner, outer)
    if (eye < 0.06 * w || eye > 0.33 * w || sign * along(inner, outer, axis) < 0.65 * eye) continue
    const expand = 0.21 * side(a.eyeSize, a.eyeSizeRight)
    const middle = midpoint(inner, outer)
    add(
      middle,
      1.02 * eye,
      0.7 * eye,
      sign * 0.14 * eye * side(a.eyeDistance, a.eyeDistanceRight),
      -0.11 * eye * side(a.eyePosition, a.eyePositionRight),
      expand + 0.22 * side(a.eyeWidth, a.eyeWidthRight),
      expand + 0.29 * side(a.eyeHeight, a.eyeHeightRight),
    )
    add(
      outer,
      0.59 * eye,
      0.55 * eye,
      sign * 0.11 * eye * side(a.outerCorner, a.outerCornerRight),
      -0.115 * eye * side(a.eyeTilt, a.eyeTiltRight),
    )
    add(inner, 0.43 * eye, 0.4 * eye, -sign * 0.09 * eye * side(a.innerCorner, a.innerCornerRight), 0)
    const upper = p[id(159, 386)],
      lower = p[id(145, 374)],
      iris = p[id(468, 473)]
    if (!upper || !lower || distance(upper, lower) < 0.09 * eye || distance(lower, middle) > 0.38 * eye)
      continue
    add(lower, 0.54 * eye, 0.29 * eye, 0, 0.074 * eye * side(a.lowerLid, a.lowerLidRight))
    if (iris && distance(iris, middle) < 0.32 * eye) {
      const irisScale = 0.26 * side(a.irisSize, a.irisSizeRight)
      add(iris, 0.34 * eye, 0.3 * eye, 0, 0, irisScale, irisScale)
    }
  }

  const nose = p[1],
    wingL = p[98],
    wingR = p[327]
  if (nose && wingL && wingR && distance(nose, center) < 0.33 * w) {
    const span = along(wingL, wingR, axis)
    const base = midpoint(wingL, wingR)
    if (span > 0.065 * w && span < 0.36 * w && distance(base, nose) < span) {
      add(base, span, 0.15 * h, 0, 0.024 * h * amount(a.noseLength), -0.23 * amount(a.noseWidth))
      const bridge = p[6]
      if (bridge && distance(bridge, nose) < 0.43 * h) {
        const mid = midpoint(bridge, base)
        const scale = 0.16 * amount(a.noseSize)
        add(
          mid,
          0.27 * w,
          0.26 * h,
          0.025 * w * amount(a.noseShift),
          -0.023 * h * amount(a.nosePosition),
          scale,
          scale,
        )
        add(midpoint(bridge, nose, 0.36), 0.13 * w, 0.16 * h, 0, 0, 0.27 * amount(a.noseBridge))
      }
      const tip = 0.24 * amount(a.noseTip)
      add(nose, 0.48 * span, 0.49 * span, 0, 0, tip, tip)
    }
  }

  const lipL = p[61],
    lipR = p[291]
  if (lipL && lipR && distance(center, midpoint(lipL, lipR)) < 0.42 * h) {
    const mouth = along(lipL, lipR, axis)
    if (mouth > 0.12 * w && mouth < 0.6 * w) {
      const middle = midpoint(lipL, lipR)
      const expand = 0.17 * amount(a.mouthSize)
      add(
        middle,
        0.92 * mouth,
        0.51 * mouth,
        0.09 * mouth * amount(a.mouthShift),
        0.085 * mouth * amount(a.mouthPosition),
        expand + 0.19 * amount(a.mouthWidth),
        expand,
      )
      const topLip = p[0],
        upper = p[13],
        lower = p[14],
        bottom = p[17],
        noseBase = p[2]
      for (const sign of [-1, 1]) {
        const corner = sign > 0 ? lipR : lipL
        add(
          corner,
          0.41 * mouth,
          0.38 * mouth,
          0,
          -mouth * (0.085 * amount(a.smile) + sign * 0.067 * amount(a.mouthTilt)),
        )
        if (
          upper &&
          lower &&
          distance(upper, lower) > 0.028 * mouth &&
          distance(upper, middle) < 0.39 * mouth
        ) {
          const drop = amount(sign > 0 ? (a.gumCoverRight ?? a.gumCover) : a.gumCover)
          add(midpoint(upper, corner, 0.41), 0.36 * mouth, 0.17 * mouth, 0, 0.043 * mouth * drop)
        }
      }
      if (
        topLip &&
        upper &&
        distance(topLip, middle) < 0.42 * mouth &&
        distance(upper, topLip) < 0.25 * mouth
      ) {
        add(
          midpoint(topLip, upper),
          0.58 * mouth,
          0.21 * mouth,
          0,
          -0.025 * mouth * amount(a.upperLip),
          0,
          0.25 * amount(a.upperLip),
        )
        add(topLip, 0.23 * mouth, 0.17 * mouth, 0, -0.042 * mouth * amount(a.cupidBow))
        if (noseBase && distance(noseBase, topLip) < 0.22 * h)
          add(
            midpoint(noseBase, topLip),
            0.28 * w,
            0.14 * h,
            0,
            0.018 * h * amount(a.philtrum),
            0,
            0.13 * amount(a.philtrum),
          )
      }
      if (
        bottom &&
        lower &&
        distance(bottom, middle) < 0.43 * mouth &&
        distance(bottom, lower) < 0.25 * mouth
      )
        add(
          midpoint(lower, bottom),
          0.56 * mouth,
          0.23 * mouth,
          0,
          0.023 * mouth * amount(a.lowerLip),
          0,
          0.26 * amount(a.lowerLip),
        )
    }
  }
  if (vertical < 0) for (const f of group.fields) f.dy = -f.dy
  return group
}
