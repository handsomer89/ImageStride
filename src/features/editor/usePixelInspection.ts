import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { monitor } from '../../app/previewMonitor'
import { sameEdit } from '../../core/equality'
import PrecisionWorker from '../../engine/precision/worker?worker&inline'
import { nativeWindow, windowGrade } from '../../engine/nativeWindow'
import { blank, sizeOf, type Crop, type Photo } from '../../core/model'
import { canShapeWindow } from '../../engine/portrait/shapeWindow'
import { fullSize } from '../../engine/fullSize'
import { preparePrecision } from '../../engine/precision/client'
import { needsResidentRegion } from '../../engine/precision/previewInput'
import { canReadDetail, hasResident, originalLoan, residentRevision, sourceKey } from '../../engine/precision/input'
import { precisionFallbackReason, precisionRoute } from '../../engine/precision/policy'
import { windowRenderer } from '../../engine/workerClient'
import { inspectionFile, outputFor, sourceFor } from '../../engine/render'
import { inspectionRevision } from '../../engine/byteResident'
import { desktop } from '../../platform/desktop'
import { loadFile } from '../../platform/storage'
import { clearFrame, InspectionQueue, RecentRegions } from './inspectionQueue'
import { covers, patchFor, type OriginalWindow, type PixelWindow } from './pixelWindow'
import { detailRegion, limitsDetail, needsDetail, previewPlan, previewRoom, usefulRegion } from './previewQuality'

