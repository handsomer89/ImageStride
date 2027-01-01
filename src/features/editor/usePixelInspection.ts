import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { monitor, onPreviewRoom } from '../../app/previewMonitor'
import { sameEdit } from '../../core/equality'
import type { Memory } from '../../engine/analysisSize'
import { nativeWindow, windowGrade } from '../../engine/nativeWindow'
import { blank, sizeOf, type Crop, type Photo } from '../../core/model'
import { canShapeWindow } from '../../engine/portrait/shapeWindow'
import { fullSize } from '../../engine/fullSize'
import { PrecisionReader, precisionDisplay } from '../../engine/precision/client'
import { budgetFromSample, hasResident, residentRevision, sourceKey } from '../../engine/precision/input'
import { canUsePrecision } from '../../engine/precision/policy'
import { windowRenderer } from '../../engine/workerClient'
import { inspectionRevision, originalFile, outputFor } from '../../engine/render'
import { desktop } from '../../platform/desktop'
import { clearFrame, InspectionQueue, RecentRegions } from './inspectionQueue'
import { covers, patchFor, type OriginalWindow, type PixelWindow } from './pixelWindow'
import { detailRegion, limitsDetail, needsDetail, previewPlan, previewRoom, usefulRegion } from './previewQuality'

const jobs = new InspectionQueue()
const settleMs = 32
type Request = { photo: Photo; session?: PrecisionReader; view: object; region?: Crop; retried?: boolean }
type Frame = HTMLCanvasElement | ImageBitmap
type Check = {
  request: Request
  signal?: AbortSignal
  frame?: Frame
  region?: Crop
  rendered?: Photo['edit']
  redraw?: (next: Crop, target: Photo) => void
  failure?: 'deferred' | 'final'
}
function release(frame: Frame) {
  if ('close' in frame) frame.close()
  else clearFrame(frame)
}

// Capture the revision before reading. Cached windows and original patches
// must pass the same check as a newly rendered frame.
function verifyRevision(photo: Photo, linear: boolean, signal: AbortSignal) {
  const valid = linear ? residentRevision(photo) : inspectionRevision(photo)
  return async <T extends Frame>(frame: T) => {
    if (!valid || await valid(signal).catch(() => false)) return frame
    release(frame)
    throw Error('原片已变化')
  }
}

function inspectionRegion(photo: Photo, tile: PixelWindow, editing = false) {
  const linear = canUsePrecision(photo)
  return usefulRegion(photo, tile, linear, linear && hasResident(photo), editing)
}

