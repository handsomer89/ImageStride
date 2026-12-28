import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Photo } from '../../core/model'
import { fullSize } from '../../engine/fullSize'
import { preparePrecision } from '../../engine/precision/client'
import { hasResident } from '../../engine/precision/input'
import { precisionFallbackReason, precisionRoute } from '../../engine/precision/policy'
import { outputFor, sourceFor } from '../../engine/render'
import { desktop } from '../../platform/desktop'
import { loadFile } from '../../platform/storage'
import { clearFrame, InspectionQueue } from './inspectionQueue'
import { covers, patchFor, type OriginalWindow } from './pixelWindow'
import { fitsPreview, needsDetail } from './previewQuality'

const jobs = new InspectionQueue()
type Request = { photo: Photo; automatic: boolean; view?: object }
type Frame = HTMLCanvasElement | ImageBitmap
type Check = { request: Request; message: string; frame?: Frame; failed?: boolean }
function release(frame: Frame) {
  if ('close' in frame) frame.close()
  else clearFrame(frame)
}

async function inspectPrecision(photo: Photo, automatic: boolean, signal: AbortSignal) {
  // Gestures must not start a fresh RAW decode. Bound speculative PNG
  // inflation to the same 25 MP limit used for browser previews.
  if (automatic && (photo.raw ? !hasResident(photo) : photo.width * photo.height > 25_000_000))
    throw Error('当前资源不足')
  const frame = await preparePrecision(photo, 0, signal)
  try {
    signal.throwIfAborted()
    return await frame.display(signal)
  } finally {
    frame.release()
  }
}

const failure = (reason: unknown) =>
  reason instanceof Error && reason.message ? reason.message : '检查原片位置和可用内存后重试'

type Options = {
  revision: number
  settings?: object
  view: object
  ratio: number
  moving: boolean
}

