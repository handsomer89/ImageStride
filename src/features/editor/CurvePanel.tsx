import { locale, tr } from '../../i18n/index'
import { useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react'
import { RotateCcw, Trash2 } from 'lucide-react'
import { full } from '../../core/cropGeometry.ts'
import type { Crop } from '../../core/model.ts'
import { plotCurve } from '../../engine/curveSpline.ts'
import {
  channels,
  orderedPoints,
  type Channel,
  type CurvePoint,
  type Curves,
} from '../../engine/curves.ts'
import { lumaCode } from '../../engine/luma.ts'
import './curves.css'

type Props = {
  curves?: Curves
  preview?: HTMLCanvasElement | null
  crop: Crop | null
  onChange: (curves: Curves | undefined, commit: boolean) => void
}
const names = { rgb: 'RGB', red: '红', green: '绿', blue: '蓝' }
function channelName(channel: Channel) {
  // 明度 in the HSL mixer is Lightness. This curve has a separate name.
  if (channel === 'luma') return locale() === 'en-US' ? 'Luma' : '明度'
  return tr(names[channel])
}
const colors = { rgb: '#ebedf1', red: '#fc6f68', green: '#68d994', blue: '#68a0ff', luma: '#f5cb7c' }
const styles: Record<string, CurvePoint[]> = {
  柔和: [
    [0, 0],
    [64, 78],
    [192, 181],
    [255, 255],
  ],
  对比: [
    [0, 0],
    [64, 45],
    [128, 128],
    [192, 211],
    [255, 255],
  ],
  褪色: [
    [0, 26],
    [82, 84],
    [187, 197],
    [255, 245],
  ],
}

function pointAt(e: MouseEvent<SVGSVGElement>): CurvePoint {
  // The SVG viewBox leaves room for endpoint handles on all four edges.
  const matrix = e.currentTarget.getScreenCTM()!
  const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse())
  return [Math.round(p.x), 255 - Math.round(p.y)]
}

function nearest(points: CurvePoint[], [x, y]: CurvePoint) {
  return points.findIndex(([px, py]) => Math.hypot(px - x, py - y) <= 9)
}

function move(points: CurvePoint[], index: number, [x, y]: CurvePoint) {
  const left = index ? points[index - 1][0] + 1 : 0
  const right = index < points.length - 1 ? points[index + 1][0] - 1 : 255
  const next = points.slice()
  next[index] = [Math.max(left, Math.min(right, x)), Math.max(0, Math.min(255, y))]
  return next
}

function path(points: CurvePoint[]) {
  return 'M' + Array.from(plotCurve(points), (y, x) => x + ',' + (255 - y).toFixed(2)).join(' L')
}

// Sample the displayed preview, never the full RAW. Nearest samples keep
// adjacent saturated colours separate instead of inventing a new midpoint.
function lumaHistogram(image: HTMLCanvasElement, crop: Crop) {
  if (!image.width || !image.height) return
  const w = image.width * crop.w
  const h = image.height * crop.h
  const thumb = document.createElement('canvas')
  const scale = Math.min(1, 320 / Math.max(w, h))
  thumb.width = Math.max(1, Math.round(w * scale))
  thumb.height = Math.max(1, Math.round(h * scale))
  const ctx = thumb.getContext('2d', { willReadFrequently: true })
  if (!ctx) return
  ctx.imageSmoothingEnabled = false
  ctx.drawImage(image, image.width * crop.x, image.height * crop.y, w, h, 0, 0, thumb.width, thumb.height)
  const { data } = ctx.getImageData(0, 0, thumb.width, thumb.height)
  const bins = new Uint32Array(256)
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3]) bins[Math.round(lumaCode(data[i], data[i + 1], data[i + 2]))]++
  }
  const peak = Math.max(1, ...bins)
  let d = 'M0,255'
  for (let i = 0; i < bins.length; i++)
    d += ' L' + i + ',' + (255 - 217 * Math.sqrt(bins[i] / peak)).toFixed(1)
  return d + ' L255,255Z'
}