function inspectionPlan(photo: Photo, area: Crop | undefined, linear: boolean, sample?: Memory) {
  const resident = linear && hasResident(photo)
  // A trimmed source also needs enough room to refill its sensor.
  if (sample && linear) {
    const budget = budgetFromSample(photo, sample)
    if (!(resident ? budget.allowed : budget.cache)) return false
  }
  const patch = area && nativeWindow(photo, area)
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory
  return previewPlan(photo, desktop, memory, patch && patch.w * patch.h, resident, sample)
}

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
  const [lastCheck, setCheck] = useState<Check>()
  const check = lastCheck?.request === request ? lastCheck : undefined
  // Keep the same native inspection through the gesture and its commit.
  // Precision, cropped and already-deformed frames cannot act as byte plates.
  const base = request?.photo
  const target = options.portraitDraft ?? current?.edit
  const shape = current && target && base && base.id === current.id && check?.frame && !check.region &&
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
  const [visible, setVisible] = useState(!document.hidden)
  const busy = useSyncExternalStore(fullSize.subscribe, fullSize.busy)
  // Geometry, source variant, render settings and file reloads invalidate a
  // reader. Only compatible grades may change underneath an existing window.
  const eligible = visible && !busy && !limitsDetail(desktop) && ratio > 0
  const key = eligible && photo && windowGrade(photo) && sourceKey(photo)
  const session = useMemo(() => key ? new PrecisionReader() : undefined, [key, revision, settings, edit?.rotation, edit?.mirror,
    edit?.crop?.x, edit?.crop?.y, edit?.crop?.w, edit?.crop?.h, photo?.transparent])
  const valid = request && (request.photo === photo ||
    (!!session && session === request.session && (!check?.failure || !!options.gradeDraft)))
  useLayoutEffect(() => () => session?.close(), [session])
  // Fit has its own native output pass. A competing 1:1 job would evict it.
  const wanted = eligible && !options.preferFit && needsDetail(ratio, !!valid)
  // Failures belong to one view. A live reader instead follows the geometry.
  const active = valid && eligible && (!check?.failure || (wanted && !moving && request.view === view))
    ? request
    : undefined
  const result = active && check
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
  useEffect(() => {
    const update = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [])
  useLayoutEffect(() => {
    if (!photo || request || moving || !wanted) return
    const begin = () => {
      const { photo: target, draft } = latest.current
      if (!target || document.hidden) return
      const region = inspectionRegion(target, tile, draft)
      if (region || !draft) setRequest({ photo: target, view, region, session: region && session })
    }
    const timer = window.setTimeout(begin, options.actual || options.gradeDraft ? 0 : settleMs)
    return () => window.clearTimeout(timer)
  }, [session ?? photo, request, moving, wanted, view, !!options.gradeDraft, options.actual])

  useLayoutEffect(() => {
    if (!active) {
      setRequest(undefined)
      setCheck(undefined)
      return
    }
    const { photo, region } = active
    const linear = canUsePrecision(photo)
    const controller = new AbortController()
    const { signal } = controller
    const recent = new RecentRegions<Frame>((desktop?.compact === false ? 32 : 16) * 1024 ** 2, release)
    const verified = verifyRevision(photo, linear, signal)
    let shown: Check = { request: active }
    let reader: ReturnType<typeof windowRenderer> | undefined
    signal.addEventListener('abort', () => {
      recent.clear()
      if (shown.frame) release(shown.frame)
    }, { once: true })
    const preempt = () => setRequest(undefined)
    const read = async (target: Photo, area?: Crop) => {
      if (!fullSize.automatic(signal) && !fullSize.reserve(controller)) throw Error('当前资源不足')
      if (!await inspectionPlan(target, area, linear)) throw Error('当前资源不足')
      signal.throwIfAborted()
      const cached = area && sameEdit(shown.rendered, target.edit) && recent.take(area)
      if (cached) return cached
      if (linear) return precisionDisplay(target, signal, { area, reader: active.session })
      if (!area) return outputFor(target, 0, false, undefined, { signal })
      reader ??= windowRenderer(photo, await originalFile(photo, signal), signal)
      return reader(area, target.edit)
    }
    const stop = () => {
      signal.removeEventListener('abort', preempt)
      controller.abort()
    }
    const fail = (error: unknown) => {
      if (signal.aborted) return
      const limited = error instanceof Error && (error.message === '当前资源不足' || error.message === '可用内存不足')
      desktop?.diagnosticEvent?.(limited ? 'preview.limited' : 'preview.failed', {
        megapixels: photo.width * photo.height / 1e6,
      })
      stop()
      const retry = limited && (!active.retried || !!shown.frame)
      setCheck({ request: active, failure: retry ? 'deferred' : 'final' })
    }
    const accept = (frame: Frame, region: Crop | undefined, target: Photo) => {
      if (signal.aborted) return release(frame)
      const now = latest.current
      const { frame: owned, region: lastArea, rendered = photo.edit } = shown
      const changed = !sameEdit(rendered, target.edit)
      // Never regress a settled edit, undo, or a pan back into the covered
      // area. Serial draft completions advance in order during a fast drag.
      const obsolete = !sameEdit(target.edit, now.photo?.edit) && (!now.draft || sameEdit(rendered, now.photo?.edit))
      if (region && (obsolete || (owned && !changed && now.covered === owned))) {
        if (!owned || changed) release(frame)
        else recent.store(region, frame)
        setCheck({ ...shown, redraw })
        return
      }
      if (changed) recent.clear()
      if (owned && lastArea && region && !changed) recent.store(lastArea, owned)
      else if (owned) release(owned)
      shown = { request: active, signal, frame, region, rendered: target.edit }
      setCheck(region ? { ...shown, redraw } : shown)
    }
    // At most one read in flight. Re-evaluate the latest view on completion.
    const redraw = (next: Crop | undefined, target: Photo) => {
      setCheck(shown)
      jobs.run(signal, () => read(target, next).then(verified), release)
        .then(frame => accept(frame, next, target), fail)
    }
    // Unlike the RGB16 reader, a byte worker can own a full decoded
    // snapshot even after the workspace evicts its original. Retire it
    // under pressure without waiting for another gesture.
    if (region && !linear) {
      const unsubscribe = monitor?.((memory, working) => {
        if (!reader || !memory || working) return
        const { w, h } = shown.region ?? region
        if (!previewRoom(memory, photo.width * photo.height, w * h)) fail(Error('当前资源不足'))
      })
      if (unsubscribe) signal.addEventListener('abort', unsubscribe, { once: true })
    }
    signal.addEventListener('abort', preempt)
    redraw(region, photo)
    return stop
  }, [active, request])

  useEffect(() => {
    if (!active || wanted) return
    // A quick fit/100% round trip must not discard even an in-flight read.
    const timer = window.setTimeout(() => setRequest(undefined), options.preferFit === 'pending' ? 450 : 8000)
    return () => window.clearTimeout(timer)
  }, [active, wanted, options.preferFit])
  useEffect(() => {
    if (!active || result?.failure !== 'deferred') return
    const linear = canUsePrecision(active.photo)
    return onPreviewRoom(async memory => !!await inspectionPlan(active.photo, active.region, linear, memory),
      () => setRequest({ ...active, retried: true }))
  }, [active, result?.failure])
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
    if (changed || options.actual) return update()
    const timer = window.setTimeout(update, settleMs)
    return () => window.clearTimeout(timer)
  }, [wanted, result, hit, moving, view, photo, options.actual])

  return {
    canRefine: visible && !busy && !moving && !request && !wanted,
    loading: wanted && !!result && !result.failure && (!result.frame || (!hit && !result.redraw) || !sameEdit(result.rendered, photo?.edit)),
    frame: wanted && hit ? result?.frame : undefined,
    signal: result?.signal,
    region: result?.region,
    shape,
    limited: needsDetail(ratio, false) && (!!result?.failure || !!limitsDetail(desktop)),
  }
}

