import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { blank, type Crop, type Photo } from '../../core/model'
import { fullSize } from '../../engine/fullSize'
import { preparePrecision } from '../../engine/precision/client'
import { hasResident, originalLoan, residentRevision } from '../../engine/precision/input'
import { precisionFallbackReason, precisionRoute } from '../../engine/precision/policy'
import { windowRenderer } from '../../engine/workerClient'
import { originalFile, outputFor, sourceFor } from '../../engine/render'
import { desktop } from '../../platform/desktop'
import { loadFile } from '../../platform/storage'
import { clearFrame, InspectionQueue, RecentRegions } from './inspectionQueue'
import { covers, patchFor, type OriginalWindow, type PixelWindow } from './pixelWindow'
import { detailRegion, fitsPreview, limitsDetail, needsDetail, usefulRegion } from './previewQuality'

const jobs = new InspectionQueue()
type Request = { photo: Photo; automatic: boolean; view?: object; region?: Crop }
type Frame = HTMLCanvasElement | ImageBitmap
type Check = {
  request: Request
  message: string
  frame?: Frame
  region?: Crop
  redraw?: (next: Crop) => void
  claim?: () => void
  failed?: boolean
}
function release(frame: Frame) {
  if ('close' in frame) frame.close()
  else clearFrame(frame)
}

