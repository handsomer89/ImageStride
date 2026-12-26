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

export function useJob(warn: (s: string) => void) {
  const owner = useRef<string | undefined>(undefined)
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
      if (owner.current) void gen.cancel(owner.current).catch(() => {})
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
    local?: RegionSource,
  ) {
    if (owner.current) return
    warn('')
    const workflow = { ...w, seed: w.random ? newSeed() : w.seed }
    try {
      const { request, box } = prepareRequest(workflow, source, mask, ref, compact, local)
      owner.current = request.id
      tick(0)
      stop(false)
      set({ id: request.id, stage: 'checking' })
      const data = await desktop!.generation.run(request)
      if (owner.current !== request.id) return
      const { elapsed, device, peakMiB } = data
      const candidate: Candidate = {
        workflow,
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
      warn(messageOf(e))
    } finally {
      set(undefined)
      owner.current = undefined
    }
  }
  function cancel() {
    if (owner.current && !cancelled) {
      stop(true)
      void desktop!.generation.cancel(owner.current).catch((e) => warn(messageOf(e)))
    }
  }
  return { progress, cancelled, seconds, start, cancel }
}
