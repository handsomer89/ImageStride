import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Photo } from '../../core/model'
import { outputFor, sourceFor } from '../../engine/render'
import { loadFile } from '../../platform/storage'
import { clearFrame, InspectionQueue } from './inspectionQueue'
import { covers, patchFor, type OriginalWindow } from './pixelWindow'

const jobs = new InspectionQueue()
type Request = { photo: Photo }
type Check = { request: Request; message: string; frame?: HTMLCanvasElement; failed?: boolean }
const failure = (reason: unknown) =>
  reason instanceof Error && reason.message ? reason.message : '检查原片位置和可用内存后重试'

export function usePixelInspection(photo?: Photo) {
  const [request, setRequest] = useState<Request>()
  const [check, setCheck] = useState<Check>()
  // Marking or rating a photo need not invalidate its pixels. A new edit,
  // draft, source, tool or overlay must never briefly display a stale proof.
  const active =
    request && photo?.id === request.photo.id && photo.edit === request.photo.edit ? request : undefined
  const current = check?.request === active ? check : undefined
  const start = () => {
    if (photo) setRequest({ photo })
  }
  const close = () => setRequest(undefined)

  useLayoutEffect(() => {
    if (!active) {
      setRequest(undefined)
      setCheck(undefined)
      return
    }
    const { photo } = active
    const controller = new AbortController()
    const { signal } = controller
    let owned: HTMLCanvasElement | undefined
    const report = (message: string) => {
      if (!signal.aborted) setCheck({ request: active, message })
    }
    report('正在读取原片')
    const prepare = async () => {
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
    jobs.run(signal, prepare, clearFrame).then(
      (frame) => {
        if (signal.aborted) return clearFrame(frame)
        owned = frame
        setCheck({ request: active, frame, message: '原片检查' })
      },
      (error) => {
        if (!signal.aborted)
          setCheck({ request: active, message: '原片检查失败 · ' + failure(error), failed: true })
      },
    )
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
    return () => {
      window.removeEventListener('keydown', escape, true)
      controller.abort()
      if (owned) clearFrame(owned)
    }
  }, [active])
  return {
    start,
    close,
    active: !!active,
    frame: current?.frame,
    failed: current?.failed,
    message: current?.message,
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
  const blob = useRef<{ controller: AbortController; file: Promise<Blob> }>(undefined)
  const [attempt, setAttempt] = useState(0)
  const { region, sample } = target ?? {}
  const hit = target && state.patch && covers(state.patch, target) ? state.patch : undefined

  useLayoutEffect(() => {
    setState({})
    return () => {
      blob.current?.controller.abort()
      blob.current = undefined
      owned.current?.bitmap.close()
      owned.current = undefined
    }
  }, [photo?.id, photo?.edit])
  useEffect(() => {
    if (!photo || !target) {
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
