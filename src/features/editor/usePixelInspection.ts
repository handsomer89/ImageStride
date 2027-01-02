import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { monitor, onPreviewRoom } from '../../app/previewMonitor'
import { sameEdit } from '../../core/equality'
import type { Memory } from '../../engine/analysisSize'
import { nativeWindow, windowGrade, type Region } from '../../engine/nativeWindow'
import { blank, sizeOf, type Photo } from '../../core/model'
import { canShapeWindow } from '../../engine/portrait/shapeWindow'
import { fullSize } from '../../engine/fullSize'
import { PrecisionReader, precisionDisplay } from '../../engine/precision/client'
import { budgetFromSample, hasResident, residentRevision, sourceKey } from '../../engine/precision/input'
import { canUsePrecision } from '../../engine/precision/policy'
import { windowRenderer } from '../../engine/workerClient'
import { inspectionRevision, originalFile, outputFor } from '../../engine/render'
import { desktop } from '../../platform/desktop'
import { clearFrame, InspectionQueue, recentRegions } from './inspectionQueue'
import { covers, coversRegion, patchFor, type OriginalWindow, type PixelWindow } from './pixelWindow'
import { detailRegion, limitsDetail, needsDetail, previewPlan, previewRoom, usefulRegion } from './previewQuality'

