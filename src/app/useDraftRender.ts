import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Edit } from '../core/model'
import { sameEdit } from '../core/equality'
import { monitor } from './previewMonitor'
import { effectBudget } from '../engine/previewMemory'
import { hasShape, portraitBytes, warpBaseKey } from '../engine/portrait/warpBase'
import DraftWorker from '../engine/exportWorker?worker&inline'
import { rasters } from '../engine/rasterBudget'
import { manualLiquifyPreview } from '../engine/liquifyPreview'

type Frame = { key: object; canvas: HTMLCanvasElement | null }

// One running render and one replaceable edit. An input is cloned once,
// never transferred away from the editor or sent with subsequent edits.
export function draftSession(
  input: ImageData, hardware: boolean, publish: (canvas: HTMLCanvasElement | null) => void,
) {
  const worker = new DraftWorker()
  const release = rasters.retain(input.data.byteLength)
  let first = true, busy = false, closed = false
  let queued: Edit | undefined
  let base: ReturnType<typeof warpBaseKey> | undefined
  let timer: number, idle: number
  let budget = 0
  let cache: 'portrait' | 'liquify' | undefined
  let stop: (() => void) | undefined
  let unpin: (() => void) | undefined
  let serial = 0, pending = 0
  function dropBudget() {
    unpin?.()
    unpin = undefined
    pending = 0
  }
  function trim() {
    window.clearTimeout(idle)
    if (closed || !unpin || pending) return
    pending = ++serial
    worker.postMessage({ releasePlate: pending })
  }
  function close() {
    if (closed) return
    closed = true
    queued = undefined
    window.clearTimeout(timer)
    window.clearTimeout(idle)
    stop?.()
    worker.terminate()
    dropBudget()
    release()
  }
  function fail() {
    if (closed) return
    close()
    publish(null)
  }
  function render(edit: Edit) {
    if (closed) return
    if (busy) {
      queued = edit
      return
    }
    busy = true
    timer = window.setTimeout(fail, 5000)
    try {
      // The worker owns one slot. If upstream parameters change, restore
      // the input once and use normal rendering for the rest of the drag.
      window.clearTimeout(idle)
      if (first && hasShape(edit, true)) {
        base = warpBaseKey(edit)
        cache = hardware && edit.portrait && !edit.warps.length ? 'portrait' :
          edit.warps.length && manualLiquifyPreview(edit) ? 'liquify' : undefined
        if (cache) {
          const needed = cache === 'portrait' ? portraitBytes(input) : input.data.byteLength
          stop = monitor?.((memory, working, background) => {
            budget = effectBudget(memory, working, background).effects >= needed ? needed : 0
            if (!budget) trim()
          })
        }
      }
      const reset = !first && base && !sameEdit(base, warpBaseKey(edit))
      if (reset) {
        base = undefined
        stop?.()
        stop = undefined
        budget = 0
        trim()
      }
      // Do not make the first visible result (or a single click) wait
      // for a cold context, shader compilation and the texture upload.
      const portraitBudget = cache === 'portrait' && !first ? budget : 0
      const liquifyBudget = cache === 'liquify' ? budget : 0
      const cacheBudget = Math.max(portraitBudget, liquifyBudget)
      if (cacheBudget) {
        pending = 0
        unpin ??= rasters.retain(cacheBudget)
      }
      worker.postMessage({
        draft: true, hardware, input: first || reset ? input : undefined, shape: !!base, portraitBudget, liquifyBudget,
        edit: edit.layers?.length ? { ...edit, layers: undefined } : edit,
      })
      first = false
    } catch { fail() }
  }
  worker.onerror = event => { event.preventDefault(); fail() }
  worker.onmessageerror = fail
  worker.onmessage = ({ data }) => {
    if (data.released) {
      // An older trim may precede a fresh upload and a second trim.
      if (pending === data.released) dropBudget()
      return
    }
    const image: ImageBitmap | undefined = data.image
    try {
      if (closed) return
      if (!image || image.width !== input.width || image.height !== input.height) return fail()
      window.clearTimeout(timer)
      busy = false
      if (data.portrait === false || data.liquify === false) dropBudget()
      const canvas = document.createElement('canvas')
      canvas.width = input.width
      canvas.height = input.height
      // Transfer the worker bitmap into the draft canvas without drawing a
      // full extra copy before the viewer paints its crop and layers.
      const target = base && canvas.getContext('bitmaprenderer')
      if (target?.transferFromImageBitmap) target.transferFromImageBitmap(image)
      else canvas.getContext('2d')!.drawImage(image, 0, 0)
      // Show progress during a sustained drag even if input is faster than
      // rendering. Replies are serial and can only advance this gesture.
      publish(canvas)
      const next = queued
      queued = undefined
      if (next) render(next)
      else if (unpin && !pending) idle = window.setTimeout(trim, 2000)
    } catch { fail() }
    finally { image?.close() }
  }
  return { render, close }
}

export function useDraftRender(
  working: ImageData | null, clean: ImageData | null, edit: Edit, hardware: boolean,
  enabled: boolean, draw: () => HTMLCanvasElement | null,
): HTMLCanvasElement | null {
  const source = useMemo(() => ({}), [clean, edit.rotation, edit.mirror, hardware])
  const token = useMemo(() => ({}), [source, working, enabled])
  const [frame, setFrame] = useState<Frame>()
  const stable = useRef<Frame | undefined>(undefined)
  const session = useRef<ReturnType<typeof draftSession> | undefined>(undefined)
  const failed = frame?.key === token && !frame.canvas
  // Keep the viewer mounted on the first edit after a comparison, rotation
  // or source switch. Seed synchronously only when no matching frame exists.
  const seed = stable.current?.key === source ? stable.current.canvas : undefined
  const active = enabled && !!working && !!clean && !!seed && !failed &&
    typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined'
  const exact = useMemo(() => active ? null : draw(), [active, draw])

  useLayoutEffect(() => {
    if (!active) stable.current = clean && exact ? { key: source, canvas: exact } : undefined
    else if (stable.current?.key !== source) stable.current = undefined
  }, [active, clean, exact, source])
  useEffect(() => {
    if (!active || !working) {
      if (!failed) setFrame(undefined)
      return
    }
    try {
      session.current = draftSession(working, hardware, canvas => setFrame({ key: token, canvas }))
    } catch {
      setFrame({ key: token, canvas: null })
    }
    return () => {
      session.current?.close()
      session.current = undefined
    }
  }, [active, failed, working, hardware, token])
  useEffect(() => { session.current?.render(edit) }, [edit, token, active])

  if (!active) return exact
  return frame?.key === token && frame.canvas ? frame.canvas : seed ?? exact
}
