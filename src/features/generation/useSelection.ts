import { tr } from '../../i18n/index'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { initialMask, maskImage, maskSize, savedGarment, type Mask } from '../../engine/generation/selection'
import type { GarmentSource } from '../../engine/generation/garment'
import {
  emptyMarks,
  latestObject,
  maxMarks,
  updateMarks,
  rasterize,
  type LastRaster,
  type Mark,
} from '../../engine/generation/marks'
import { hasMask, type Workflow } from '../../engine/generation/workflow'
import { installed, observeModels } from '../../platform/models'
import { objectReady, selectObject, type ObjectPoint } from '../../engine/masks/objectSelection'
import { createObjectQueue } from '../../engine/generation/object'
import { messageOf } from './GenerationModels'

export type SelectionSnapshot = { initial: Mask; marks: Mark[]; redetected?: boolean }
const canSegment = () => installed('segment')

export function useSelection(
  image: HTMLCanvasElement | undefined,
  w: Workflow,
  gpu: boolean,
  onEdit: () => void,
  edit?: GarmentSource,
) {
  const [initial, setInitial] = useState<Mask>()
  const [loading, pending] = useState(false)
  const [problem, setProblem] = useState('')
  const [{ marks, future }, dispatch] = useReducer(updateMarks, emptyMarks)
  const cached = useRef<LastRaster | undefined>(undefined)
  const skin = useRef<{ image: HTMLCanvasElement; gpu: boolean; mask: Mask } | undefined>(undefined)
  const ticket = useRef(0)
  const restoring = useRef<SelectionSnapshot | undefined>(undefined)
  const [revision, refresh] = useState(0)
  const enabled = hasMask(w)
  const ready = useSyncExternalStore(observeModels, objectReady, () => false)
  const segmentReady = useSyncExternalStore(observeModels, canSegment, () => false)
  const [redetected, redetect] = useState(false)
  const inherited = useMemo(
    () =>
      w.mode === 'edit' && w.region === 'clothing' && image && edit?.garment
        ? savedGarment(image, edit)
        : undefined,
    [image, w.mode, w.region, edit?.garment, edit?.crop, edit?.portrait, edit?.warps],
  )
  const [pendingPoints, setPendingPoints] = useState<readonly ObjectPoint[]>()
  const selectedPoints = latestObject(marks)?.points ?? []
  // Do not discard an existing composition for a cancelled or failed click.
  const commit = useCallback(
    (mark: Mark) => {
      dispatch({ type: 'draw', mark })
      setProblem('')
      onEdit()
    },
    [onEdit],
  )
  const picker = useMemo(
    () =>
      createObjectQueue({
        detect: (points, signal) => selectObject(image!, points, gpu, signal),
        accept: (mark) => commit(w.mode === 'background' ? { ...mark, protect: true } : mark),
        pending: setPendingPoints,
        fail: (e) =>
          setProblem(
            tr(messageOf(e)) + tr(w.mode === 'background' ? '。可用擦除保护前景。' : '。可继续涂抹或使用套索。'),
          ),
      }),
    [image, gpu, w.mode, w.region, revision, ready, commit],
  )
  useLayoutEffect(() => {
    setPendingPoints(undefined)
    return () => picker.release()
  }, [picker])
  useEffect(() => {
    let live = true
    const restore = restoring.current
    restoring.current = undefined
    setInitial(enabled ? (restore?.initial ?? inherited?.mask) : undefined)
    redetect(!!restore?.redetected)
    dispatch({ type: 'reset', marks: restore?.marks })
    setProblem('')
    pending(false)
    if (!enabled || !image || restore || inherited) return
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
  }, [image, w.mode, w.region, gpu, enabled, revision, inherited])
  useLayoutEffect(() => {
    return () => {
      ticket.current++
    }
  }, [image, w.mode, w.region, gpu, revision, inherited])
  const mask = useMemo(
    () => (enabled && initial ? rasterize(initial, marks, cached.current) : undefined),
    [initial, marks, enabled],
  )
  useLayoutEffect(() => {
    cached.current = initial && mask ? { base: initial, marks, result: mask } : undefined
  }, [initial, marks, mask])
  const overlay = useMemo(() => mask && maskImage(mask, 'overlay'), [mask])
  const empty = enabled && !mask?.alpha.some((v) => v > 32)
  function add(mark: Mark) {
    if (marks.length >= maxMarks) {
      setProblem('最多支持 256 笔，请撤销或还原选区。')
      return
    }
    commit(mark)
  }
  async function toggleGarment() {
    if (!image || !inherited || loading) return
    const id = ++ticket.current
    pending(true)
    try {
      // Switching the starting mask keeps this dialog's manual corrections.
      // Do not discard the previous mask if segmentation fails.
      const next = redetected ? inherited.mask : await initialMask(image, 'clothing', gpu)
      if (id !== ticket.current) return
      setInitial(next)
      redetect(!redetected)
      setProblem('')
      onEdit()
    } catch (e) {
      if (id === ticket.current) setProblem(tr(messageOf(e)) + tr('。原选区已保留。'))
    } finally {
      if (id === ticket.current) pending(false)
    }
  }
  async function protect() {
    if (!image || !mask || empty || loading || picker.busy) return
    const id = ++ticket.current
    pending(true)
    try {
      const known = skin.current
      const map =
        known?.image === image && known.gpu === gpu ? known.mask : await initialMask(image, 'skin', gpu)
      if (id !== ticket.current) return
      skin.current = { image, gpu, mask: map }
      if (!map.alpha.some((a, i) => a >= 24 && mask.alpha[i])) {
        setProblem('选区内未检测到皮肤。请用擦除工具手动保护需要保留的部分。')
      } else add({ mode: 'protect', skin: map.alpha })
    } catch {
      if (id === ticket.current) setProblem('无法可靠分离皮肤，请用擦除工具手动保护手指或面部。')
    } finally {
      if (id === ticket.current) pending(false)
    }
  }
  function addPoint(point: ObjectPoint) {
    if (!initial || !ready || !image || (w.mode !== 'fill' && w.mode !== 'background') || loading) return
    try {
      const queued = picker.add(selectedPoints, point, maxMarks - marks.length)
      if (queued) setProblem('')
    } catch (e) {
      setProblem(messageOf(e))
    }
  }
  function stopPoints() {
    picker.release()
    setPendingPoints(undefined)
  }
  return {
    loading,
    mask,
    overlay,
    empty,
    problem,
    object: {
      ready,
      busy: !!pendingPoints,
      points: pendingPoints ?? selectedPoints,
      completed: selectedPoints.length,
      add: addPoint,
      stop: stopPoints,
      clear() {
        stopPoints()
        if (selectedPoints.length) add({ mode: 'object', points: [], raster: null })
        else setProblem('')
      },
    },
    garment: inherited && {
      hint: redetected ? '已重新识别，本次不沿用原衣物保护范围。请检查手持物和手指。' : inherited.hint,
      redetected,
      canSwitch: redetected || segmentReady,
      toggle: toggleGarment,
    },
    snapshot: enabled && initial ? { initial, marks, redetected } : undefined,
    restore: (snapshot?: SelectionSnapshot) => {
      stopPoints()
      restoring.current = snapshot
      refresh((n) => n + 1)
    },
    dirty: !!marks.length || !!pendingPoints,
    canRedo: !!future.length && !pendingPoints,
    protect: w.mode === 'fill' && segmentReady ? protect : undefined,
    add: (mark: Mark) => {
      picker.cancel()
      add(mark)
    },
    undo: () => {
      setProblem('')
      if (!picker.undo()) {
        dispatch({ type: 'undo' })
        onEdit()
      }
    },
    redo: () => {
      setProblem('')
      dispatch({ type: 'redo' })
      onEdit()
    },
    reset: () => {
      stopPoints()
      setProblem('')
      dispatch({ type: 'reset' })
    },
  }
}
