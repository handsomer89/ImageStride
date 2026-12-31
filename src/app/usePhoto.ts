import { tr } from '../i18n/index.ts'
import { useEffect, useLayoutEffect, useState, useMemo, useRef, useCallback } from 'react'
import { PhotoSources, sourceBytes } from './photoSources'
import { preloadNeighbors, previewCacheBudget, previewNeighbors, previewPrefix } from './previewNeighbors'
import { fullSize } from '../engine/fullSize'
import { byteCandidate, selectByte, trimByte, bindBytePreview } from '../engine/byteResident'
import { windowDemand, workingEdge } from '../engine/displayDemand'
import { previewEdge, type Memory } from '../engine/analysisSize'
import { monitor } from './previewMonitor'
import { resizeLayerCache } from '../engine/layers'
import { effectBudget, rawDecodeBudget } from '../engine/previewMemory'
import { gpuInfo } from '../engine/gpu'
import { pointwise } from '../engine/pointwise'
import { applyNetwork } from '../engine/develop/neural'
import { useModels } from '../features/models/ModelCenter'
import { desktop } from '../platform/desktop'
import { denoiseFailure } from '../platform/inferenceError'
import { preferredAdapter } from '../platform/models'
import { sourceFor, renderPixels, read, resize, pixelsCanvas } from '../engine/render'
import { renderLook } from '../engine/workerClient'
import type { Overlay } from '../engine/masks/semantic'
import type { Edit, Photo, Spot } from '../core/model'
import { planSpot } from '../engine/healing/spot'
import { appendSpot } from '../engine/healing/spotPreview'
import { classicToneEdit } from '../engine/portrait/toneMode'
import { classicFor } from '../engine/develop/reference'
import { decodeVariant, denoiseKey, type CameraInfo } from '../engine/develop/settings'
import { needsCamera } from './rawMetadata'
import { useDraftRender } from './useDraftRender'
import { hasShape } from '../engine/portrait/warpBase'
import { usePrecisionPhoto } from './usePrecisionPhoto'
import { precisionFallbackReason } from '../engine/precision/policy'
export type Comparison = 'repair' | 'tone' | 'noise' | 'baseline' | 'guard' | 'light' | null

function previewPass(edit: Edit, hardware: boolean) {
  return denoiseKey(edit, hardware, hardware && edit.develop?.neural ? preferredAdapter() : undefined)
}

