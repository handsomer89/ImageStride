import { tr } from '../../i18n/index'
import { useEffect, useId, useRef, useState, type PointerEvent } from 'react'
import { reliefGuide, type LightingEdit, type Light } from '../../engine/lighting'

type Aim = { angle: number; elevation: number }
type CompassProps = {
  light: Light
  adjust: (aim: Aim, commit: boolean) => void
  cancel: () => void
}

export function Compass({ light, adjust, cancel }: CompassProps) {
  const gradient = useId()
  const pointer = useRef<number | null>(null)
  const r = Math.cos((light.elevation * Math.PI) / 180)
  const x = Math.cos((light.angle * Math.PI) / 180) * r
  const y = Math.sin((light.angle * Math.PI) / 180) * r
  function aim(e: PointerEvent<HTMLButtonElement>, done: boolean) {
    if (pointer.current !== e.pointerId) return
    const rect = e.currentTarget.getBoundingClientRect()
    const dx = ((e.clientX - rect.left - rect.width / 2) * 68) / rect.width
    const dy = ((e.clientY - rect.top - rect.height / 2) * 68) / rect.height
    const distance = Math.min(1, Math.hypot(dx, dy) / 28)
    adjust(
      {
        angle: distance > 0.02 ? Math.round((Math.atan2(dy, dx) * 180) / Math.PI) : light.angle,
        elevation: Math.round((Math.acos(distance) * 180) / Math.PI),
      },
      done,
    )
    if (done) pointer.current = null
  }
  return (
    <button
      className="il-compass"
      aria-label={tr('拖动光球调整光向')}
      title={tr('拖动光球调整方位和高度，中心为正面光。方向键微调。')}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 10 : 1
        const angle = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0
        const elevation = e.key === 'ArrowUp' ? step : e.key === 'ArrowDown' ? -step : 0
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          e.stopPropagation()
          adjust({ angle: -90, elevation: 90 }, true)
        }
        if (angle || elevation) {
          e.preventDefault()
          e.stopPropagation()
          adjust(
            {
              angle: ((light.angle + angle + 540) % 360) - 180,
              elevation: Math.min(90, Math.max(0, light.elevation + elevation)),
            },
            true,
          )
        }
      }}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return
        pointer.current = event.pointerId
        event.currentTarget.setPointerCapture(event.pointerId)
        aim(event, false)
      }}
      onPointerMove={(e) => aim(e, false)}
      onPointerUp={(e) => aim(e, true)}
      onLostPointerCapture={() => {
        if (pointer.current !== null) {
          pointer.current = null
          cancel()
        }
      }}
    >
      <svg viewBox="0 0 68 68" focusable={false} aria-hidden>
        <defs>
          <radialGradient id={gradient} cx={0.5 + x * 0.39} cy={0.5 + y * 0.39} r=".81">
            <stop stopColor="#fffde7" />
            <stop offset=".21" stopColor="#d7c9ad" />
            <stop offset=".57" stopColor="#655e57" />
            <stop offset=".89" stopColor="#1e1e22" />
          </radialGradient>
        </defs>
        <circle cx="34" cy="34" r="31" fill="#15161a" stroke="#4b4c52" />
        <circle cx="34" cy="34" r="27" fill={'url(#' + gradient + ')'} />
        <path d="M34 5V63 M5 34H63" stroke="#ffffff42" strokeDasharray="2 3" />
        <circle
          cx={34 + x * 28}
          cy={34 + y * 28}
          r="4.5"
          fill="var(--accent)"
          stroke="#15171b"
          strokeWidth="1.6"
        />
      </svg>
    </button>
  )
}

type Props = {
  original: HTMLCanvasElement
  value: LightingEdit
  selected: number
  select: (i: number) => void
  move: (i: number, x: number, y: number, commit: boolean) => void
  cancel: () => void
}

export function LightMap({ original, value, selected, select, move, cancel }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [mode, view] = useState(0)
  const marker = useRef<{ id: number; i: number; x: number; y: number } | null>(null)
  const ratio = Math.min(267 / original.width, 174 / original.height)
  const width = Math.max(1, Math.round(original.width * ratio)),
    height = Math.max(1, Math.round(original.height * ratio))
  const visible = value.useDepth && value.depth ? mode : 0
  useEffect(() => {
    const ctx = canvas.current!.getContext('2d')!
    ctx.clearRect(0, 0, width, height)
    if (visible && value.depth)
      ctx.putImageData(reliefGuide(value.depth, { width, height }, value.relief, visible === 2), 0, 0)
    else {
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(original, 0, 0, width, height)
    }
  }, [visible, value.depth, value.relief, width, height, original])
  function point(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect()
    return { x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height }
  }
  function drag(event: PointerEvent<HTMLDivElement>, done: boolean) {
    const current = marker.current
    if (current?.id !== event.pointerId) return
    const pos = point(event)
    move(current.i, pos.x - current.x, pos.y - current.y, done)
    if (done) marker.current = null
  }
  return (
    <div className="il-map">
      {!!value.depth && value.useDepth && (
        <div className="il-toggle" role="group" aria-label={tr('灯位图显示')}>
          {['照片', '深度图', '法线图'].map((name, i) => (
            <button key={name} aria-pressed={visible === i} onClick={() => view(i)}>
              {tr(name)}
            </button>
          ))}
        </div>
      )}
      <div className="il-locator">
        <div
          style={{ width, height }}
          onPointerDown={(event) => {
            if (event.button !== 0 || !event.isPrimary) return
            const pos = point(event)
            const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-light]')
            const i = button ? Number(button.dataset.light) : selected
            const lamp = value.lights[i]
            if (!lamp) return
            select(i)
            event.currentTarget.setPointerCapture(event.pointerId)
            marker.current = {
              id: event.pointerId,
              i,
              x: button ? pos.x - lamp.x : 0,
              y: button ? pos.y - lamp.y : 0,
            }
            if (!button) move(i, pos.x, pos.y, false)
          }}
          onPointerMove={(event) => drag(event, false)}
          onPointerUp={(event) => drag(event, true)}
          onLostPointerCapture={() => {
            if (marker.current) {
              marker.current = null
              cancel()
            }
          }}
        >
          <canvas ref={canvas} width={width} height={height} aria-label={tr('灯位预览')} />
          {value.lights.map((lamp, i) => (
            <button
              key={i}
              data-light={i}
              aria-pressed={i === selected}
              aria-label={tr('灯位 {0}', (i + 1))}
              className={lamp.enabled ? '' : 'muted'}
              style={{ left: lamp.x * 100 + '%', top: lamp.y * 100 + '%' }}
              onKeyDown={(e) => {
                const delta = e.shiftKey ? 0.05 : 0.005
                const dx = e.key === 'ArrowLeft' ? -delta : e.key === 'ArrowRight' ? delta : 0
                const dy = e.key === 'ArrowUp' ? -delta : e.key === 'ArrowDown' ? delta : 0
                if (dx || dy) {
                  e.preventDefault()
                  e.stopPropagation()
                  select(i)
                  move(i, lamp.x + dx, lamp.y + dy, true)
                } else if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  e.stopPropagation()
                  select(i)
                }
              }}
            >
              {i + 1}
            </button>
          ))}
        </div>
      </div>
      <p>
        {visible === 1
          ? tr('亮处靠近相机，暗处更远。')
          : visible === 2
            ? tr('颜色表示估算的表面朝向。')
            : tr('点击或拖动圆点调整光斑中心。')}
      </p>
    </div>
  )
}
