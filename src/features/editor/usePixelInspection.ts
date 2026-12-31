import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { blank, type Crop, type Photo } from '../../core/model'
import { canShapeWindow } from '../../engine/portrait/shapeWindow'
import { fullSize } from '../../engine/fullSize'
import { preparePrecision } from '../../engine/precision/client'
import { needsResidentRegion } from '../../engine/precision/previewInput'
import { canReadDetail, hasResident, originalLoan, residentRevision } from '../../engine/precision/input'
import { precisionFallbackReason, precisionRoute } from '../../engine/precision/policy'
import { windowRenderer } from '../../engine/workerClient'
import { inspectionFile, outputFor, sourceFor } from '../../engine/render'
import { inspectionRevision } from '../../engine/byteResident'
import { desktop } from '../../platform/desktop'
import { loadFile } from '../../platform/storage'
import { clearFrame, InspectionQueue, RecentRegions } from './inspectionQueue'
import { covers, patchFor, type OriginalWindow, type PixelWindow } from './pixelWindow'
import { detailRegion, limitsDetail, needsDetail, previewPlan, usefulRegion } from './previewQuality'

const jobs = new InspectionQueue()
type Request = { photo: Photo; automatic: boolean; view?: object; region?: Crop; retried?: boolean }
type Frame = HTMLCanvasElement | ImageBitmap
type Check = {
  request: Request
  message: string
  frame?: Frame
  region?: Crop
  redraw?: (next?: Crop, idleView?: object) => void
  upgrade?: boolean
  claim?: () => void
  failed?: boolean
  retryable?: boolean
}
function release(frame: Frame) {
  if ('close' in frame) frame.close()
  else clearFrame(frame)
}

function precisionInspection(photo: Photo) {
  return precisionRoute(photo) === 'auto' && !precisionFallbackReason(photo)
}

function inspectionRegion(photo: Photo, tile: PixelWindow) {
  const linear = precisionInspection(photo)
  // PNG16 regions only use the already decoded sRGB raster.
  if (linear && !photo.raw && !hasResident(photo)) return
  return usefulRegion(photo, tile, linear, linear && hasResident(photo))
}

async function inspectPrecision(photo: Photo, automatic: boolean, signal: AbortSignal, area?: Crop, idle = false) {
  // A parked RAW may qualify for a refill. Never inflate a PNG16 on pan.
  if (automatic && !(photo.raw ? canReadDetail(photo) : hasResident(photo)))
    throw Error('当前资源不足')
  const frame = await preparePrecision(photo, 0, signal, { area, idle })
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
  tile: PixelWindow
  ratio: number
  preferFit?: false | 'pending' | 'ready'
  actual?: boolean
  moving: boolean
  portraitDraft?: Photo['edit']
}

