import { tr } from '../../i18n/index'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ScanFace } from 'lucide-react'
import type { Crop, Edit } from '../../core/model'
import type { Analysis } from '../../engine/portrait/detect'
import type { Person } from '../../engine/portrait/settings'
import { placeMark, type FaceMark } from './faceBoxGeometry'
import './faceBoxes.css'

export type FaceBoxLayer = {
  source: HTMLCanvasElement
  marks: FaceMark[]
  selected: number
  pick: (index: number) => void
}
type PriorView = Analysis & Pick<Edit, 'rotation' | 'mirror'> & { person?: Person; plan: string }
export type FaceControls = {
  active: boolean
  preference?: boolean
  toggle: (value: boolean) => void
  publish: (layer?: FaceBoxLayer) => void
  memory: { current?: PriorView }
}

// Only the current photo's in-memory UI preference is retained. No additional
// edit, detection, persisted landmark or storage entry is created on selection.
export function useFaceBoxes(id: string | undefined, active: boolean) {
  const [choice, choose] = useState<{ id?: string; shown: boolean }>()
  const [layer, publish] = useState<FaceBoxLayer>()
  const memory = useMemo<FaceControls['memory']>(() => ({}), [id])
  const controls: FaceControls = {
    active,
    memory,
    preference: choice?.id === id ? choice?.shown : undefined,
    toggle: (shown) => choose({ id, shown }),
    publish,
  }
  return { controls, layer: active ? layer : undefined }
}

function focusFrame() {
  const active = document.querySelector<HTMLButtonElement>('.pt-face-box[aria-pressed="true"]')
  const button = active ?? document.querySelector<HTMLButtonElement>('.pt-face-box')
  button?.focus({ preventScroll: true })
  return !!button
}

export function FaceBoxToggle({
  controls,
  source,
  marks,
  selected,
  pick,
}: FaceBoxLayer & { controls: FaceControls }) {
  const button = useRef<HTMLButtonElement>(null)
  const { publish, active } = controls
  const shown = controls.preference ?? marks.length > 1
  useLayoutEffect(() => {
    if (!shown || !marks.length) return
    publish({ source, marks, selected, pick })
    return () => publish(undefined)
  }, [shown, publish, source, marks, selected, pick])
  useEffect(() => {
    if (!active) return
    function focus(e: KeyboardEvent) {
      if (e.key !== 'F6' || e.altKey || e.ctrlKey || e.metaKey || e.isComposing || e.defaultPrevented) return
      e.preventDefault()
      if (e.shiftKey || !focusFrame()) button.current?.focus({ preventScroll: true })
    }
    window.addEventListener('keydown', focus)
    return () => window.removeEventListener('keydown', focus)
  }, [active])
  return (
    <button
      type="button"
      ref={button}
      className="pt-frame-toggle"
      title={tr('显示人脸框，点框单独调整。F6 聚焦人脸框，方向键切换，回车选择')}
      aria-label={tr('人脸框')}
      aria-keyshortcuts="F6"
      disabled={!active}
      aria-pressed={shown}
      onPointerDown={(e) => e.preventDefault()}
      onClick={(e) => {
        controls.toggle(!shown)
        if (e.detail) e.currentTarget.blur()
      }}
      onKeyDown={(e) => {
        if (e.key === ' ' || e.key === 'Enter' || e.key === 'Tab') e.stopPropagation()
        if (e.key === 'Tab' && !e.shiftKey && shown && focusFrame()) e.preventDefault()
      }}
    >
      <ScanFace size={14} />
      {tr('人脸框')}
    </button>
  )
}

export default function FaceBoxes({
  layer,
  crop,
  frame,
  pane,
}: {
  layer: FaceBoxLayer
  crop: Crop
  frame: Crop
  pane: { w: number; h: number }
}) {
  const start = useRef({ x: 0, y: 0 })
  const visible = layer.marks.flatMap((mark) => {
    const box = placeMark(mark, crop, frame, pane)
    return box ? [box] : []
  })
  if (!visible.length) return null
  return (
    <div
      className="pt-face-boxes"
      role="group"
      aria-label={tr('画布选人')}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.ctrlKey || e.metaKey || e.altKey) return
        if (e.key === ' ' || e.key === 'Enter' || e.key === 'Tab') {
          e.stopPropagation()
          return
        }
        if (e.key === 'Escape') {
          e.stopPropagation()
          e.preventDefault()
          document.querySelector<HTMLButtonElement>('.pt-frame-toggle')?.focus({ preventScroll: true })
          return
        }
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return
        e.preventDefault()
        e.stopPropagation()
        const choices = Array.from(e.currentTarget.querySelectorAll('button'))
        const pos = choices.indexOf(e.target as HTMLButtonElement)
        const delta = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1
        choices[(pos + delta + choices.length) % choices.length]?.focus({ preventScroll: true })
      }}
    >
      {visible.map(({ x, y, w, h, index }) => (
        <button
          type="button"
          key={index}
          className="pt-face-box"
          aria-label={tr('选中人物 {0}', (index + 1))}
          aria-pressed={layer.selected === index}
          title={tr('单独调整人物 {0}', (index + 1))}
          style={{ left: x, top: y, width: w, height: h }}
          onPointerDown={(e) => {
            start.current = { x: e.clientX, y: e.clientY }
          }}
          onClick={(e) => {
            // The hand tool still owns dragging, even when starting on a face.
            if (e.detail && Math.hypot(start.current.x - e.clientX, start.current.y - e.clientY) > 4) return
            layer.pick(index)
          }}
        >
          {w >= 28 && h >= 28 && (
            <span aria-hidden="true" data-above={y >= 20}>
              {index + 1}
            </span>
          )}
        </button>
      ))}
    </div>
  )
}