function precisionInspection(photo: Photo) {
  return precisionRoute(photo) === 'auto' && !precisionFallbackReason(photo)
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

// usefulRegion admits only pointwise, unrotated, uncropped edits. The
// precision backends develop exactly this native rectangle while retaining
// the whole image coordinate system for the sample locations.
function precisionWindow(photo: Photo, signal: AbortSignal) {
  return ({ x, y, w, h }: Crop) => {
    const crop = { x: x / photo.width, y: y / photo.height, w: w / photo.width, h: h / photo.height }
    return inspectPrecision({ ...photo, edit: { ...photo.edit, crop } }, true, signal)
  }
}

const failure = (reason: unknown) =>
  reason instanceof Error && reason.message ? reason.message : '检查原片位置和可用内存后重试'

type Options = {
  revision: number
  settings?: object
  view: object
  tile: PixelWindow
  ratio: number
  moving: boolean
}

export function usePixelInspection(current: Photo | undefined, options: Options) {
  const { revision, settings, view, tile, ratio, moving } = options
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
  const busy = useSyncExternalStore(fullSize.subscribe, fullSize.busy)
  const manual = !!request && (!request.automatic || pinned)
  const valid = request && request.photo === photo
  const wanted = visible && !busy && !limitsDetail(desktop) && needsDetail(ratio, !!valid)
  const ready = check?.request === request && check?.frame
  const held = visible && !busy && ratio > 0 && ready
  // Keep one settled frame briefly through a zoom-out, but immediately yield
  // to a photo/edit switch, another tool, export or an explicit request.
  const active = valid && (manual || held || (wanted && !moving && request.view === view))
    ? request
    : undefined
  const result = active && check?.request === active ? check : undefined
  const hit = !result?.region || covers(
    { region: result.region, sample: 1 },
    { region: detailRegion(tile, result.request.photo, 2), sample: 1 },
  )
  const start = () => {
    if (!photo) return
    if (result?.frame && !result.region) {
      result.claim?.()
      setPinned(true)
    } else setRequest({ photo, automatic: false })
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
      if (!document.hidden && !document.querySelector('dialog[open]')) {
        // PNG has no resident decoded raster. Never reinflate a whole file per pan.
        const linear = precisionInspection(photo)
        const region = !photo.raw && linear ? undefined : usefulRegion(photo, tile, linear)
        setRequest({ photo, automatic: true, view, region })
      }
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
    const { photo, automatic, region } = active
    const controller = new AbortController()
    const { signal } = controller
    const recent = new RecentRegions<Frame>((desktop?.compact === false ? 32 : 16) * 1024 ** 2, release)
    let lastArea: Crop | undefined
    const rawRevision = photo.raw && precisionInspection(photo) ? residentRevision(photo) : undefined
    let owned: Frame | undefined
    let render: ReturnType<typeof windowRenderer> | undefined
    const report = (message: string) => {
      if (!signal.aborted) setCheck({ request: active, message })
    }
    const preempt = () => {
      recent.clear()
      if (owned) release(owned)
      owned = undefined
      setRequest(undefined)
      setPinned(false)
    }
    if (!automatic) report('正在读取原片')
    const prepare = async () => {
      if (automatic) {
        // This check is inside the serial queue. No file, canvas or AI job
        // has been allocated yet, even if a prior inspection finished late.
        const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory
        if (!fullSize.reserve(controller) || !(await fitsPreview(photo, desktop, memory, region && region.w * region.h)))
          throw Error('当前资源不足')
        signal.throwIfAborted()
        report('加载高清…')
        if (region) {
          render = precisionInspection(photo)
            ? precisionWindow(photo, signal)
            : windowRenderer(photo, await originalFile(photo, signal), signal)
          return render(region)
        }
      }
      if (precisionInspection(photo)) return inspectPrecision(photo, automatic, signal)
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
    const fail = (error: unknown) => {
      if (signal.aborted) return
      const limited = error instanceof Error && error.message === '当前资源不足'
      desktop?.diagnosticEvent?.(limited ? 'preview.limited' : 'preview.failed', {
        megapixels: photo.width * photo.height / 1e6,
      })
      signal.removeEventListener('abort', preempt)
      controller.abort()
      recent.clear()
      if (owned) release(owned)
      owned = undefined
      setCheck({ request: active, message: '原片检查失败 · ' + failure(error), failed: true })
    }
    const accept = (frame: Frame, region?: Crop) => {
      if (signal.aborted) return release(frame)
      if (owned && lastArea) recent.store(lastArea, owned)
      else if (owned) release(owned)
      lastArea = region
      owned = frame
      setCheck({ request: active, frame, region, redraw, claim: () => fullSize.claim(controller), message: '原片检查' })
    }
    const redraw = (next: Crop) => {
      if (!render || signal.aborted) return
      // Only one request in flight. A late tile must still cover the latest
      // view before it can be displayed. Otherwise request just the last view.
      setCheck((old) => old && { ...old, redraw: undefined })
      jobs.run(signal, async () => {
        if (desktop && !(await fitsPreview(photo, desktop, undefined, next.w * next.h)))
          throw Error('当前资源不足')
        signal.throwIfAborted()
        const cached = recent.take(next)
        if (!cached) return render!(next)
        try {
          if (rawRevision && !await rawRevision(signal)) throw Error('当前资源不足')
          return cached
        } catch (error) {
          release(cached)
          throw error
        }
      }, release).then((frame) => accept(frame, next), fail)
    }
    if (automatic) signal.addEventListener('abort', preempt)
    jobs.run(signal, prepare, release).then((frame) => accept(frame, region), fail)
    return () => {
      signal.removeEventListener('abort', preempt)
      controller.abort()
      recent.clear()
      if (owned) release(owned)
    }
  }, [active, request])

  useEffect(() => {
    if (!held || manual || wanted) return
    const timer = window.setTimeout(() => setRequest(undefined), 8000)
    return () => window.clearTimeout(timer)
  }, [held, manual, wanted])
  useEffect(() => {
    if (!wanted || !result?.redraw || hit || moving) return
    const timer = window.setTimeout(() => {
      const next = usefulRegion(result.request.photo, tile, precisionInspection(result.request.photo))
      if (next) result.redraw!(next)
      else setRequest(undefined) // Wider than the patch budget. Re-evaluate a full frame.
    }, 160)
    return () => window.clearTimeout(timer)
  }, [wanted, result, hit, moving, view])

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
    loading: !!result && !result.failed && (!result.frame || (!hit && !result.redraw)),
    frame: (manual || wanted) && hit ? result?.frame : undefined,
    region: result?.region,
    limited: needsDetail(ratio, false) && (!!result?.failed || !!limitsDetail(desktop)),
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
  const loan = useMemo(originalLoan, [photo?.id, photo?.edit])
  const blob = useRef<{ controller: AbortController; file: Promise<Blob> }>(undefined)
  const [attempt, setAttempt] = useState(0)
  const { region, sample } = target ?? {}
  const hit = target && state.patch && covers(state.patch, target) ? state.patch : undefined

  useLayoutEffect(() => {
    setState({})
    return () => {
      loan.clear()
      blob.current?.controller.abort()
      blob.current = undefined
      owned.current?.bitmap.close()
      owned.current = undefined
    }
  }, [photo?.id, photo?.edit])
  useEffect(() => {
    if (!photo || !target) {
      loan.clear()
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
      // Only explicit inspection reaches this path. A developed RAW with
      // FBDD or recovery needs a fresh neutral linear decode, never the
      // ordinary 8-bit rendering. originalWindow applies rotation and mirror.
      const original = { ...photo, edit: blank() }
      if (photo.raw && precisionInspection(photo)) {
        original.edit.crop = {
          x: region.x / photo.width, y: region.y / photo.height,
          w: region.w / photo.width, h: region.h / photo.height,
        }
        const frame = await preparePrecision(original, Math.max(resizeWidth, resizeHeight), signal, loan)
        try {
          return { bitmap: await frame.display(signal), region, sample }
        } finally {
          frame.release()
        }
      }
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
