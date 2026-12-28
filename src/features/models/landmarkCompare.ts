import { tr } from '../../i18n/index.ts'
import { analyze } from '../../engine/portrait/detect.ts'
import { supportedBody } from '../../engine/portrait/shape.ts'
import { midpoint, pixels, type XY } from '../../engine/portrait/shapeGeometry.ts'
import type { Point } from '../../engine/portrait/types'
import { guideColor } from '../appearance/theme.ts'

type Feature = 'faces' | 'pose'
type Context = CanvasRenderingContext2D
const mint = '#61f6d5'
const outline = 'rgba(12, 17, 24, 0.85)'

function planFor(feature: Feature, id: string) {
  if (feature === 'faces' && (id === 'group' || id === 'base'))
    return { face: true, group: id === 'group', pose: undefined }
  if (feature === 'pose' && (id === 'lite' || id === 'heavy'))
    return { face: false, group: false, pose: id === 'heavy' ? 'pose-heavy' : 'pose-lite' } as const
  throw Error('所选算法与识别类型不匹配')
}

// Both candidates use the very same palette. The difference view then
// highlights changes to the landmarks instead of a change in ink colour.
function trace(ctx: Context, color: string, weight: number) {
  ctx.strokeStyle = outline
  ctx.lineWidth = weight * 1.9
  ctx.stroke()
  ctx.strokeStyle = color
  ctx.lineWidth = weight
  ctx.stroke()
}
function dot(ctx: Context, p: XY | undefined, color: string, radius: number) {
  if (!p) return
  ctx.beginPath()
  ctx.arc(p.x, p.y, radius, 0, 2 * Math.PI)
  ctx.strokeStyle = outline
  ctx.lineWidth = radius * 0.85
  ctx.stroke()
  ctx.fillStyle = color
  ctx.fill()
}

function markFace(ctx: Context, row: Point[], unit: number) {
  const { width, height } = ctx.canvas
  const p = pixels(row, width, height)
  const visible = p.slice(0, 468).filter((v): v is XY => !!v)
  if (!visible.length) return
  const xs = visible.map((v) => v.x),
    ys = visible.map((v) => v.y)
  const left = Math.min(...xs),
    top = Math.min(...ys)
  const right = Math.max(...xs),
    bottom = Math.max(...ys)
  const span = Math.min(right - left, bottom - top)
  const pad = Math.max(2, span * 0.06)
  const w = Math.min(unit * 2, Math.max(1.2, span * 0.032))
  const arm = Math.min(22 * unit, 0.2 * span + 1)
  ctx.beginPath()
  for (const dx of [1, -1]) {
    const x = dx > 0 ? Math.max(w, left - pad) : Math.min(width - w - 1, right + pad)
    for (const dy of [1, -1]) {
      const y = dy > 0 ? Math.max(w, top - pad) : Math.min(height - w - 1, bottom + pad)
      ctx.moveTo(x + dx * arm, y)
      ctx.lineTo(x, y)
      ctx.lineTo(x, y + dy * arm)
    }
  }
  trace(ctx, guideColor(), w)
  // Use the same eye centres as the matching pipeline. Avoid covering a
  // tiny face with five overlapping markers in large group portraits.
  if (span < 28 * unit) return
  const eye = (a: number, b: number) => (p[a] && p[b] ? midpoint(p[a]!, p[b]!) : undefined)
  const r = Math.min(2.9 * unit, span * 0.04)
  for (const v of [eye(33, 133), eye(263, 362), p[1], p[61], p[291]]) dot(ctx, v, mint, r)
}

const chains = [
  [15, 13, 11, 12, 14, 16],
  [11, 23, 24, 12],
  [23, 25, 27],
  [24, 26, 28],
]
const joints = new Set(chains.flat())
function markPose(ctx: Context, row: Point[], unit: number) {
  // The same visibility threshold and frame bounds as the reshaping tools.
  const p = pixels(row, ctx.canvas.width, ctx.canvas.height)
  ctx.beginPath()
  for (const chain of chains) {
    let last: XY | undefined
    for (const index of chain) {
      const next = p[index]
      if (last && next) {
        ctx.moveTo(last.x, last.y)
        ctx.lineTo(next.x, next.y)
      }
      last = next
    }
  }
  trace(ctx, mint, 1.8 * unit)
  const accent = guideColor()
  for (const index of joints) dot(ctx, p[index], accent, 3.4 * unit)
}

export async function compareLandmarks(
  image: HTMLCanvasElement,
  feature: Feature,
  id: string,
  gpu: boolean,
  signal: AbortSignal,
): Promise<{ image: ImageData; summary: string }> {
  signal.throwIfAborted()
  const { points, groupFailed } = await analyze(image, gpu, { plan: planFor(feature, id) })
  signal.throwIfAborted()
  if (groupFailed) throw Error('合照增强运行失败，请重试或检查模型')
  const { width, height } = image
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(image, 0, 0)
  ctx.lineCap = ctx.lineJoin = 'round'
  ctx.translate(0.5, 0.5)
  const unit = Math.max(1, Math.max(width, height) / 960)
  let summary: string
  if (feature === 'faces') {
    for (const face of points.faces) markFace(ctx, face, unit)
    summary = tr('定位 {0} 张脸', points.faces.length)
  } else {
    const count = (key: 'waist' | 'legs') =>
      points.bodies.filter((body) => supportedBody(body, width, height, key)).length
    for (const pose of points.bodies) markPose(ctx, pose, unit)
    summary = tr('{0} 个姿态', points.bodies.length)
    if (points.bodies.length)
      summary += tr(' · 可瘦腰 {0} 人 · 可瘦腿 {1} 人', count('waist'), count('legs'))
  }
  return { image: ctx.getImageData(0, 0, width, height), summary }
}
