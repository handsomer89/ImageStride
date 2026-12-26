import { type HealingPoint as Point, type HealingStroke } from '../../engine/healing/index'
import { screen, type Frame } from './viewport'
import { inFrame } from './session'

import { guideColor } from '../appearance/theme'
const cyan = '#70e5e8'
function mark(ctx: CanvasRenderingContext2D, p: Point, r: number, color: string, cross = false) {
  ctx.beginPath()
  ctx.arc(p.x, p.y, r, 0, Math.PI * 2)
  if (cross) {
    ctx.moveTo(p.x - r - 4, p.y)
    ctx.lineTo(p.x + r + 4, p.y)
    ctx.moveTo(p.x, p.y - r - 4)
    ctx.lineTo(p.x, p.y + r + 4)
  }
  ctx.strokeStyle = '#101115bb'
  ctx.lineWidth = 3
  ctx.stroke()
  ctx.strokeStyle = color
  ctx.lineWidth = 1.25
  ctx.stroke()
}

type Guides = {
  lasso?: boolean
  contour?: Point[]
  cursor?: Point
  sample?: Point
  pin?: Point
  target?: Point
  action?: HealingStroke
  radius: number
  feather: number
  picking: boolean
}

// During a drag the stamp shows the live sample footprint. Healing and
// removal show the painted coverage until their complete boundary is known.
export function drawGuides(
  ctx: CanvasRenderingContext2D,
  image: HTMLCanvasElement,
  frame: Frame,
  { cursor, sample, pin, target, action, radius, feather, picking, lasso, contour }: Guides,
) {
  const gold = guideColor()
  const r = radius * frame.scale
  function outline(points: Point[], color: string, dx = 0, dy = 0) {
    ctx.save()
    ctx.beginPath()
    for (const p of points) {
      const q = screen(p, frame)
      ctx.lineTo(q.x + dx, q.y + dy)
    }
    ctx.closePath()
    ctx.lineWidth = 2.3
    ctx.strokeStyle = '#11131888'
    ctx.stroke()
    ctx.setLineDash([4, 3])
    ctx.lineWidth = 1.3
    ctx.strokeStyle = color
    ctx.stroke()
    ctx.restore()
  }
  if (contour) {
    outline(contour, gold)
    if (pin && target)
      outline(contour, cyan, (pin.x - target.x) * frame.width, (pin.y - target.y) * frame.height)
  }
  if (action) {
    ctx.save()
    ctx.beginPath()
    ctx.rect(frame.x, frame.y, frame.width, frame.height)
    ctx.clip()
    const points = action.points
    const a = screen(points[0], frame)
    ctx.lineWidth = 2 * r
    ctx.lineCap = ctx.lineJoin = 'round'
    const live = action.mode === 'clone' && action.source
    ctx.fillStyle = ctx.strokeStyle = live ? 'white' : '#ff684d'
    ctx.globalAlpha = live ? action.opacity : 0.44
    ctx.beginPath()
    if (action.lasso) {
      ctx.moveTo(a.x, a.y)
      for (const p of points) {
        const q = screen(p, frame)
        ctx.lineTo(q.x, q.y)
      }
      ctx.closePath()
      ctx.fill('evenodd')
      ctx.globalAlpha = 1
      outline(points, gold)
    } else if (points.length === 1) {
      ctx.arc(a.x, a.y, r, 0, Math.PI * 2)
      ctx.fill()
    } else {
      ctx.moveTo(a.x, a.y)
      for (const p of points) {
        const b = screen(p, frame)
        ctx.lineTo(b.x, b.y)
      }
      ctx.stroke()
    }
    if (live) {
      const src = screen(live, frame)
      ctx.globalCompositeOperation = 'source-in'
      ctx.globalAlpha = 1
      ctx.drawImage(image, frame.x + a.x - src.x, frame.y + a.y - src.y, frame.width, frame.height)
    }
    ctx.restore()
  }
  if (pin && target) {
    const start = screen(pin, frame),
      end = screen(target, frame)
    ctx.save()
    ctx.lineWidth = 1.4
    ctx.setLineDash([4, 4])
    ctx.strokeStyle = '#f5f6f7da'
    ctx.shadowColor = '#111318'
    ctx.shadowBlur = 2
    ctx.beginPath()
    ctx.moveTo(start.x, start.y)
    ctx.lineTo(end.x, end.y)
    ctx.stroke()
    ctx.restore()
    mark(ctx, end, 5.5, gold)
    mark(ctx, start, 7, cyan, true)
  }
  if (sample && inFrame(sample) && !picking)
    mark(ctx, screen(sample, frame), Math.max(5, Math.min(r, 11)), cyan, true)
  if (!cursor) return
  const p = screen(cursor, frame)
  if (picking || lasso) {
    mark(ctx, p, picking ? 8 : 4, picking ? cyan : gold, true)
    return
  }
  mark(ctx, p, Math.max(r, 2), 'white')
  if (feather > 0.08 && r > 12 && r * (1 - feather) > 2) {
    ctx.beginPath()
    ctx.arc(p.x, p.y, r * (1 - feather), 0, Math.PI * 2)
    ctx.strokeStyle = '#ffffffaa'
    ctx.lineWidth = 1
    ctx.setLineDash([3, 4])
    ctx.stroke()
    ctx.setLineDash([])
  }
}
