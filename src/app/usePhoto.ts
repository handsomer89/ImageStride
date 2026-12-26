import { useEffect, useState, useMemo, useRef, useCallback } from 'react'
import { PhotoSources } from './photoSources'
import { previewEdge } from '../engine/analysisSize'
import { applyNetwork } from '../engine/develop/neural'
import { useModels } from '../features/models/ModelCenter'
import { desktop } from '../platform/desktop'
import { sourceFor, renderPixels, read, resize, pixelsCanvas } from '../engine/render'
import type { Overlay } from '../engine/masks/semantic'
import type { Edit, Photo } from '../core/model'
import { classicToneEdit } from '../engine/portrait/toneMode'
import { classicFor } from '../engine/develop/reference'
import { decodeVariant, type CameraInfo } from '../engine/develop/settings'
import { needsCamera } from './rawMetadata'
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
) {
  const id = current?.id
  const rotation = current?.edit.rotation,
    mirror = current?.edit.mirror
  const [source, setSource] = useState<{ key: string; c: HTMLCanvasElement } | null>(null)
  const [error, setError] = useState(false)
  // Retain unedited previews only. Re-apply parameters on every switch, so
  // undo, batch sync and derived copies never reuse a stale processed frame.
  const [cache] = useState(
    () => new PhotoSources<HTMLCanvasElement>(desktop ? (desktop.compact ? 48 : 112) * 1024 * 1024 : 0),
  )
  const variant = current?.raw ? decodeVariant(edit.develop) : 0
  const prefix = id + ':' + rotation + ':' + mirror + ':' + reload + ':'
  const key = prefix + variant
  const [base, setBase] = useState<{ prefix: string; c?: HTMLCanvasElement }>()
  const [recovered, setRecovered] = useState<{ prefix: string; c?: HTMLCanvasElement }>()
  const models = useModels()
  const neural = edit.develop?.neural ?? 0
  const algorithm = edit.develop?.model ?? 'denoise'
  const prepared = models.state[algorithm]?.state === 'ready'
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
  const previewSource = useCallback(
    (target: Edit) => {
      if (!current) return Promise.reject(Error('请选择照片'))
      const id = prefix + (current.raw ? decodeVariant(target.develop) : 0)
      return cache.get(id, () => sourceFor({ ...current, edit: target }, previewEdge(desktop?.compact)))
    },
    [prefix, current],
  )
  useEffect(() => {
    setError(false)
    let live = true
    if (current)
      previewSource(edit).then(
        (c) => {
          if (live) setSource({ c, key })
        },
        () => {
          if (live) setError(true)
        },
      )
    return () => {
      live = false
    }
  }, [key])
  // Keep the same picture visible during a RAW development switch. Never
  // display the previous photo or orientation under another one's controls.
  const original = source?.key.startsWith(prefix) && !error ? source.c : null
  const waiting = source?.key !== key
  // The main process fills its metadata cache during RAW decoding. Query it
  // only once the correct preview is ready, without a second file read.
  const missingCamera = needsCamera(current)
  useEffect(() => {
    if (!desktop || !current || !missingCamera || !original || waiting || !onCameraReady) return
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
  }, [id, missingCamera, original, waiting, onCameraReady])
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
  const pixels = useMemo(() => (original ? read(original) : null), [original])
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
      ? '正在重新解码 RAW…'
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
  const processed = useMemo(() => {
    const src = draft ? fast : clean
    if (!src || !original) return null
    const data = renderPixels(src, edit, overlay)
    return data === pixels ? original : pixelsCanvas(data)
  }, [edit, clean, pixels, fast, draft, original, hardware, overlay])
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
  return {
    original,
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
