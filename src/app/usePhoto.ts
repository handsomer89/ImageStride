import { tr } from '../i18n/index.ts'
import { useEffect, useLayoutEffect, useState, useMemo, useRef, useCallback } from 'react'
import { PhotoSources, sourceBytes } from './photoSources'
import { canPreload, preloadNeighbors, previewNeighbors, previewPrefix } from './previewNeighbors'
import { fullSize } from '../engine/fullSize'
import { previewEdge } from '../engine/analysisSize'
import { applyNetwork } from '../engine/develop/neural'
import { useModels } from '../features/models/ModelCenter'
import { desktop } from '../platform/desktop'
import { sourceFor, renderPixels, read, resize, pixelsCanvas } from '../engine/render'
import { renderLook } from '../engine/workerClient'
import type { Overlay } from '../engine/masks/semantic'
import type { Edit, Photo } from '../core/model'
import { classicToneEdit } from '../engine/portrait/toneMode'
import { classicFor } from '../engine/develop/reference'
import { decodeVariant, type CameraInfo } from '../engine/develop/settings'
import { needsCamera } from './rawMetadata'
import { usePrecisionPhoto } from './usePrecisionPhoto'
import { precisionFallbackReason } from '../engine/precision/policy'
export type Comparison = 'repair' | 'tone' | 'noise' | 'baseline' | 'guard' | 'light' | null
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
  strip?: { photos: Photo[]; visibleIds: { current: string[] }; project: string; idle: boolean },
) {
  const id = current?.id
  const compact = desktop?.compact ?? true
  const [source, setSource] = useState<{ key: string; c: HTMLCanvasElement; pixels?: ImageData } | null>(null)
  const [error, setError] = useState(false)
  // Retain unedited previews only. Re-apply parameters on every switch, so
  // undo, batch sync and derived copies never reuse a stale processed frame.
  const [cache] = useState(
    () => new PhotoSources<HTMLCanvasElement>(desktop ? (compact ? 48 : 112) * 1024 * 1024 : 0, compact ? 3 : 4),
  )
  const variant = current?.raw ? decodeVariant(edit.develop) : 0
  const prefix = previewPrefix(current, reload, compact)
  const key = prefix + variant
  const [base, setBase] = useState<{ prefix: string; c?: HTMLCanvasElement }>()
  const [recovered, setRecovered] = useState<{ prefix: string; c?: HTMLCanvasElement }>()
  const models = useModels()
  const neural = edit.develop?.neural ?? 0
  const algorithm = edit.develop?.model ?? 'denoise'
  const prepared = models.state[algorithm]?.state === 'ready'
  const linear = usePrecisionPhoto(current, edit, draft, hardware, reload, visible, !!overlay || !!compare,
    !!neural && !prepared)
  const [network, setNetwork] = useState<{
    pixels: ImageData
    strength: number
    algorithm: string
    gpu: boolean
    output?: ImageData
    error?: string
  }>()
  const [retryCount, retry] = useState(0)
  const previewJob = useRef<{ active: boolean; next?: () => Promise<void> }>({ active: false })
  const loadPreview = (photo: Photo, target: Edit, signal?: AbortSignal) =>
    sourceFor({ ...photo, edit: target }, previewEdge(compact), signal)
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
  useEffect(() => {
    setError(false)
    if (!current || !visible || linear.active) {
      cache.cancelFocus()
      if (source?.key !== key) setSource(null)
      cache.trim()
      return
    }
    if (source?.key === key) return
    let live = true
    cache.focus(key, signal => loadPreview(current, edit, signal), () => live, !!current.raw).then(
      (c) => {
        if (live && c) setSource({ c, key })
      },
      () => {
        if (live) setError(true)
      },
    )
    return () => {
      live = false
    }
  }, [key, visible, linear.active])
  // Keep the same picture visible during a RAW development switch. Never
  // display the previous photo or orientation under another one's controls.
  const original = !linear.active && source?.key.startsWith(prefix) && !error ? source.c : null
  const waiting = source?.key !== key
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
  const inSync =
    !!network &&
    network.pixels === pixels &&
    network.strength === neural &&
    network.gpu === hardware &&
    network.algorithm === algorithm
  useEffect(() => {
    if (!neural || !pixels || !prepared || waiting) {
      setNetwork(undefined)
      return
    }
    if (inSync && !network.error) return
    let live = true
    // Keep the loaded network warm. Rapid changes replace the one waiting
    // preview without cloning several full frames into the worker queue.
    const job = previewJob.current
    const render = async () => {
      const key = { pixels, strength: neural, algorithm, gpu: hardware }
      try {
        const output = await applyNetwork(
          pixels,
          neural,
          undefined,
          undefined,
          undefined,
          hardware,
          algorithm,
        )
        if (live) setNetwork({ ...key, output })
      } catch (error) {
        if (live) setNetwork({ ...key, error: error instanceof Error ? error.message : 'AI 降噪失败' })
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
      live = false
      window.clearTimeout(timer)
      if (job.next === render) job.next = undefined
    }
  }, [pixels, neural, prepared, hardware, waiting, algorithm, retryCount])
  const clean =
    prepared &&
    neural &&
    network?.pixels === pixels &&
    network?.output &&
    network.algorithm === algorithm &&
    network.gpu === hardware
      ? network.output
      : pixels
  const notice =
    waiting && current?.raw
      ? original || !current.thumb
        ? '正在重新解码 RAW…'
        : '正在解码 RAW · 当前显示原片缩略图'
      : referenceNeeded && !noiseBase
        ? reference
          ? '无法读取降噪前的 RAW，请关闭对比后重试'
          : '正在读取降噪前的 RAW…'
        : !neural
          ? ''
          : !prepared
            ? 'AI 降噪不可用，请安装模型'
            : !inSync
              ? '正在本机降噪…'
              : (network.error ?? '')
  // Pressure can arrive long after an idle batch, even while another app
  // has focus. No IPC when only the selected preview is resident.
  useEffect(() => {
    const device = desktop
    if (!device?.previewMemory) return
    const selectedBytes = original ? sourceBytes(original) : 0
    let live = true
    const timer = window.setInterval(() => {
      if (cache.bytes <= selectedBytes) return
      void device.previewMemory().then((memory) => {
        if (live && !canPreload(memory)) cache.trim()
      }).catch(() => {})
    }, 10_000)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [cache, original])
  const idle = strip?.idle && visible && !draft && !overlay && !compare && !notice && !!original && !waiting
  useEffect(() => {
    const device = desktop
    if (!device || !idle || !strip || !id || !original) return
    if (strip.photos.length < 2) return cache.trim()
    let generation = 0, timer = 0, idleRequest = 0, held = false
    const tried = new Set<string>()
    const start = async (token: number) => {
      const active = () => token === generation && !document.hidden && document.hasFocus() &&
        !fullSize.busy() && !document.querySelector('dialog[open]')
      const neighbors = previewNeighbors(strip.photos, strip.visibleIds.current, id, reload, compact)
        .filter((entry) => !tried.has(entry.key))
      if (!neighbors.length && cache.bytes <= sourceBytes(original)) return
      await preloadNeighbors(
        neighbors,
        active,
        async () => {
          // Yield before each memory check, then sample immediately before
          // the read. A wheel or a selection can interrupt either wait.
          await new Promise<void>((resolve) => {
            idleRequest = window.requestIdleCallback(() => resolve())
          })
          return active() ? device.previewMemory() : undefined
        },
        async (entry) => {
          const proceed = await cache.preload(entry.key, entry.bytes, async (controller) => {
            // A RAW neighbour may borrow an existing in-memory decode only.
            if (!fullSize.prefetch(controller)) {
              controller.abort()
              return
            }
            return loadPreview(entry.photo, entry.photo.edit, controller.signal)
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
      if (event?.type === 'focus' || document.hidden) held = false
      stop()
      if (held || document.hidden || !document.hasFocus()) return
      const token = generation
      timer = window.setTimeout(() => void start(token).catch(() => {}), 850)
    }
    const events = ['pointerdown', 'pointerup', 'pointercancel', 'wheel', 'keydown', 'visibilitychange']
    for (const event of events) document.addEventListener(event, schedule, { capture: true, passive: true })
    window.addEventListener('focus', schedule)
    window.addEventListener('blur', stop)
    schedule()
    return () => {
      stop()
      for (const event of events) document.removeEventListener(event, schedule, true)
      window.removeEventListener('focus', schedule)
      window.removeEventListener('blur', stop)
    }
  }, [cache, idle, id, strip?.photos, strip?.visibleIds, reload, compact, key, original])
  const fast = useMemo(
    () =>
      original && clean
        ? read(
            resize(
              clean === pixels ? original : pixelsCanvas(clean),
              hardware ? (desktop?.compact ? 1024 : 1536) : 860,
            ),
          )
        : null,
    [original, hardware, clean, pixels],
  )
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
    let output = input
    if (strength) {
      if (
        network?.output &&
        network.pixels === input &&
        network.strength === strength &&
        network.gpu === hardware &&
        network.algorithm === model
      ) {
        output = network.output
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
      setNetwork(strength ? { pixels: input, algorithm: model, strength, gpu: hardware, output } : undefined)
      setFrame({ edit: target, clean: output, rendered })
    }
  }
  const processed = useMemo(() => {
    if (!draft && !overlay && frame?.edit === edit && frame.clean === clean) return frame.rendered
    const src = draft ? fast : clean
    if (!src || !original) return null
    const data = renderPixels(src, edit, overlay)
    return data === pixels ? original : pixelsCanvas(data)
  }, [edit, clean, pixels, fast, draft, original, hardware, overlay, frame])
  const alternative = useMemo(() => {
    if (compare === 'baseline') {
      if (!noiseBase || !pixels || waiting) return
      const d = edit.develop
      const beforeNoise = d && { ...d, luminance: 0, colorNoise: 0, neural: 0, fbdd: 0, blotches: 0 }
      const size = hardware ? (desktop?.compact ? 1024 : 1536) : 860
      const raw = draft ? read(resize(noiseBase, size)) : original === noiseBase ? pixels : read(noiseBase)
      const data = renderPixels(raw, { ...edit, develop: beforeNoise })
      return data === pixels ? noiseBase : pixelsCanvas(data)
    }
    if (!compare || !original || !pixels) return
    const src =
      compare === 'noise'
        ? draft
          ? read(resize(original, hardware ? (desktop?.compact ? 1024 : 1536) : 860))
          : pixels
        : draft
          ? fast
          : clean
    if (!src) return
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
    clean,
    pixels,
    fast,
    draft,
    original,
    noiseBase,
    waiting,
    hardware,
    compare,
    current?.camera?.iso,
  ])
  if (linear.active) {
    const frame = linear.frame
    return {
      original: frame?.original ?? null,
      before: linear.before ?? frame?.original ?? null,
      processed: frame?.processed ?? null,
      precisionStatus: linear.status, precisionWarning: linear.warning,
      precisionPending: linear.waiting,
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
      notice: frame ? '' : '正在读取高精度原片…',
      retryNoise: undefined,
    }
  }
  return {
    precisionStatus: linear.status, precisionWarning: linear.warning,
    precisionPending: false,
    precisionFailed: linear.failed,
    original,
    prepareFrame,
    previewSource,
    before,
    processed,
    // Manual retouching works on the frame *before* the new strokes and
    // the independent finishing pass. Keep the existing neural noise result.
    healingInput: () =>
      clean ? pixelsCanvas(renderPixels(clean, { ...edit, healing: undefined, finish: undefined })) : null,
    error,
    alternative,
    notice,
    retryNoise:
      inSync && network.error
        ? () => {
            setNetwork(undefined)
            retry((n) => n + 1)
          }
        : undefined,
  }
}