function LumaHistogram({ preview, crop }: Pick<Props, 'preview' | 'crop'>) {
  const [d, setPath] = useState<string>()
  useLayoutEffect(() => {
    // The parent omits transient drag frames. Keep the previous chart until
    // a stable preview arrives, but clear it while switching photographs.
    if (preview !== undefined) setPath(preview ? lumaHistogram(preview, crop ?? full) : undefined)
  }, [preview, crop])
  return d ? (
    <path role="img" aria-label={tr('明度直方图 · 当前预览')} d={d} fill="#d0d6de" opacity=".24" />
  ) : null
}

type Drag = { id: number; index: number; points: CurvePoint[]; start?: Curves; changed: boolean }

export default function CurvePanel({ curves, preview, crop, onChange }: Props) {
  const [channel, setChannel] = useState<Channel>('rgb')
  const [selection, select] = useState(0)
  const dragging = useRef<Drag | null>(null)
  const points = orderedPoints(curves?.[channel])
  const active = Math.min(selection, points.length - 1)
  const [x, y] = points[active]

  function update(next: CurvePoint[], commit: boolean) {
    const value = { ...curves }
    if (next.length === 2 && next[0][0] === 0 && next[0][1] === 0 && next[1][0] === 255 && next[1][1] === 255)
      delete value[channel]
    else if (!next.length) delete value[channel]
    else value[channel] = next
    onChange(Object.keys(value).length ? value : undefined, commit)
  }

  function remove(i: number) {
    if (i <= 0 || i >= points.length - 1) return
    update(
      points.filter((_, index) => index !== i),
      true,
    )
    select(i - 1)
  }

  function startDrag(e: PointerEvent<SVGSVGElement>) {
    if (e.button !== 0 || dragging.current) return
    const target = pointAt(e)
    let index = nearest(points, target)
    let next = points
    if (index < 0) {
      // A duplicate input would have ambiguous output. Move the existing
      // point instead, including the black/white endpoints.
      index = points.findIndex(([px]) => px === target[0])
      if (index < 0) {
        index = points.findIndex(([px]) => px > target[0])
        if (index <= 0) index = index === 0 ? 0 : points.length - 1
        else {
          next = points.slice()
          next.splice(index, 0, target)
        }
      }
      next = move(next, index, target)
      update(next, false)
    }
    select(index)
    e.currentTarget.focus()
    e.currentTarget.setPointerCapture(e.pointerId)
    dragging.current = { id: e.pointerId, index, points: next, start: curves, changed: next !== points }
  }

  function endDrag(e: PointerEvent<SVGSVGElement>, cancel = false) {
    const drag = dragging.current
    if (drag?.id !== e.pointerId) return
    dragging.current = null
    if (!drag.changed) return
    if (cancel) onChange(drag.start, true)
    else update(drag.points, true)
  }

  return (
    <div className="cv-panel">
      <div className="panel-title">
        {tr('曲线')}
        <button
          title={tr('重置全部曲线')}
          aria-label={tr('重置全部曲线')}
          disabled={!curves}
          onClick={() => {
            select(0)
            onChange(undefined, true)
          }}
        >
          <RotateCcw size={15} />
        </button>
      </div>
      <div className="cv-body">
        <div className="cv-channels" role="group" aria-label={tr('曲线通道')}>
          {channels.map((c) => (
            <button
              key={c}
              aria-pressed={channel === c}
              title={c === 'luma' ? tr('调整明暗，尽量保持色相与饱和度') : tr('{0}通道', channelName(c))}
              onClick={() => {
                setChannel(c)
                select(0)
              }}
            >
              <i style={{ background: colors[c] }} />
              {channelName(c)}
              {curves?.[c] && <b />}
            </button>
          ))}
        </div>
        <div className="cv-plot">
          <svg
            viewBox="-7 -7 269 269"
            tabIndex={0}
            aria-label={tr('{0} 曲线控制点', channelName(channel))}
            onPointerDown={startDrag}
            onPointerMove={(e) => {
              const drag = dragging.current
              if (drag?.id !== e.pointerId) return
              drag.points = move(drag.points, drag.index, pointAt(e))
              drag.changed = true
              update(drag.points, false)
            }}
            onPointerUp={(e) => endDrag(e)}
            onPointerCancel={(e) => endDrag(e, true)}
            onLostPointerCapture={(e) => endDrag(e)}
            onContextMenu={(e) => {
              e.preventDefault()
              remove(nearest(points, pointAt(e)))
            }}
            onKeyDown={(e) => {
              const step = e.shiftKey ? 10 : 1
              if (e.key === 'Delete' || e.key === 'Backspace') remove(active)
              else if (e.key === 'ArrowUp') update(move(points, active, [x, y + step]), true)
              else if (e.key === 'ArrowDown') update(move(points, active, [x, y - step]), true)
              else if (e.key === 'ArrowLeft') update(move(points, active, [x - step, y]), true)
              else if (e.key === 'ArrowRight') update(move(points, active, [x + step, y]), true)
              else return
              e.preventDefault()
              e.stopPropagation()
            }}
          >
            {channel === 'luma' && <LumaHistogram preview={preview} crop={crop} />}
            <g stroke="#404247" strokeWidth=".8" fill="none">
              <rect width="255" height="255" />
              {[63.75, 127.5, 191.25].map((n) => (
                <path key={n} d={'M0 ' + n + 'H255 M' + n + ' 0V255'} />
              ))}
              <path stroke="#67696f" strokeDasharray="4 4" d="M0 255L255 0" />
            </g>
            {channels.map(
              (c) =>
                c !== channel &&
                curves?.[c] && (
                  <path key={c} d={path(curves[c])} opacity=".45" stroke={colors[c]} fill="none" />
                ),
            )}
            <path d={path(points)} stroke={colors[channel]} fill="none" strokeWidth="1.8" />
            {points.map(([px, py], i) => (
              <circle
                key={i}
                cx={px}
                cy={255 - py}
                r={active === i ? 5 : 4}
                stroke={active === i ? 'var(--accent)' : colors[channel]}
                strokeWidth="1.6"
                fill={active === i ? 'var(--accent)' : '#1b1c1f'}
              />
            ))}
          </svg>
        </div>
        <div className="cv-values">
          {['输入', '输出'].map((label, axis) => (
            <label key={label}>
              {tr(label)}
              <input
                key={channel + ':' + active + ':' + points[active][axis]}
                type="number"
                min={0}
                max={255}
                aria-label={tr('曲线{0}', tr(label))}
                defaultValue={points[active][axis]}
                onBlur={(e) => {
                  const n = Math.round(e.target.valueAsNumber)
                  e.target.value = String(points[active][axis])
                  if (Number.isFinite(n) && n !== points[active][axis])
                    update(move(points, active, axis ? [x, n] : [n, y]), true)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') e.currentTarget.value = String(points[active][axis])
                  if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur()
                }}
              />
            </label>
          ))}
          <button
            title={tr('删除控制点')}
            aria-label={tr('删除控制点')}
            disabled={active === 0 || active === points.length - 1}
            onClick={() => remove(active)}
          >
            <Trash2 size={15} />
          </button>
        </div>
        <div className="cv-styles">
          <button
            onClick={() => {
              select(0)
              update([], true)
            }}
          >
            {tr('线性')}
          </button>
          {Object.entries(styles).map(([name, points]) => (
            <button
              key={name}
              onClick={() => {
                select(1)
                update(points, true)
              }}
            >
              {tr(name === '对比' && locale() === 'en-US' ? '对比度' : name)}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