export function usePixelInspection(current: Photo | undefined, options: Options) {
  const { revision, settings, view, tile, ratio, moving } = options
  const [request, setRequest] = useState<Request>()
  const [check, setCheck] = useState<Check>()
  // Keep the same native inspection through the gesture and its commit.
  // Precision, cropped and already-deformed frames cannot act as byte plates.
  const base = request?.photo
  const target = options.portraitDraft ?? current?.edit
  const shape = current && target && base && base.id === current.id && check?.frame && check.request === request && !check.region &&
    !current.precisionSource && !current.transparent && !current.edit.rotation &&
    tile.imageWidth === current.width && tile.imageHeight === current.height &&
    canShapeWindow(base.edit, target) ? target : undefined
  const edit = shape ? base!.edit : options.portraitDraft ? undefined : current?.edit
  // Ratings and labels do not change pixels. A reload or compute change does.
  const photo = useMemo(
    () => current && edit && { ...current, edit },
    [current?.id, edit, current?.width, current?.height, current?.raw, current?.sample,
      current?.precisionSource, current?.transparent, revision, settings],
  )
  const [pinned, setPinned] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const [visible, setVisible] = useState(!document.hidden)
  const busy = useSyncExternalStore(fullSize.subscribe, fullSize.busy)
  const manual = !!request && (!request.automatic || pinned)
  const valid = request && request.photo === photo
  const eligible = visible && !busy && !limitsDetail(desktop) && ratio > 0
  // Fit has its own native output pass. A competing 1:1 job would evict it.
  const wanted = eligible && !options.preferFit && needsDetail(ratio, !!valid, options.actual)
  const failed = check?.request === request && check?.failed
  // Once admitted, a render belongs to the photo and edit, not the gesture.
  // Reuse the same job even through a brief zoom-out. The
  // coverage test below decides whether to show its result or ask for a new
  // window. A failed attempt only applies to the view that requested it.
  const active = valid && (manual || (eligible && (!failed || (wanted && !moving && request.view === view))))
    ? request
    : undefined
  const result = active && check?.request === active ? check : undefined
  const hit = !result?.region || covers(
    { region: result.region, sample: 1 },
    { region: detailRegion(tile, result.request.photo, 2), sample: 1 },
  )
  const latest = useRef<{ idle?: object; covered?: Frame }>({})
  useLayoutEffect(() => {
    latest.current = {
      idle: wanted && hit && !moving ? view : undefined,
      covered: hit ? result?.frame : undefined,
    }
  }, [wanted, hit, moving, view, result?.frame])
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
        setRequest({ photo, automatic: true, view, region: inspectionRegion(photo, tile) })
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
    const linear = precisionInspection(photo)
    const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory
    const controller = new AbortController()
    const { signal } = controller
    const recent = new RecentRegions<Frame>((desktop?.compact === false ? 32 : 16) * 1024 ** 2, release)
    let lastArea: Crop | undefined
    const validSource = linear ? residentRevision(photo) : inspectionRevision(photo)
    const verified = async (frame: Frame) => {
      try {
        if (validSource && !await validSource(signal)) throw Error('原片已变化')
        return frame
      } catch (error) {
        release(frame)
        throw error
      }
    }
    const regionOnly = region && needsResidentRegion(photo, region.w * region.h)
    const planFor = (area?: Crop) => {
      const resident = linear && hasResident(photo)
      if (regionOnly && (!area || !resident)) return false
      return previewPlan(photo, desktop, memory, area && area.w * area.h, resident)
    }
    let owned: Frame | undefined
    let upgrade = false
    let file: Blob | ImageBitmap | undefined
    let reader: ReturnType<typeof windowRenderer> | undefined
    let readerController: AbortController | undefined
    const closeReader = () => {
      readerController?.abort()
      readerController = reader = undefined
    }
    // A whole rectangle through the same worker reuses its decoded bitmap.
    // The worker can be retired as soon as the full result is available.
    const render = (area?: Crop, idle = false) => {
      signal.throwIfAborted()
      if (linear) return inspectPrecision(photo, true, signal, area, idle)
      if (!reader) {
        readerController = new AbortController()
        reader = windowRenderer(photo, file!, readerController.signal)
        if (!upgrade) file = undefined
      }
      return reader(area ?? { x: 0, y: 0, w: photo.width, h: photo.height })
    }
    signal.addEventListener('abort', closeReader, { once: true })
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
        if (!fullSize.reserve(controller)) throw Error('当前资源不足')
        const plan = await planFor(region)
        if (!plan) throw Error('当前资源不足')
        signal.throwIfAborted()
        report('加载高清…')
        if (region) {
          upgrade = plan === 'full'
          if (!linear) {
            file = await inspectionFile(photo, signal)
            return verified(await render(region))
          }
          return render(region)
        }
      }
      if (linear) return inspectPrecision(photo, automatic, signal)
      if (automatic) return verified(await outputFor(photo, 0, false, undefined, { signal }))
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
      const limited = error instanceof Error && (error.message === '当前资源不足' || error.message === '可用内存不足')
      desktop?.diagnosticEvent?.(limited ? 'preview.limited' : 'preview.failed', {
        megapixels: photo.width * photo.height / 1e6,
      })
      signal.removeEventListener('abort', preempt)
      controller.abort()
      recent.clear()
      if (owned) release(owned)
      owned = undefined
      setCheck({ request: active, message: '原片检查失败 · ' + failure(error), failed: true, retryable: limited })
    }
    const accept = (frame: Frame, region?: Crop) => {
      if (signal.aborted) return release(frame)
      // Panning back to the displayed tile while a different tile renders
      // should never replace a usable frame with an off-screen rectangle.
      if (region && owned && latest.current.covered === owned) {
        recent.store(region, frame)
        setCheck(old => old && { ...old, redraw })
        return
      }
      if (!region) {
        recent.clear()
        closeReader()
        file = undefined
      }
      if (owned && lastArea && region) recent.store(lastArea, owned)
      else if (owned) release(owned)
      lastArea = region
      owned = frame
      setCheck({ request: active, frame, region, redraw: region && redraw, upgrade,
        claim: () => fullSize.claim(controller), message: '原片检查' })
    }
    const redraw = (next?: Crop, idleView?: object) => {
      if (!lastArea || signal.aborted) return
      const area = idleView ? lastArea : next
      // Only one request in flight. A late tile must still cover the latest
      // view before it can be displayed. Otherwise request just the last view.
      setCheck((old) => old && { ...old, redraw: undefined })
      jobs.run(signal, async () => {
        const plan = await planFor(area)
        signal.throwIfAborted()
        if (idleView && (latest.current.idle !== idleView || plan !== 'full' || document.hidden ||
          document.querySelector('dialog[open]') || (linear && !hasResident(photo)))) return
        if (!plan) throw Error('当前资源不足')
        const cached = next && recent.take(next)
        if (cached) return verified(cached)
        const frame = await render(next, !!idleView)
        return linear ? frame : verified(frame)
      }, frame => { if (frame) release(frame) }).then(
        frame => {
          if (frame) return accept(frame, next)
          // View changed during the memory check, or the budget shrank.
          if (!signal.aborted) setCheck(old => old && { ...old, redraw, upgrade: false })
        },
        error => {
          if (!idleView) return fail(error)
          if (signal.aborted) return
          // A failed optional pass must leave the current tile usable.
          // Reopen a failed bitmap reader from the same Blob on the next pan.
          closeReader()
          upgrade = false
          setCheck(old => old && { ...old, redraw, upgrade: false })
        },
      )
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
    if (!active || manual || wanted) return
    // A verified fit restores synchronously. Keep the native window warm
    // unless a new fit render actually needs the shared preview slot.
    if (options.preferFit === 'pending') return setRequest(undefined)
    const timer = window.setTimeout(() => setRequest(undefined), 8000)
    return () => window.clearTimeout(timer)
  }, [active, manual, wanted, options.preferFit])
  useEffect(() => {
    // A foreground operation may still be returning its buffers. Recheck
    // the budget once, never poll or retry an offline master on a timer.
    if (!active || manual || active.retried || !result?.retryable || moving || !wanted) return
    const timer = window.setTimeout(() => {
      if (!document.hidden && !document.querySelector('dialog[open]') && !fullSize.busy())
        setRequest({ ...active, retried: true })
    }, 1500)
    return () => window.clearTimeout(timer)
  }, [active, manual, result, moving, wanted])
  useEffect(() => {
    if (!wanted || !result?.redraw || moving || (hit && !result.upgrade)) return
    const timer = window.setTimeout(() => {
      if (hit) result.redraw!(undefined, view)
      else result.redraw!(inspectionRegion(result.request.photo, tile))
    }, hit ? 650 : 160)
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
    canRefine: visible && !busy && !moving && !request && !wanted,
    active: !!active && manual,
    loading: (manual || wanted) && !!result && !result.failed && (!result.frame || (!hit && !result.redraw)),
    frame: (manual || wanted) && hit ? result?.frame : undefined,
    region: result?.region,
    shape,
    limited: needsDetail(ratio, false, options.actual) && (!!result?.failed || !!limitsDetail(desktop)),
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
        const frame = await preparePrecision(original, Math.max(resizeWidth, resizeHeight), signal, { original: loan })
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