type OriginalPatch = Pick<OriginalWindow, 'region' | 'sample'> & { bitmap: ImageBitmap }

// A comparison shares the active preview's admission and lifetime. Never
// launch an independent full-frame decode or apply the edited RAW variant.
export function useOriginalPatch(photo?: Photo, target?: OriginalWindow, signal?: AbortSignal) {
  const [patch, setPatch] = useState<OriginalPatch>()
  const owned = useRef<OriginalPatch>(undefined)
  const hit = target && patch && covers(patch, target) ? patch : undefined
  const { region, sample } = target ?? {}
  useLayoutEffect(() => {
    setPatch(undefined)
    return () => {
      owned.current?.bitmap.close()
      owned.current = undefined
    }
  }, [signal])
  useEffect(() => {
    if (!photo || !target || !signal || hit) return
    const { region, sample, resizeWidth, resizeHeight } = patchFor(target, photo.width, photo.height)
    let current = true
    const read = async () => {
      if (!current) return
      const original = { ...photo, edit: blank() }
      const linear = canUsePrecision(original)
      const verified = verifyRevision(original, linear, signal)
      if (linear) {
        if (!hasResident(original)) return
        return verified(await precisionDisplay(original, signal, { area: region }))
      }
      const file = await originalFile(original, signal)
      signal.throwIfAborted()
      if (!current) return
      return verified(await createImageBitmap(file, region.x, region.y, region.w, region.h,
        sample < 1 ? { resizeWidth, resizeHeight, resizeQuality: 'high' } : {}))
    }
    const timer = window.setTimeout(() => {
      jobs.run(signal, read, image => image?.close()).then(bitmap => {
        if (!bitmap) return
        if (!current || signal.aborted) return bitmap.close()
        owned.current?.bitmap.close()
        setPatch(owned.current = { bitmap, region, sample })
      }, () => {}) // Keep the neutral working image if the source is unavailable.
    }, owned.current ? 32 : 0)
    return () => { current = false; window.clearTimeout(timer) }
  }, [signal, hit, region?.x, region?.y, region?.w, region?.h, sample])
  return hit
}