const jobs = new InspectionQueue()
type Request = { photo: Photo; session?: object; automatic: boolean; view?: object; region?: Crop; retried?: boolean }
type Frame = HTMLCanvasElement | ImageBitmap
type Check = {
  request: Request
  message: string
  frame?: Frame
  region?: Crop
  rendered?: Photo['edit']
  redraw?: (next: Crop, target: Photo) => void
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

function inspectionRegion(photo: Photo, tile: PixelWindow, editing = false) {
  const linear = precisionInspection(photo)
  return usefulRegion(photo, tile, linear, linear && hasResident(photo), editing)
}

async function inspectPrecision(photo: Photo, automatic: boolean, signal: AbortSignal, area?: Crop, reader?: Worker) {
  // A parked RAW may qualify for a refill. Never inflate a PNG16 on pan.
  if (automatic && !(photo.raw ? canReadDetail(photo) : hasResident(photo)))
    throw Error('当前资源不足')
  const frame = await preparePrecision(photo, 0, signal, { area, reader })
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
  gradeDraft?: Photo['edit']
  onNativeWindow?: (id?: string) => void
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
  const edit = shape ? base!.edit : options.portraitDraft ? undefined : options.gradeDraft ?? current?.edit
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
  // Geometry, source variant, render settings and file reloads invalidate a
  // reader. Only compatible grades may change underneath an existing window.
  const key = photo && windowGrade(photo) && sourceKey(photo)
  const session = useMemo(() => key ? {} : undefined, [key, revision, settings, edit?.rotation, edit?.mirror,
    edit?.crop?.x, edit?.crop?.y, edit?.crop?.w, edit?.crop?.h, photo?.transparent])
  const valid = request && (request.photo === photo ||
    (!!session && session === request.session && (!check?.failed || !!options.gradeDraft)))
  const eligible = visible && !busy && !limitsDetail(desktop) && ratio > 0
  // Fit has its own native output pass. A competing 1:1 job would evict it.
  const wanted = eligible && !options.preferFit && needsDetail(ratio, !!valid, options.actual)
  const failed = check?.request === request && check?.failed
  // Once admitted, a window belongs to this source and geometry.
  // Reuse the same job even through a brief zoom-out. The
  // coverage test below decides whether to show its result or ask for a new
  // window. A failed attempt only applies to the view that requested it.
  const active = valid && (manual || (eligible && (!failed || (wanted && !moving && request.view === view))))
    ? request
    : undefined
  const result = active && check?.request === active ? check : undefined
  const hit = !result?.region || covers(
    { region: result.region, sample: 1 },
    { region: detailRegion(tile, sizeOf(result.request.photo), 2), sample: 1 },
  )
  const latest = useRef<{ photo?: Photo; draft?: boolean; covered?: Frame }>({})
  useLayoutEffect(() => {
    latest.current = { photo, draft: !!options.gradeDraft, covered: hit ? result?.frame : undefined }
  })
  const liveId = wanted && hit && result?.region && result.frame ? photo?.id : undefined
  useLayoutEffect(() => {
    if (!liveId) return
    options.onNativeWindow?.(liveId)
    return () => options.onNativeWindow?.()
  }, [liveId, options.onNativeWindow])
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
        const target = latest.current.photo
        if (!target) return
        const region = inspectionRegion(target, tile, latest.current.draft)
        if (region || !latest.current.draft)
          setRequest({ photo: target, automatic: true, view, region, session: region && session })
      }
    }, options.gradeDraft ? 0 : 320)
    return () => window.clearTimeout(timer)
  }, [session ?? photo, request, moving, wanted, dismissed, view, !!options.gradeDraft])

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
    const planFor = (area?: Crop, target = photo) => {
      const patch = area && nativeWindow(target, area)
      const pixels = patch && patch.w * patch.h
      const resident = linear && hasResident(target)
      if (pixels && needsResidentRegion(target, pixels) && !resident) return false
      return previewPlan(target, desktop, memory, pixels, resident)
    }
    let owned: Frame | undefined
    let rendered = photo.edit
    let precision: Worker | undefined
    let reader: ReturnType<typeof windowRenderer> | undefined
    const render = async (area: Crop, target: Photo) => {
      signal.throwIfAborted()
      if (linear) {
        precision ??= new PrecisionWorker()
        return verified(await inspectPrecision(target, true, signal, area, precision))
      }
      reader ??= windowRenderer(photo, await inspectionFile(photo, signal), signal)
      return verified(await reader(area, target.edit))
    }
    signal.addEventListener('abort', () => precision?.terminate(), { once: true })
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
        if (region) return render(region, photo)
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
    const accept = (frame: Frame, region?: Crop, target = photo) => {
      if (signal.aborted) return release(frame)
      const now = latest.current
      const changed = !sameEdit(rendered, target.edit)
      // Never regress a settled edit, undo, or a pan back into the covered
      // area. Serial draft completions advance in order during a fast drag.
      const obsolete = !sameEdit(target.edit, now.photo?.edit) && (!now.draft || sameEdit(rendered, now.photo?.edit))
      if (region && !owned && obsolete) {
        // The first read can finish after pointerup. Keep its reader but
        // never promote pixels for the superseded edit.
        release(frame)
        lastArea = region
        setCheck({ request: active, region, redraw, message: '加载高清…' })
        return
      }
      if (region && owned && (obsolete || (!changed && now.covered === owned))) {
        if (changed) release(frame)
        else recent.store(region, frame)
        setCheck(old => old && { ...old, redraw })
        return
      }
      if (changed) recent.clear()
      if (owned && lastArea && region && !changed) recent.store(lastArea, owned)
      else if (owned) release(owned)
      lastArea = region
      owned = frame
      rendered = target.edit
      setCheck({ request: active, frame, region, rendered, redraw: region && redraw,
        claim: () => fullSize.claim(controller), message: '原片检查' })
    }
    const redraw = (next: Crop, target: Photo) => {
      if (!lastArea || signal.aborted) return
      // One in flight, no draft queue. Re-evaluate the latest desired
      // edit and viewport after completion, skipping intermediate inputs.
      setCheck(old => old && { ...old, redraw: undefined })
      jobs.run(signal, async () => {
        if (!await planFor(next, target)) throw Error('当前资源不足')
        signal.throwIfAborted()
        const cached = sameEdit(rendered, target.edit) && recent.take(next)
        return cached ? verified(cached) : render(next, target)
      }, release).then(frame => accept(frame, next, target), fail)
    }
    // Unlike the RGB16 reader, a byte worker can own a full decoded
    // snapshot even after the workspace evicts its original. Retire it
    // under pressure without waiting for another gesture.
    if (region && !linear) {
      const stop = monitor?.((memory, working) => {
        if (!reader || !memory || working) return
        const { w, h } = lastArea ?? region
        if (!previewRoom(memory, photo.width * photo.height, w * h)) fail(Error('当前资源不足'))
      })
      if (stop) signal.addEventListener('abort', stop, { once: true })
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
  useLayoutEffect(() => {
    if (!wanted || !photo || !result?.redraw || moving) return
    const changed = !sameEdit(result.rendered, photo.edit)
    if (!changed && hit && result.frame) return
    const update = () => {
      const next = inspectionRegion(photo, tile, changed)
      // A zoom-out may require more than the allowed window. Start over
      // through normal full-frame admission, never through the region reader.
      if (next) result.redraw!(next, photo)
      else setRequest(undefined)
    }
    if (changed) return update()
    const timer = window.setTimeout(update, 80)
    return () => window.clearTimeout(timer)
  }, [wanted, result, hit, moving, view, photo])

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