const jobs = new InspectionQueue()
const settleMs = 32
type Request = { photo: Photo; session?: PrecisionReader; view: object; region?: Region; retried?: boolean }
type Frame = HTMLCanvasElement | ImageBitmap
type Check = {
  request: Request
  signal?: AbortSignal
  frame?: Frame
  region?: Region
  previous?: { region: Region; frame: Frame }[]
  rendered?: Photo['edit']
  redraw?: (next: Request) => void
  failure?: { reason: 'deferred' | 'limited' | 'failed'; attempt: Request }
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

function inspectionPlan(photo: Photo, area: Region | undefined, linear: boolean, sample?: Memory) {
  // A trimmed source also needs enough room to refill its sensor.
  if (sample && linear) {
    const budget = budgetFromSample(photo, sample)
    if (!(hasResident(photo) ? budget.allowed : budget.cache)) return false
  }
  const patch = area && nativeWindow(photo, area)
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory
  return previewPlan(photo, desktop, memory, patch && patch.w * patch.h, sample)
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
    !current.precisionSource && !current.edit.rotation &&
    tile.imageWidth === current.width && tile.imageHeight === current.height &&
    canShapeWindow(base.edit, target) ? target : undefined
  const edit = shape ? base!.edit : options.portraitDraft ? undefined : options.gradeDraft ?? current?.edit
  // Ratings and labels do not change pixels. A reload or compute change does.
  const photo = useMemo(
    () => current && edit && { ...current, edit },
    [current?.id, edit, current?.width, current?.height, current?.raw, current?.sample,
      current?.precisionSource, revision, settings],
  )
  const [visible, setVisible] = useState(!document.hidden)
  const busy = useSyncExternalStore(fullSize.subscribe, fullSize.busy)
  // Geometry, source variant, render settings and file reloads invalidate a
  // reader. Only compatible grades may change underneath an existing window.
  const eligible = visible && !busy && !limitsDetail(desktop) && ratio > 0
  const linear = useMemo(() => !!photo && canUsePrecision(photo), [photo])
  const key = eligible && photo && windowGrade(photo) && sourceKey(photo)
  const session = useMemo(() => key ? new PrecisionReader() : undefined, [key, revision, settings, edit?.rotation, edit?.mirror,
    edit?.crop?.x, edit?.crop?.y, edit?.crop?.w, edit?.crop?.h, linear])
  const valid = request && (request.photo === photo || (!!session && session === request.session))
  useLayoutEffect(() => () => session?.close(), [session])
  // Fit has its own native output pass. A competing 1:1 job would evict it.
  const wanted = eligible && !options.preferFit && needsDetail(ratio, !!valid)
  // Failures belong to one view. A live reader instead follows the geometry.
  const failed = check?.failure?.attempt
  const active = valid && eligible && (!failed || (wanted && !moving && failed.view === view &&
    (failed.photo === photo || !!options.gradeDraft)))
    ? request
    : undefined
  const result = active && check
  const needed = photo && session ? detailRegion(tile, sizeOf(photo), 2, linear) : undefined
  const hit = !result?.region || !!needed && coversRegion(result.region, needed)
  const gesture = useMemo(() => options.gradeDraft && {}, [!!options.gradeDraft])
  // Planning depends only on the view. Refill an evicted sensor only after
  // movement and drafts end, under the same live budget as the first read.
  const settled = !moving && (!linear || !gesture || (photo && hasResident(photo)))
  const latest = useRef<{ photo?: Photo; draft?: object; covered?: Frame; view: object; needed?: Region }>({ view })
  useLayoutEffect(() => {
    latest.current = { photo, draft: gesture, covered: hit ? result?.frame : undefined, view, needed }
  })
  // A previous grid can cover part of a new view only for the very same edit.
  // During a slider update keep the old plate only on its original grid.
  const changed = !sameEdit(result?.rendered, photo?.edit)
  // Use an already verified native grid on the very first wheel frame.
  // Its revision is checked again before the new view becomes ready.
  const previous = needed && !hit && !changed
    ? result?.previous?.find(item => coversRegion(item.region, needed)) : undefined
  const frame = wanted && (hit || !changed) ? (previous ?? result)?.frame : undefined
  const liveId = frame && hit && result?.request.session ? photo?.id : undefined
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
    if (!active) {
      setRequest(undefined)
      setCheck(undefined)
      return
    }
    const { photo, region } = active
    const controller = new AbortController()
    const { signal } = controller
    const recent = recentRegions<Frame>((desktop?.compact === false ? 32 : 16) * 1024 ** 2, release)
    const verified = verifyRevision(photo, linear, signal)
    let attempt = active
    let shown: Check = { request: active }
    const publish = (redraw?: Check['redraw']) => setCheck({ ...shown, previous: recent.snapshot(), redraw })
    let reader: ReturnType<typeof windowRenderer> | undefined
    signal.addEventListener('abort', () => {
      recent.clear()
      if (shown.frame) release(shown.frame)
    }, { once: true })
    const preempt = () => setRequest(undefined)
    const read = async ({ photo: target, region: area, view }: Request) => {
      if (linear) return precisionDisplay(target, signal, {
        area, reader: active.session, refill: !latest.current.draft && latest.current.view === view,
      })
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
      const now = latest.current
      if (!limited && error instanceof Error && error.message !== '原片已变化' && shown.frame &&
        now.covered === shown.frame && sameEdit(shown.rendered, now.photo?.edit)) {
        publish(redraw)
        return
      }
      desktop?.diagnosticEvent?.(limited ? 'preview.limited' : 'preview.failed', {
        megapixels: photo.width * photo.height / 1e6,
      })
      stop()
      const reason = !limited ? 'failed' : active.retried && !shown.frame ? 'limited' : 'deferred'
      setCheck({ request: active, failure: { reason, attempt } })
    }
    const accept = (frame: Frame, region: Region | undefined, target: Photo, draft?: object) => {
      if (signal.aborted) return release(frame)
      const now = latest.current
      const { frame: owned, region: lastArea, rendered = photo.edit } = shown
      const changed = !sameEdit(rendered, target.edit)
      // Never regress a settled edit, undo, or a pan back into the covered
      // area. Serial draft completions advance in order during a fast drag.
      const obsolete = !sameEdit(target.edit, now.photo?.edit) &&
        (!draft || draft !== now.draft || sameEdit(rendered, now.photo?.edit))
      const staleView = region && now.needed && !coversRegion(region, now.needed)
      if (obsolete || (owned && (staleView || (!changed && now.covered === owned)))) {
        if (!region || !owned || changed) release(frame)
        else recent.store(region, frame)
        publish(redraw)
        return
      }
      if (changed) recent.clear()
      if (owned && lastArea && region && !changed) recent.store(lastArea, owned)
      else if (owned) release(owned)
      shown = { request: active, signal, frame, region, rendered: target.edit }
      publish(active.session && redraw)
    }
    // At most one read in flight. Re-evaluate the latest view on completion.
    const redraw = (next: Request) => {
      if (signal.aborted) return
      const { draft, needed } = latest.current
      attempt = next
      publish()
      jobs.run(signal, async () => {
        if (!fullSize.automatic(signal) && !fullSize.reserve(controller)) throw Error('当前资源不足')
        if (!await inspectionPlan(next.photo, next.region, linear)) throw Error('当前资源不足')
        signal.throwIfAborted()
        const cached = needed && next.region && sameEdit(shown.rendered, next.photo.edit) ? recent.take(needed) : undefined
        const frame = await verified(cached?.frame ?? await read(next))
        return { frame, region: cached?.region ?? next.region }
      }, item => release(item.frame)).then(({ frame, region }) => accept(frame, region, next.photo, draft), fail)
    }
    // The byte reader holds a complete decoded image until it retires.
    if (region && !linear) {
      const unsubscribe = monitor?.((memory, working) => {
        if (!reader || !memory || working) return
        const { w, h } = shown.region ?? region
        if (!previewRoom(memory, photo.width * photo.height, w * h)) fail(Error('当前资源不足'))
      })
      if (unsubscribe) signal.addEventListener('abort', unsubscribe, { once: true })
    }
    signal.addEventListener('abort', preempt)
    redraw(active)
    return stop
  }, [active, request, linear])

  useEffect(() => {
    if (!active || wanted) return
    // A quick fit/100% round trip must not discard even an in-flight read.
    const timer = window.setTimeout(() => setRequest(undefined), options.preferFit === 'pending' ? 450 : 8000)
    return () => window.clearTimeout(timer)
  }, [active, wanted, options.preferFit])
  useEffect(() => {
    if (gesture || result?.failure?.reason !== 'deferred') return
    const { attempt } = result.failure
    return onPreviewRoom(async memory => !!await inspectionPlan(attempt.photo, attempt.region, linear, memory),
      () => setRequest({ ...attempt, retried: true }))
  }, [result?.failure, gesture, linear])
  useLayoutEffect(() => {
    if (!wanted || !photo || !settled) return
    // While a read is running there is no redraw callback. The completion
    // re-enters this one scheduler with the latest viewport and adjustment.
    if (request && (!result?.redraw || (!changed && hit && result.frame))) return
    const update = () => {
      const { photo: target, draft } = latest.current
      if (!target || document.hidden) return
      // Keep the existing filter footprint while editing inside its overscan.
      const region = linear && hit && result?.region ? result.region : usefulRegion(target, tile, linear)
      if (!region && (request || draft)) return setRequest(undefined)
      const next = { photo: target, view, region, session: region && session }
      if (result?.redraw) result.redraw(next)
      else setRequest(next)
    }
    if (request && (changed || options.actual)) return update()
    const timer = window.setTimeout(update, options.actual || gesture ? 0 : settleMs)
    return () => window.clearTimeout(timer)
  }, [wanted, request, result, hit, settled, view, session ?? photo, options.actual, gesture, linear, changed])

  const loading = wanted && !!result && !result.failure && (!result.frame || changed || !hit)
  return {
    canRefine: visible && !busy && !moving && !request && !wanted,
    loading,
    reading: loading && !!photo && (linear ? !hasResident(photo) : !result?.frame),
    partial: !!frame && !hit,
    updating: !!frame && changed,
    frame,
    signal: result?.signal,
    region: (previous ?? result)?.region,
    shape,
    failed: result?.failure?.reason === 'failed',
    limited: !!photo && needsDetail(ratio, false) && (!!result?.failure || !!limitsDetail(desktop)),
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
        const edge = sample < 1 ? Math.max(resizeWidth, resizeHeight) : 0
        return verified(await precisionDisplay(original, signal, { area: region, edge }))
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