export function usePixelInspection(current: Photo | undefined, options: Options) {
  const { revision, settings, view, ratio, moving } = options
  // Ratings and labels do not change pixels. A reload or compute change does.
  const photo = useMemo(
    () => current && { ...current },
    [current?.id, current?.edit, current?.width, current?.height, current?.raw, current?.sample,
      current?.precisionSource, current?.transparent, revision, settings],
  )
  const [request, setRequest] = useState<Request>()
  const [check, setCheck] = useState<Check>()
  const [pinned, setPinned] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const [visible, setVisible] = useState(!document.hidden)
  const manual = !!request && (!request.automatic || pinned)
  const valid = request && request.photo === photo
  const wanted = visible && !desktop?.compact && needsDetail(ratio, !!valid)
  const ready = check?.request === request && check?.frame
  // A settled frame is independent of the viewport. An unfinished job gives
  // way to the next gesture; only the final position starts a fresh timer.
  const active = valid && (manual || (wanted && (ready || (!moving && request.view === view))))
    ? request
    : undefined
  const result = active && check?.request === active ? check : undefined
  const start = () => {
    if (!photo) return
    if (result?.frame) setPinned(true)
    else setRequest({ photo, automatic: false })
  }
  const close = () => {
    setDismissed(true)
    setRequest(undefined)
    setPinned(false)
  }
  useEffect(() => {
    const update = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [])
  useLayoutEffect(() => setDismissed(false), [view, photo])
  useLayoutEffect(() => {
    if (!photo || request || moving || !wanted || dismissed) return
    const timer = window.setTimeout(() => {
      if (!document.hidden && !document.querySelector('dialog[open]'))
        setRequest({ photo, automatic: true, view })
    }, 320)
    return () => window.clearTimeout(timer)
  }, [photo, request, moving, wanted, dismissed, view])

  useLayoutEffect(() => {
    if (!active) {
      setRequest(undefined)
      setCheck(undefined)
      setPinned(false)
      return
    }
    const { photo, automatic } = active
    const controller = new AbortController()
    const { signal } = controller
    let owned: Frame | undefined
    const report = (message: string) => {
      if (!signal.aborted) setCheck({ request: active, message })
    }
    const preempt = () => {
      if (owned) release(owned)
      owned = undefined
      close()
    }
    if (!automatic) report('正在读取原片')
    const prepare = async () => {
      if (automatic) {
        // This check is inside the serial queue. No file, canvas or AI job
        // has been allocated yet, even if a prior inspection finished late.
        const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory
        if (!fullSize.reserve(controller) || !(await fitsPreview(photo, desktop, memory)))
          throw Error('当前资源不足')
        signal.throwIfAborted()
        report('加载高清…')
      }
      // A failed high-depth read leaves the matching proxy on screen.
      // Substituting the ordinary pipeline would change the rendering.
      if (precisionRoute(photo) === 'auto' && !precisionFallbackReason(photo))
        return inspectPrecision(photo, automatic, signal)
      if (automatic) return outputFor(photo, 0, false, undefined, { signal })
      const source = await sourceFor(photo, 0, signal)
      report(photo.edit.develop?.neural ? '正在原尺寸降噪' : '正在合成原尺寸画面')
      return outputFor(
        photo,
        0,
        false,
        undefined,
        {
          signal,
          progress: (done, total) => {
            if (total > 0)
              report(
                done < total
                  ? '正在原尺寸降噪 · ' + Math.round((done * 100) / total) + '%'
                  : '正在合成原尺寸画面',
              )
          },
        },
        source,
      )
    }
    if (automatic) signal.addEventListener('abort', preempt)
    jobs.run(signal, prepare, release).then(
      (frame) => {
        if (signal.aborted) return release(frame)
        owned = frame
        setCheck({ request: active, frame, message: '原片检查' })
      },
      (error) => {
        if (signal.aborted) return
        signal.removeEventListener('abort', preempt)
        controller.abort()
        setCheck({ request: active, message: '原片检查失败 · ' + failure(error), failed: true })
      },
    )
    return () => {
      signal.removeEventListener('abort', preempt)
      controller.abort()
      if (owned) release(owned)
    }
  }, [active, request])

  useLayoutEffect(() => {
    if (!active || !manual) return
    const escape = (event: KeyboardEvent) => {
      if (
        event.key === 'Escape' &&
        !event.isComposing &&
        !(
          event.target instanceof Element &&
          event.target.closest('input,textarea,select,dialog,[role="dialog"]')
        )
      ) {
        event.preventDefault()
        event.stopPropagation()
        close()
      }
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [active, manual])
  return {
    start,
    close,
    active: !!active && manual,
    loading: !!result && !result.failed && !result.frame,
    frame: result?.frame,
    failed: result?.failed,
    message: result?.message,
  }
}

export type OriginalPatch = Pick<OriginalWindow, 'region' | 'sample'> & { bitmap: ImageBitmap }
type PatchState = { patch?: OriginalPatch; error?: string }

// Keep one overscanned *visible* patch, not a second 45 MP frame. The Blob
// exists only during an actual before/after comparison. The default, unedited
// RAW decode deliberately excludes both FBDD and highlight recovery.
export function useOriginalPatch(photo?: Photo, target?: OriginalWindow) {
  const [state, setState] = useState<PatchState>({})
  const owned = useRef<OriginalPatch>(undefined)
  const blob = useRef<{ controller: AbortController; file: Promise<Blob> }>(undefined)
  const [attempt, setAttempt] = useState(0)
  const { region, sample } = target ?? {}
  const hit = target && state.patch && covers(state.patch, target) ? state.patch : undefined

  useLayoutEffect(() => {
    setState({})
    return () => {
      blob.current?.controller.abort()
      blob.current = undefined
      owned.current?.bitmap.close()
      owned.current = undefined
    }
  }, [photo?.id, photo?.edit])
  useEffect(() => {
    if (!photo || !target) {
      blob.current?.controller.abort()
      blob.current = undefined
      setState((s) => (s.error ? { patch: s.patch } : s))
      return
    }
    if (hit) return
    const controller = new AbortController()
    const { signal } = controller
    const { region, sample, resizeWidth, resizeHeight } = patchFor(target, photo.width, photo.height)
    const read = async () => {
      if (!blob.current) {
        const controller = new AbortController()
        blob.current = { controller, file: loadFile(photo.id, 0, false, controller.signal) }
      }
      const file = await blob.current.file
      signal.throwIfAborted()
      const bitmap = await createImageBitmap(
        file,
        region.x,
        region.y,
        region.w,
        region.h,
        sample < 1 ? { resizeWidth, resizeHeight, resizeQuality: 'high' } : {},
      )
      return { bitmap, region, sample }
    }
    // Coalesce drag and wheel events outside the existing patch.
    const timer = window.setTimeout(
      () => {
        jobs
          .run(signal, read, (patch) => patch.bitmap.close())
          .then(
            (patch) => {
              if (signal.aborted) return patch.bitmap.close()
              owned.current?.bitmap.close()
              owned.current = patch
              setState({ patch })
            },
            (error) => {
              if (signal.aborted) return
              blob.current = undefined
              setState({ error: '无法读取原图 · ' + failure(error) })
            },
          )
      },
      owned.current ? 125 : 0,
    )
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [photo?.id, photo?.edit, hit, region?.x, region?.y, region?.w, region?.h, sample, attempt])
  return {
    patch: hit,
    error: target ? state.error : undefined,
    retry: () => {
      setState({})
      setAttempt((n) => n + 1)
    },
  }
}
