import { useRef, useState, type KeyboardEvent } from 'react'
import type { Crop } from '../../../core/model'
import { centered, full, guides, move, reshape, type Guide, type Size } from './crop'
import { chooseAspect, current, custom, free, ratioFor, swapAspect, type Aspect } from './aspects'

type Options = {
  initial: Crop | null
  photo: Size
  guides?: boolean
  onCropGuides?: (enabled: boolean) => void
  onCancel: () => void
  onCrop: (box: Crop | null) => void
  zoom: (fit: boolean, box: Crop) => void
}

export function useCrop({
  initial,
  photo,
  guides: visible,
  onCropGuides,
  onCancel,
  onCrop,
  zoom: showAt,
}: Options) {
  const [box, show] = useState(initial ?? full)
  const base = useRef(box)
  const frame = useRef<HTMLDivElement>(null)
  const dragging = useRef(false)
  const [aspect, select] = useState(() => chooseAspect(free, photo, box))
  const [style, changeStyle] = useState<Exclude<Guide, 'off'>>('thirds')
  const [showGrid, localGrid] = useState(true)
  const grid: Guide = (onCropGuides ? visible : showGrid) ? style : 'off'
  const ratio = ratioFor(aspect, photo)
  const locked = aspect.key !== free
  const invalid = locked && !ratio
  const opposite = swapAspect(aspect, photo, box)
  const reverse = ratioFor(opposite, photo)
  const canFlip = !invalid && !!reverse && Math.abs(reverse * photo.w - photo.h) > 1e-8

  function zoom(fit: boolean) {
    showAt(fit, box)
  }

  function update(next: Crop) {
    base.current = next
    show(next)
  }
  function change(next: Aspect) {
    select(next)
    const value = ratioFor(next, photo)
    if (value) show(reshape(base.current, value, photo))
    else if (next.key === free) base.current = box
  }
  function choose(key: string) {
    if (key === current) base.current = box
    change(chooseAspect(key, photo, box))
  }
  function flip() {
    if (canFlip) change(opposite)
  }
  function reset() {
    select(chooseAspect(free, photo, full))
    update(full)
    zoom(true)
  }
  function selectGrid(next: Guide) {
    if (next !== 'off') changeStyle(next)
    const setVisible = onCropGuides ?? localGrid
    setVisible(next !== 'off')
  }
  function apply() {
    if (!invalid) onCrop(box.w >= 1 - 1e-8 && box.h >= 1 - 1e-8 ? null : box)
  }
  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey
    )
      return
    const key = event.key.toLowerCase()
    const field = event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement
    const button = event.target instanceof HTMLButtonElement
    // Preserve native controls and Tab navigation without invoking gallery shortcuts.
    if (key === 'tab' || (button && (key === ' ' || key === 'enter'))) {
      event.stopPropagation()
      return
    }
    if (key === 'escape') onCancel()
    else if (dragging.current) return
    else if (key === 'enter') apply()
    else if (field) {
      event.stopPropagation()
      return
    } else if (key === 'r') reset()
    else if (key === 'x') flip()
    else if (key === 'o') {
      const list = Object.keys(guides) as Guide[]
      selectGrid(list[(list.indexOf(grid) + (event.shiftKey ? list.length - 1 : 1)) % list.length])
    } else if (key === '0' || key === '1') zoom(key === '0')
    else if (key.startsWith('arrow')) {
      const step = event.shiftKey ? 10 : 1
      update(
        move(box, {
          x: (key === 'arrowleft' ? -step : key === 'arrowright' ? step : 0) / photo.w,
          y: (key === 'arrowup' ? -step : key === 'arrowdown' ? step : 0) / photo.h,
        }),
      )
    } else return
    event.preventDefault()
    event.stopPropagation()
  }
  return {
    photo,
    frame,
    box,
    dragging,
    aspect,
    ratio,
    locked,
    invalid,
    grid,
    canFlip,
    focus: () => frame.current?.focus({ preventScroll: true }),
    update,
    choose,
    change,
    flip,
    reset,
    apply,
    selectGrid,
    keyDown,
    zoom,
    toggleLock: () => choose(locked ? free : current),
    custom: aspect.key === custom,
    center: () => update(centered(box)),
    cancel: onCancel,
  }
}
export type CropSession = ReturnType<typeof useCrop>
