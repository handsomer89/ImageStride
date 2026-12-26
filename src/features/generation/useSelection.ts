import { useEffect, useMemo, useRef, useState } from 'react'
import type { BrushStroke } from '../../engine/masks/brush'
import { brushMask, initialMask, maskImage, maskSize, type Mask } from '../../engine/generation/selection'
import { hasMask, type Workflow } from '../../engine/generation/workflow'
import { messageOf } from './GenerationModels'

export type SelectionSnapshot = { initial: Mask; marks: BrushStroke[] }

export function useSelection(image: HTMLCanvasElement | undefined, w: Workflow, gpu: boolean) {
  const [initial, setInitial] = useState<Mask>()
  const [loading, pending] = useState(false)
  const [problem, setProblem] = useState('')
  const [marks, set] = useState<BrushStroke[]>([])
  const restoring = useRef<SelectionSnapshot | undefined>(undefined)
  const [revision, refresh] = useState(0)
  const enabled = hasMask(w)
  useEffect(() => {
    let live = true
    const restore = restoring.current
    restoring.current = undefined
    setInitial(enabled ? restore?.initial : undefined)
    set(restore?.marks ?? [])
    setProblem('')
    pending(false)
    if (!enabled || !image || restore) return
    pending(true)
    initialMask(image, w.region, gpu)
      .then((m) => {
        if (live) setInitial(m)
      })
      .catch((e) => {
        if (!live) return
        const size = maskSize(image)
        setInitial({ ...size, alpha: new Uint8Array(size.width * size.height) })
        setProblem(messageOf(e))
      })
      .finally(() => {
        if (live) pending(false)
      })
    return () => {
      live = false
    }
  }, [image, w.mode, w.region, gpu, enabled, revision])
  const mask = useMemo(
    () => (enabled && initial ? brushMask(initial, marks) : undefined),
    [initial, marks, enabled],
  )
  const overlay = useMemo(() => mask && maskImage(mask, 'overlay'), [mask])
  const empty = enabled && !mask?.alpha.some((v) => v > 32)
  return {
    loading,
    mask,
    overlay,
    empty,
    problem,
    snapshot: enabled && initial ? { initial, marks } : undefined,
    restore: (snapshot?: SelectionSnapshot) => {
      restoring.current = snapshot
      refresh((n) => n + 1)
    },
    dirty: !!marks.length,
    add: (stroke: BrushStroke) => {
      if (marks.length < 256) set((prev) => [...prev, stroke])
      else setProblem('最多支持 256 笔，请撤销或还原选区。')
    },
    undo: () => set((prev) => prev.slice(0, -1)),
    reset: () => set([]),
  }
}
