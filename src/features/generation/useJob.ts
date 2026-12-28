import { tr } from '../../i18n/index'
import { useEffect, useRef, useState } from 'react'
import { desktop } from '../../platform/desktop'
import type { RunEvent } from '../../platform/generation'
import type { Mask } from '../../engine/generation/selection'
import {
  prepareRequest,
  resultImage,
  type Candidate,
  type RegionSource,
} from '../../engine/generation/compose'
import { newSeed, type Workflow } from '../../engine/generation/workflow'
import { messageOf } from './GenerationModels'
import { enhance } from '../../engine/generation/enhance'
import {
  createSampleCache,
  generatedTarget,
  type SourcePlan,
  type SuperModel,
  type UpscalePlan,
} from '../../engine/generation/quality'
import { layout, type Box } from '../../engine/generation/geometry'
import { sizeOf, type Photo } from '../../core/model'
import { scenePhoto } from '../../engine/generation/photoLayers'
import { outputFor } from '../../engine/render'

export type InputRegion = { local: RegionSource; box: Box; sampled: SourcePlan; photo: Photo }

export function useJob(warn: (s: string) => void) {
  const owner = useRef<string | undefined>(undefined)
  const controller = useRef<AbortController | undefined>(undefined)
  const sampling = useRef(false)
  const [cache] = useState(createSampleCache)
  const [progress, set] = useState<RunEvent>()
  const [cancelled, stop] = useState(false)
  const [seconds, tick] = useState(0)
  useEffect(() => {
    const gen = desktop!.generation
    const off = gen.onProgress((msg) => {
      if (owner.current === msg.id) set(msg)
    })
    return () => {
      off()
      cache.clear()
      controller.current?.abort()
      if (owner.current && sampling.current) void gen.cancel(owner.current).catch(() => {})
      owner.current = undefined
    }
  }, [])
  useEffect(() => {
    if (!progress?.id) return
    const start = Date.now()
    const timer = window.setInterval(() => tick(Math.round((Date.now() - start) / 1000)), 500)
    return () => window.clearInterval(timer)
  }, [progress?.id])
  async function start(
    w: Workflow,
    source: HTMLCanvasElement | undefined,
    mask: Mask | undefined,
    ref: HTMLCanvasElement | undefined,
    compact: boolean,
    region?: InputRegion,
  ) {
    if (owner.current) return
    warn('')
    const id = crypto.randomUUID()
    const control = new AbortController()
    controller.current = control
    owner.current = id
    stop(false)
    tick(0)
    const workflow = { ...w, seed: w.random ? newSeed() : w.seed }
    try {
      let original: HTMLCanvasElement | undefined
      let prepared: ReturnType<typeof prepareRequest>
      const key =
        region && source && !compact
          ? { source, photo: region.photo.id, edit: region.photo.edit, box: region.box }
          : undefined
      const prior = key && cache.get(key, layout(key.source, workflow, key.box).inference)
      if (!prior) cache.clear()
      try {
        if (region?.sampled.original && !prior) {
          set({ id, stage: 'source' })
          original = await outputFor(scenePhoto(region.photo), 0, false, undefined, {
            signal: control.signal,
            progress: (step, steps) => {
              if (owner.current === id) set({ id, stage: 'source', step, steps, device: '原尺寸降噪' })
            },
          })
        }
        control.signal.throwIfAborted()
        prepared = prepareRequest(
          workflow,
          source,
          mask,
          ref,
          compact,
          original ? { image: original, crop: null } : region?.local,
          region?.box,
          prior,
        )
        if (key && original) cache.put(key, prepared.request.frames[0])
      } finally {
        // Release the full-size raster before bringing Qwen into memory.
        if (original) original.width = original.height = 1
      }
      const { request, box } = prepared
      owner.current = request.id
      sampling.current = true
      set({ id: request.id, stage: 'checking' })
      const data = await desktop!.generation.run(request)
      control.signal.throwIfAborted()
      if (owner.current !== request.id) return
      const { elapsed, device, peakMiB } = data
      const candidate: Candidate = {
        workflow,
        native: { width: data.width, height: data.height },
        sampled:
          prior && region
            ? {
                ...generatedTarget(sizeOf(region.photo), region.box)!,
                reused: true,
                original: true,
                constrained: false,
              }
            : region?.sampled,
        ...resultImage(data, workflow, request.frames),
        mask,
        box,
        seconds: Math.round(elapsed / 100) / 10,
        device,
        peakMiB,
        reused: data.reused,
      }
      return candidate
    } catch (e) {
      if (owner.current) warn(control.signal.aborted ? '已取消本次生成' : messageOf(e))
    } finally {
      set(undefined)
      sampling.current = false
      controller.current = undefined
      owner.current = undefined
    }
  }
  async function detail(
    source: HTMLCanvasElement,
    plan: UpscalePlan,
    model: SuperModel,
    preserve: boolean,
    gpu: boolean,
  ) {
    if (owner.current) return
    const id = crypto.randomUUID()
    const control = new AbortController()
    controller.current = control
    owner.current = id
    warn('')
    stop(false)
    tick(0)
    set({ id, stage: 'detail' })
    try {
      return await enhance(source, plan, model, preserve, gpu, control.signal, (info) => {
        if (owner.current === id) set({ id, stage: 'detail', ...info })
      })
    } catch (e) {
      if (owner.current)
        warn(control.signal.aborted ? '已取消超分，保留原生成结果。' : tr(messageOf(e)) + tr('。原生成结果已保留。'))
    } finally {
      owner.current = undefined
      controller.current = undefined
      set(undefined)
    }
  }
  function cancel() {
    if (owner.current && !cancelled) {
      stop(true)
      controller.current?.abort()
      if (sampling.current) void desktop!.generation.cancel(owner.current).catch((e) => warn(messageOf(e)))
    }
  }
  return { progress, cancelled, seconds, start, detail, cancel }
}
