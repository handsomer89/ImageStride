import { useRef, useState } from 'react'
import {
  brushRadius,
  findHealingSource,
  validHealing,
  type HealingMode,
  type HealingPoint as Point,
  type HealingStroke,
} from '../../engine/healing/index'
import { clampReference } from '../../engine/healing/lasso'
import { createHealingPreview } from '../../engine/healing/preview'

export type Picking = 'next' | 'last' | undefined
export type Reference = { point: Point; anchor?: Point }
export function sourceAt(sample: Reference, target: Point, aligned: boolean): Point {
  if (!sample.anchor || !aligned) return sample.point
  return {
    x: sample.point.x + (target.x - sample.anchor.x),
    y: sample.point.y + (target.y - sample.anchor.y),
  }
}
export const inFrame = (p: Point) => p.x >= 0 && p.y >= 0 && p.x <= 1 && p.y <= 1

function matches(prefix: HealingStroke[], other: HealingStroke[]) {
  return prefix.length === other.length && prefix.every((item, i) => item === other[i])
}

export function useHealing(image: HTMLCanvasElement, initial: HealingStroke[], mode: HealingMode) {
  // Capture the dialog's input once. Only edits and history navigation touch
  // the preview buffers; pointer movement and React renders are read-only.
  const [preview] = useState(() =>
    createHealingPreview(
      image.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, image.width, image.height),
      initial,
    ),
  )
  const [{ entries, index, frame }, set] = useState({
    entries: [initial],
    index: 0,
    frame: preview.current(),
  })
  const strokes = entries[index]
  const last = strokes.at(-1)
  const [sample, choose] = useState<Reference>()
  const [picking, pick] = useState<Picking>()
  const [hint, explain] = useState('')
  const rejected = useRef<{ path: Point[]; origins: Point[] } | undefined>(undefined)
  const reset = () => {
    explain('')
    choose(undefined)
    pick(undefined)
  }
  function reuse(stroke?: HealingStroke) {
    choose(
      stroke?.source && mode === stroke.mode && mode !== 'remove' && !stroke.lasso
        ? { point: stroke.source, anchor: stroke.points[0] }
        : undefined,
    )
  }
  function jump(delta: number) {
    const next = index + delta
    if (next < 0 || next >= entries.length) return
    reset()
    reuse(entries[next].at(-1))
    set({ entries, index: next, frame: preview.update(entries[next]) })
  }
  function commit(next: HealingStroke[]) {
    if (!validHealing(next)) {
      explain('已达到笔画数据上限，请移除部分笔画或另存处理后的照片。')
      return false
    }
    const history = entries.slice(Math.max(0, index - 79), index + 1)
    history.push(next)
    set({ entries: history, index: history.length - 1, frame: preview.update(next) })
    pick(undefined)
    return true
  }
  function clear() {
    reset()
    commit([])
  }
  function discardLast() {
    if (!last) return
    reset()
    const next = strokes.slice(0, -1)
    if (commit(next)) reuse(next.at(-1))
  }
  function replace(reference: Point) {
    if (!last || !inFrame(reference)) return
    if (last.lasso) reference = clampReference(last.points, reference)
    if (
      Math.hypot(
        (reference.x - last.points[0].x) * image.width,
        (reference.y - last.points[0].y) * image.height,
      ) < 0.5
    ) {
      explain('样本和目标位置重合，请换一个位置。')
      return
    }
    if (last.source?.x === reference.x && last.source.y === reference.y) {
      pick(undefined)
      return
    }
    const next = { ...last, source: reference }
    if (!commit([...strokes.slice(0, -1), next])) return
    reuse(next)
    explain('')
  }
  function resample() {
    if (!last) return
    const earlier = rejected.current?.path === last.points ? rejected.current.origins : []
    const recent = last.source ? [...earlier, last.source].slice(-8) : earlier
    const source = findHealingSource(frame.before, last, recent)
    if (source) {
      rejected.current = { path: last.points, origins: recent }
      replace(source)
    } else explain('附近没有其他合适的样本，可重新指定取样点。')
  }
  function origin(point: Point) {
    if (picking === 'last') replace(point)
    else {
      choose({ point })
      pick(undefined)
      explain('')
    }
  }
  function append(s: HealingStroke) {
    if (s.lasso) {
      let area = 0,
        prev = s.points.at(-1)!
      for (const p of s.points) {
        area += prev.x * p.y - prev.y * p.x
        prev = p
      }
      if (s.points.length < 3 || Math.abs(area) * image.width * image.height < 8) {
        explain('请沿目标边缘画出完整轮廓。')
        return
      }
      if (s.source) s = { ...s, source: clampReference(s.points, s.source) }
    }
    if (s.source && !inFrame(s.source)) {
      explain('样本已移出画面，请按住 Alt 重新取样。')
      return
    }
    if (s.source && s.source.x === s.points[0].x && s.source.y === s.points[0].y) {
      explain('样本和涂抹位置重合，请换一个位置。')
      return
    }
    // Freeze the chosen translation now, instead of searching a different
    // texture at every preview size and again during full-resolution export.
    const source = s.source ?? findHealingSource(frame.result, s) ?? null
    const next = { ...s, source }
    if (!commit([...strokes, next])) return
    reuse(next)
    const radius = s.lasso ? 0 : brushRadius(frame.raw, s.radius)
    const clipped =
      s.source &&
      s.points.some((p) => {
        const x = (s.source!.x + (p.x - s.points[0].x)) * image.width
        const y = (s.source!.y + (p.y - s.points[0].y)) * image.height
        return x < radius || y < radius || x + radius > image.width || y + radius > image.height
      })
    explain(
      !source
        ? '附近没有完整样本，已使用边界补色。'
        : clipped
          ? '取样区到达画面边缘，超出的部分已跳过。'
          : '',
    )
  }
  return {
    frame,
    last,
    strokes,
    picking,
    pick,
    sample,
    reset,
    hint,
    explain,
    jump,
    replace,
    origin,
    append,
    resample,
    clear,
    discardLast,
    undo: index > 0,
    redo: index + 1 < entries.length,
    changed: !matches(strokes, initial),
  }
}
export type Session = ReturnType<typeof useHealing>
