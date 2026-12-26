import { useEffect, useState, useMemo, useRef } from 'react'
import { applyNetwork } from '../engine/develop/neural'
import { useModels } from '../features/models/ModelCenter'
import { desktop } from '../platform/desktop'
import { sourceFor, renderPixels, read, resize, pixelsCanvas } from '../engine/render'
import type { Overlay } from '../engine/masks/semantic'
import type { Edit, Photo } from '../core/model'
import { classicToneEdit } from '../engine/portrait/toneMode'
import { classicNoise } from '../engine/develop/meter'
export type Comparison = 'repair' | 'tone' | 'noise' | 'baseline' | 'guard' | 'light' | null
export function usePhoto(
  current: Photo | undefined,
  edit: Edit,
  draft: boolean,
  hardware: boolean,
  overlay: Overlay,
  reload: number,
  compare: Comparison = null,
) {
  const id = current?.id
  const rotation = current?.edit.rotation,
    mirror = current?.edit.mirror
  const [source, setSource] = useState<{ key: string; c: HTMLCanvasElement } | null>(null)
  const [error, setError] = useState(false)
  // Retain unedited previews only. Re-apply parameters on every switch, so
  // undo, batch sync and derived copies never reuse a stale processed frame.
  const cache = useRef(new Map<string, HTMLCanvasElement>())
  const fbdd = current?.raw ? (edit.develop?.fbdd ?? 0) : 0
  const prefix = id + ':' + rotation + ':' + mirror + ':' + reload + ':'
  const key = prefix + fbdd
  const [base, setBase] = useState<{ prefix: string; c: HTMLCanvasElement }>()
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
  useEffect(() => {
    setError(false)
    let alive = true
    const previous = cache.current.get(key)
    if (previous) {
      cache.current.delete(key)
      cache.current.set(key, previous)
      setSource({ c: previous, key })
    } else if (current)
      sourceFor({ ...current, edit }, desktop ? (desktop.compact ? 2048 : 3072) : 2048)
        .then((c) => {
          if (!alive) return
          if (desktop) {
            cache.current.set(key, c)
            let bytes = 0,
              retained = 0
            for (const [name, item] of [...cache.current].reverse()) {
              bytes += item.width * item.height * 4
              if (bytes > (desktop.compact ? 48 : 112) * 1024 * 1024 || ++retained > 32)
                cache.current.delete(name)
            }
          }
          setSource({ c, key })
        })
        .catch(() => {
          if (alive) setError(true)
        })
    return () => {
      alive = false
    }
  }, [key])
  // Keep the same picture visible during a RAW development switch. Never
  // display the previous photo or orientation under another one's controls.
  const original = source?.key.startsWith(prefix) && !error ? source.c : null
  const waiting = source?.key !== key
  useEffect(() => {
    if (!current || !fbdd || !original || waiting) {
      setBase(undefined)
      return
    }
    let active = true
    const old = cache.current.get(prefix + '0')
    if (old) setBase({ prefix, c: old })
    else
      sourceFor({ ...current, edit: { ...edit, develop: undefined } }, desktop?.compact ? 2048 : 3072)
        .then((c) => {
          if (active) setBase({ prefix, c })
        })
        .catch(() => {})
    return () => {
      active = false
    }
  }, [prefix, !!fbdd, original, waiting])
  const before = fbdd && base?.prefix === prefix ? base.c : original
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
    if (compare === 'baseline' && before && pixels) {
      const d = edit.develop
      const beforeNoise = d && { ...d, luminance: 0, colorNoise: 0, neural: 0, fbdd: 0 }
      const size = hardware ? (desktop?.compact ? 1024 : 1536) : 860
      const raw = draft ? read(resize(before, size)) : original === before ? pixels : read(before)
      const data = renderPixels(raw, { ...edit, develop: beforeNoise })
      return data === pixels ? before : pixelsCanvas(data)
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
      alternate.develop = classicNoise(pixels, edit.develop, current?.camera?.iso)
    const data = renderPixels(src, alternate)
    return data === pixels ? original : pixelsCanvas(data)
  }, [edit, clean, pixels, fast, draft, original, before, hardware, compare, current?.camera?.iso])
  return {
    original,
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