export function usePhoto(
  current: Photo | undefined,
  edit: Edit,
  draft: boolean,
  hardware: boolean,
  overlay: Overlay,
  reload: number,
  compare: Comparison = null,
  onCameraReady?: (photo: Photo, info: CameraInfo) => void,
  visible = true,
  strip?: {
    displayEdge?: { current: number }
    stage?: { current: HTMLElement | null }
    photos: Photo[]
    visibleIds: { current: string[] }
    project: string
    idle: boolean
  },
) {
  const id = current?.id
  const compact = desktop?.compact ?? true
  const economy = !!desktop?.limitDetail || (compact && desktop?.memoryProfile !== 'auto')
  const [loaded, setSource] = useState<{ key: string; c: HTMLCanvasElement; pixels?: ImageData } | null>(null)
  const [failedKey, setFailedKey] = useState<string>()
  // Re-apply the current edit to the ungraded input on every switch.
  const [cache] = useState(() => {
    const { bytes, limit } = previewCacheBudget(undefined, compact, economy)
    return new PhotoSources<HTMLCanvasElement>(desktop ? bytes : 0, limit)
  })
  const variant = current?.raw ? decodeVariant(edit.develop) : 0
  const latestMemory = useRef<Memory | undefined>(undefined)
  // Reuse the same size for speculative neighbors and the selection they
  // become. A memory sample must not cause a second decode of a live image.
  const edgeFor = (photo?: Photo) => workingEdge(previewEdge(compact), windowDemand(),
    photo?.width ?? 0, photo?.height ?? 0, !!desktop && economy, latestMemory.current)
  const edge = useMemo(() => edgeFor(current), [compact, economy, reload, strip?.project, id, current?.width, current?.height])
  const prefix = previewPrefix(current, reload, compact, undefined, strip?.project, edge)
  const key = prefix + variant
  const [base, setBase] = useState<{ prefix: string; c?: HTMLCanvasElement }>()
  const [recovered, setRecovered] = useState<{ prefix: string; c?: HTMLCanvasElement }>()
  const models = useModels()
  const neural = edit.develop?.neural ?? 0
  const algorithm = edit.develop?.model ?? 'denoise'
  const prepared = models.state[algorithm]?.state === 'ready'
  const linear = usePrecisionPhoto(current, edit, draft, hardware, reload, visible, !!overlay || !!compare,
    !!neural && !prepared, strip?.project, strip?.displayEdge, strip?.stage)
  // On a hit the first paint already has the correct unedited source.
  // The normal focus effect still adopts it and pins it for this selection.
  const hit = visible && !linear.active && loaded?.key !== key ? cache.peek(key) : undefined
  const source = hit ? { key, c: hit, pixels: undefined } : loaded
  const error = failedKey === key
  const [lastNetwork, setNetwork] = useState<{
    pixels: ImageData
    pass: string
    output?: ImageData
    error?: string
  }>()
  const [retryCount, retry] = useState(0)
  const previewJob = useRef<{ active: boolean; next?: () => Promise<void> }>({ active: false })
  const loadPreview = (photo: Photo, target: Edit, signal?: AbortSignal, size = edge) =>
    sourceFor({ ...photo, edit: target }, size, signal)
  const previewSource = useCallback(
    (target: Edit) => {
      if (!current) return Promise.reject(Error('请选择照片'))
      const id = prefix + (current.raw ? decodeVariant(target.develop) : 0)
      return cache.get(id, () => loadPreview(current, target))
    },
    [prefix, current],
  )
  // Adopt a matching speculative read before the previous idle effect exits.
  useLayoutEffect(() => () => cache.clear(), [cache, strip?.project, reload])
  useLayoutEffect(() => cache.select(key), [key, cache])
  useLayoutEffect(() => selectByte(current && visible && !linear.active ? current : undefined),
    [id, reload, strip?.project, current?.width, current?.height, visible, linear.active])
  useEffect(() => {
    setFailedKey(undefined)
    if (!current || !visible || linear.active) {
      cache.cancelFocus()
      if (loaded?.key !== key) setSource(null)
      // Choosing a precision RAW should not evict recent JPEGs.
      if (!current || !visible) cache.trim()
      return
    }
    if (loaded?.key === key) return
    let live = true
    cache.focus(key, signal => loadPreview(current, edit, signal), () => live, !!current.raw).then(
      (c) => {
        if (live && c) setSource({ c, key })
      },
      () => {
        if (live) setFailedKey(key)
      },
    )
    return () => {
      live = false
    }
  }, [key, visible, linear.active])
  // Reusing a cached frame must not silently authorize a disconnected drive.
  // The main process only re-samples a file when its identity has changed.
  useEffect(() => {
    if (!visible || !id || current?.sample !== undefined || !desktop?.originalAvailable) return
    const available = desktop.originalAvailable
    let live = true
    const check = async () => {
      const found = await available(id).catch(() => false)
      if (live && !found) setFailedKey(key)
    }
    if (loaded?.key === key || cache.peek(key)) void check()
    window.addEventListener('focus', check)
    return () => {
      live = false
      window.removeEventListener('focus', check)
    }
  }, [visible, key])
  // Keep the same picture visible during a RAW development switch. Never
  // display the previous photo or orientation under another one's controls.
  const original = !linear.active && source?.key.startsWith(prefix) && !error ? source.c : null
  const waiting = source?.key !== key
  useLayoutEffect(() => {
    if (current && original && !waiting && !linear.active) bindBytePreview(current, original)
  }, [id, original, waiting, linear.active])
  // The main process fills its metadata cache during RAW decoding. Query it
  // only once the correct preview is ready, without a second file read.
  const cameraReady = linear.active ? !!linear.frame : !!original && !waiting
  const missingCamera = needsCamera(current)
  useEffect(() => {
    if (!desktop || !current || !missingCamera || !cameraReady || !onCameraReady) return
    let active = true
    void desktop
      .cameraInfo(current.id)
      .then((camera) => {
        if (active && camera) onCameraReady(current, camera)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [id, missingCamera, cameraReady, onCameraReady])
  useEffect(() => {
    if (!current || !variant || !original) {
      setBase(undefined)
      return
    }
    if (waiting) return
    let active = true
    previewSource({ ...edit, develop: undefined })
      .then((c) => {
        if (active) setBase({ prefix, c })
      })
      .catch(() => {
        if (active) setBase({ prefix })
      })
    return () => {
      active = false
    }
  }, [prefix, !!variant, original, waiting])
  const unedited = base?.prefix === prefix ? base : undefined
  const before = variant ? (unedited?.c ?? original) : original
  // The original-image shortcut always uses the unmodified decode. Only
  // a comparison combining recovery and FBDD needs a third preview variant.
  const referenceNeeded = compare === 'baseline' && !!current?.raw && !!edit.develop?.fbdd
  const recoverReference = referenceNeeded && !!edit.develop?.recover
  useEffect(() => {
    if (!recoverReference || !original || !edit.develop) {
      setRecovered(undefined)
      return
    }
    if (waiting) return
    let live = true
    previewSource({ ...edit, develop: { ...edit.develop, fbdd: 0 } })
      .then((c) => {
        if (live) setRecovered({ prefix, c })
      })
      .catch(() => {
        if (live) setRecovered({ prefix })
      })
    return () => {
      live = false
    }
  }, [prefix, recoverReference, !!original, waiting])
  const reference = recoverReference ? (recovered?.prefix === prefix ? recovered : undefined) : unedited
  const noiseBase = referenceNeeded ? reference?.c : original
  const pixels = useMemo(() => (original ? (source?.pixels ?? read(original)) : null), [original])
  const pass = original && !waiting && prepared ? previewPass(edit, hardware) : ''
  const network = lastNetwork?.pixels === pixels && lastNetwork.pass === pass ? lastNetwork : undefined
  const denoised = network?.output ?? (pass && original ? cache.denoised(key, original, pass) : undefined)
  useLayoutEffect(() => {
    if (visible && !draft && original && !waiting) cache.rememberNoise(key, original, pass, denoised)
  }, [cache, visible, draft, key, original, waiting, pass, denoised])
  useEffect(() => {
    if (!visible) return
    if (!pass || !pixels) {
      setNetwork(undefined)
      return
    }
    if (denoised) {
      // The visible edit can keep using its input after a pressure eviction.
      if (!network?.output) setNetwork({ pixels, pass, output: denoised })
      return
    }
    setNetwork(undefined)
    const controller = new AbortController()
    const { signal } = controller
    // Keep the loaded network warm. Rapid changes replace the one waiting
    // preview without cloning several full frames into the worker queue.
    const job = previewJob.current
    const render = async () => {
      try {
        const output = await applyNetwork(
          pixels,
          neural,
          signal,
          undefined,
          undefined,
          hardware,
          algorithm,
        )
        if (!signal.aborted) setNetwork({ pixels, pass, output })
      } catch (error) {
        if (!signal.aborted) setNetwork({ pixels, pass, error: denoiseFailure(error) })
      }
    }
    const timer = window.setTimeout(async () => {
      job.next = render
      if (job.active) return
      job.active = true
      try {
        while (job.next) {
          const next = job.next
          job.next = undefined
          await next()
        }
      } finally {
        job.active = false
      }
    }, 275)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
      if (job.next === render) job.next = undefined
    }
  }, [visible, pixels, pass, neural, hardware, algorithm, retryCount])
  const clean = denoised ?? pixels
  const notice =
    waiting && current?.raw
      ? original || !current.thumb
        ? '正在重新解码 RAW…'
        : '正在解码 RAW · 当前显示原片缩略图'
      : waiting && visible && current?.thumb && !error
        ? '正在读取照片…'
        : referenceNeeded && !noiseBase
          ? reference
            ? '无法读取降噪前的 RAW，请关闭对比后重试'
            : '正在读取降噪前的 RAW…'
          : !neural
            ? ''
            : !prepared
              ? 'AI 降噪不可用，请安装模型'
              : denoised
                ? ''
                : (network?.error ?? '正在本机降噪…')
  const pressure = useRef({ workingBytes: 0, background: false })
  const sampleMemory = useCallback(async () => {
    const state = pressure.current
    const memory = await desktop?.previewMemory?.().catch(() => undefined)
    return pressure.current === state ? memory : undefined
  }, [])
  const lastRawBudget = useRef<number | undefined>(undefined)
  useEffect(() => monitor?.((memory, workingBytes, background) => {
    latestMemory.current = memory
    trimByte(memory, workingBytes, background)
    const state = pressure.current
    if (state.workingBytes !== workingBytes || state.background !== background) {
      pressure.current = { workingBytes, background }
      if (background || workingBytes) {
        cache.cancelPreload()
        cache.retainNeighbors([])
      }
    }
    const { bytes, limit } = previewCacheBudget(memory, compact, economy, workingBytes, background)
    cache.resize(bytes, limit)
    resizeLayerCache(effectBudget(memory, workingBytes, background).layers)
    const budget = rawDecodeBudget(memory, workingBytes, background)
    if (desktop?.resizeRawCache && budget !== lastRawBudget.current) {
      lastRawBudget.current = budget
      void desktop.resizeRawCache(budget).catch(() => { lastRawBudget.current = undefined })
    }
  }), [cache, compact, economy])
  const idle = strip?.idle && visible && !draft && !overlay && !compare && !notice && !!original && !waiting
  useEffect(() => {
    const device = desktop
    if (!device || !idle || !strip || !id || !original) return
    if (strip.photos.length < 2) return cache.trim()
    let generation = 0, timer = 0, idleRequest = 0, held = false
    const tried = new Set<string>()
    const start = async (token: number, snapshot: typeof pressure.current) => {
      const active = () => token === generation && !document.hidden && document.hasFocus() &&
        pressure.current === snapshot && !snapshot.background && !snapshot.workingBytes &&
        !fullSize.busy() && !document.querySelector('dialog[open]')
      if (!active()) return
      const neighbors = previewNeighbors(strip.photos, strip.visibleIds.current, id, reload, compact, strip.project, edgeFor)
      cache.retainNeighbors(neighbors.map(entry => entry.key))
      const pending = neighbors.filter((entry) => !tried.has(entry.key))
      if (!pending.length && cache.bytes <= sourceBytes(original)) return
      await preloadNeighbors(
        pending,
        active,
        async () => {
          // Yield before each memory check, then sample immediately before
          // the read. A wheel or a selection can interrupt either wait.
          await new Promise<void>((resolve) => {
            idleRequest = window.requestIdleCallback(() => resolve())
          })
          return active() ? sampleMemory() : undefined
        },
        async (entry) => {
          const proceed = await cache.preload(entry.key, entry.bytes, async (controller) => {
            // A RAW neighbour may borrow an existing in-memory decode only.
            if (!fullSize.prefetch(controller)) {
              controller.abort()
              return
            }
            return loadPreview(entry.photo, entry.photo.edit, controller.signal, entry.edge)
          })
          if (proceed) tried.add(entry.key)
          return proceed
        },
        () => {
          cache.trim()
          tried.clear()
        },
      )
    }
    const stop = () => {
      generation++
      clearTimeout(timer)
      window.cancelIdleCallback(idleRequest)
      cache.cancelPreload()
    }
    const schedule = (event?: Event) => {
      // Selection itself will cancel or adopt the speculative read.
      if (event instanceof KeyboardEvent && event.key.startsWith('Arrow')) return
      if (event?.type === 'pointerdown' && event.target instanceof Element && event.target.closest('.fs-photo')) return
      if (event?.type === 'pointerdown') held = true
      if (event?.type === 'pointerup' || event?.type === 'pointercancel') {
        if (!held) return
        held = false
      }
      stop()
      if (event?.type === 'blur' || event?.type === 'visibilitychange') {
        held = false
        return
      }
      if (held || document.hidden || !document.hasFocus()) return
      const token = generation
      const snapshot = pressure.current
      timer = window.setTimeout(() => void start(token, snapshot).catch(() => {}), 850)
    }
    const events = ['pointerdown', 'pointerup', 'pointercancel', 'wheel', 'keydown', 'visibilitychange']
    for (const event of events) document.addEventListener(event, schedule, { capture: true, passive: true })
    window.addEventListener('blur', schedule)
    schedule()
    return () => {
      stop()
      for (const event of events) document.removeEventListener(event, schedule, true)
      window.removeEventListener('blur', schedule)
    }
  }, [cache, idle, id, strip?.photos, strip?.visibleIds, reload, compact, key, original, sampleMemory])
  // A simple adjustment fits one 2048 px WebGL tile. Desktop hardware
  // preferences alone don't guarantee an accelerated rendering context.
  const clearDraft = draft && clean && hardware && !economy && !overlay && !compare &&
    pointwise({ edit }) && gpuInfo().available
  // Even a proxy larger than the viewport can blur text when its sampling
  // grid changes. Keep the settled source throughout a geometry gesture.
  const shaping = draft && (edit.portrait !== current?.edit.portrait || edit.warps !== current?.edit.warps) &&
    hasShape(edit)
  const draftEdge = shaping ? Infinity : Math.max(strip?.displayEdge?.current || edge,
    clearDraft ? 2048 : hardware ? (desktop?.compact ? 1024 : 1536) : 860)
  // Allocate a reduced input only while dragging and only if it saves
  // pixels. Reuse it across events and release it when the edit settles.
  const working = useMemo(() => {
    if (!draft || !original || !clean || Math.max(clean.width, clean.height) <= draftEdge) return clean
    return read(resize(clean === pixels ? original : pixelsCanvas(clean), draftEdge))
  }, [draft, draftEdge, original, clean, pixels])
  // A preset prepares the complete display frame before committing the recipe.
  // Keep just this one frame, and share the same input and network result with
  // the normal editor so the first render doesn't enqueue another AI pass.
  const [frame, setFrame] = useState<{
    edit: Edit
    clean: ImageData
    rendered: HTMLCanvasElement
  }>()
  useEffect(() => {
    if (frame && (edit !== frame.edit || clean !== frame.clean)) setFrame(undefined)
  }, [frame, edit, clean])
  async function prepareFrame(target: Edit, signal: AbortSignal, report: (label: string) => void) {
    const nextKey = prefix + (current?.raw ? decodeVariant(target.develop) : 0)
    signal.throwIfAborted()
    if (linear.active && current && !precisionFallbackReason({ ...current, edit: target })) {
      // The workspace renders the committed recipe from its resident proxy.
      // A preliminary RGBA8 render would waste time and change the colour.
      return () => {}
    }
    const canvas = original && nextKey === source?.key ? original : await previewSource(target)
    signal.throwIfAborted()
    const input = canvas === original && pixels ? pixels : read(canvas)
    const strength = target.develop?.neural ?? 0
    const model = target.develop?.model ?? 'denoise'
    const targetPass = previewPass(target, hardware)
    let output = input
    if (strength) {
      const cached = input === pixels && pass === targetPass ? denoised :
        models.state[model]?.state === 'ready' ? cache.denoised(nextKey, canvas, targetPass) : undefined
      if (cached) {
        output = cached
      } else {
        report('AI 降噪')
        output = await applyNetwork(
          input,
          strength,
          signal,
          undefined,
          (done, total) => {
            if (!signal.aborted && total) report(tr('AI 降噪') + ' · ' + Math.round((100 * done) / total) + '%')
          },
          hardware,
          model,
        )
      }
    }
    signal.throwIfAborted()
    report('合成画面')
    const data = await renderLook(output, target, signal)
    signal.throwIfAborted()
    const rendered = data === input ? canvas : pixelsCanvas(data)
    return () => {
      setSource({ c: canvas, key: nextKey, pixels: input })
      setNetwork(strength ? { pixels: input, pass: targetPass, output } : undefined)
      setFrame({ edit: target, clean: output, rendered })
    }
  }
  // Dropping an obsolete prepared frame after undo must not invalidate
  // the replacement we just rendered for the same edit and input.
  const readyFrame = !draft && !overlay && frame?.edit === edit && frame.clean === clean ? frame.rendered : undefined
  const draw = useCallback(() => {
    if (readyFrame) return readyFrame
    if (!working || !original) return null
    const data = renderPixels(working, edit, overlay)
    return data === pixels ? original : pixelsCanvas(data)
  }, [edit, clean, pixels, working, draft, original, hardware, overlay, readyFrame])
  // Large CPU drafts can exceed a refresh interval several times over.
  // A private worker coalesces edits without replacing the stable frame
  // or joining the export queue. Overlays and both halves of a comparison
  // must remain synchronous with one another.
  const offload = !!working && draft && visible && (shaping || (working.width * working.height >= 750_000 &&
    (!hardware || !pointwise({ edit }) || !gpuInfo().available)))
  const processed = useDraftRender(working, !overlay && !compare && !waiting && !linear.active ? clean : null,
    edit, hardware && gpuInfo().available, offload, draw)
  const comparisonSource = compare === 'baseline' ? noiseBase : compare === 'noise' ? original : null
  const comparisonInput = useMemo(() => {
    if (!comparisonSource) return working
    if (comparisonSource === original && clean === pixels) return working
    if (draft && Math.max(comparisonSource.width, comparisonSource.height) > draftEdge)
      return read(resize(comparisonSource, draftEdge))
    return comparisonSource === original ? pixels : read(comparisonSource)
  }, [comparisonSource, working, original, clean, pixels, draft, draftEdge])
  const alternative = useMemo(() => {
    if (!compare || !original || !comparisonInput) return
    if (compare === 'baseline') {
      if (!noiseBase || !pixels || waiting) return
      const d = edit.develop
      const beforeNoise = d && { ...d, luminance: 0, colorNoise: 0, neural: 0, fbdd: 0, blotches: 0 }
      const data = renderPixels(comparisonInput, { ...edit, develop: beforeNoise })
      return data === pixels ? noiseBase : pixelsCanvas(data)
    }
    const src = comparisonInput
    const alternate = { ...edit }
    if (compare === 'repair') alternate.repair = undefined
    if (compare === 'tone') Object.assign(alternate, classicToneEdit(edit, src.width / src.height))
    if (compare === 'guard') alternate.guard = undefined
    if (compare === 'light' && edit.lighting) alternate.lighting = { ...edit.lighting, useDepth: false }
    if (compare === 'noise' && edit.develop)
      alternate.develop = classicFor(original, edit.develop, current?.camera?.iso)
    const data = renderPixels(src, alternate)
    return data === pixels ? original : pixelsCanvas(data)
  }, [
    edit,
    pixels,
    comparisonInput,
    original,
    noiseBase,
    waiting,
    hardware,
    compare,
    current?.camera?.iso,
  ])
  if (linear.active && !error) {
    const frame = linear.frame
    return {
      original: frame?.original ?? null,
      before: linear.before ?? frame?.original ?? null,
      processed: frame?.processed ?? null,
      precisionStatus: linear.status, precisionWarning: linear.warning,
      precisionPending: linear.waiting,
      fitGpu: frame?.backend.kind === 'webgpu',
      fitColorReady: !draft && !linear.waiting && !linear.noiseFailure,
      onFit: !draft && !linear.waiting && !linear.noiseFailure ? linear.onFit : undefined,
      precisionFailed: false,
      prepareFrame,
      previewSource: (target: Edit) => frame && target.rotation === edit.rotation &&
        target.mirror === edit.mirror && decodeVariant(target.develop) === variant
        ? Promise.resolve(frame.original) : previewSource(target),
      // Brush hit testing uses an 8-bit proxy. Final healing is replayed on RGB16.
      healingInput: () => frame
        ? pixelsCanvas(renderPixels(read(frame.original), { ...edit, healing: undefined, finish: undefined }))
        : null,
      error: false,
      alternative: undefined,
      notice: linear.noiseFailure ?? (linear.restoring ? '' : linear.waiting && neural && !draft &&
        (!frame || frame.edit.develop?.neural !== neural || frame.edit.develop?.model !== edit.develop?.model)
        ? '正在本机降噪…' : frame ? '' : linear.reading ? '正在读取高精度原片…' : '正在生成预览'),
      retryNoise: linear.retryNoise,
    }
  }
  return {
    precisionStatus: linear.status, precisionWarning: linear.warning,
    precisionPending: false,
    fitColorReady: !!current && byteCandidate(current) && !draft && !overlay && !compare && !waiting && !notice && !!processed && edit === current.edit,
    precisionFailed: linear.failed,
    original,
    prepareFrame,
    previewSource,
    before,
    processed,
    // An appended spot is local when nothing follows it. Reuse the existing
    // prepared-frame slot, never mutating a source, history or comparison.
    prepareSpot: (point: Spot) => {
      if (!processed || !clean || draft || overlay || compare || current?.transparent ||
        edit !== current?.edit || edit.healing?.length || edit.finish) return
      let rendered: HTMLCanvasElement | undefined
      const spot = planSpot(processed, point, edit.spots, (patch, x, y) => {
        rendered = appendSpot(processed, patch, x, y)
      })
      const next = { ...edit, spots: [...edit.spots, spot] }
      if (rendered) setFrame({ edit: next, clean, rendered })
      return next
    },
    // Manual retouching works on the frame *before* the new strokes and
    // the independent finishing pass. Keep the existing neural noise result.
    healingInput: () =>
      clean ? pixelsCanvas(renderPixels(clean, { ...edit, healing: undefined, finish: undefined })) : null,
    error,
    alternative,
    notice,
    retryNoise:
      network?.error
        ? () => {
            setNetwork(undefined)
            retry((n) => n + 1)
          }
        : undefined,
  }
}
