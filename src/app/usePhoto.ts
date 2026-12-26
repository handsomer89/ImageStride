import { useEffect, useState, useMemo, useRef } from 'react'
import { desktop } from '../platform/desktop'
import { sourceFor, renderPixels, read, resize, pixelsCanvas } from '../engine/render'
import type { Overlay } from '../engine/masks/semantic'
import type { Edit, Photo } from '../core/model'
export function usePhoto(
  current: Photo | undefined,
  edit: Edit,
  draft: boolean,
  hardware: boolean,
  overlay: Overlay,
  reload: number,
  compareClassic = false,
) {
  const id = current?.id
  const rotation = current?.edit.rotation,
    mirror = current?.edit.mirror
  const [source, setSource] = useState<{ key: string; c: HTMLCanvasElement } | null>(null)
  const [error, setError] = useState(false)
  // Retain unedited previews only. Re-apply parameters on every switch, so
  // undo, batch sync and derived copies never reuse a stale processed frame.
  const cache = useRef(new Map<string, HTMLCanvasElement>())
  const key = id + ':' + rotation + ':' + mirror + ':' + reload
  useEffect(() => {
    setError(false)
    let alive = true
    const previous = cache.current.get(key)
    if (previous) {
      cache.current.delete(key)
      cache.current.set(key, previous)
      setSource({ c: previous, key })
    } else if (current)
      sourceFor(current, desktop ? (desktop.compact ? 2048 : 3072) : 2048)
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
  const original = source?.key === key ? source.c : null
  const pixels = useMemo(() => (original ? read(original) : null), [original])
  const fast = useMemo(
    () => (original ? read(resize(original, hardware ? (desktop?.compact ? 1024 : 1536) : 860)) : null),
    [original, hardware],
  )
  const processed = useMemo(() => {
    const src = draft ? fast : pixels
    if (!src || !original) return null
    const data = renderPixels(src, edit, overlay)
    return data === pixels ? original : pixelsCanvas(data)
  }, [edit, pixels, fast, draft, original, hardware, overlay])
  const alternative = useMemo(() => {
    const src = draft ? fast : pixels
    if (!src || !original || !compareClassic || !edit.repair) return
    const data = renderPixels(src, { ...edit, repair: undefined })
    return data === pixels ? original : pixelsCanvas(data)
  }, [edit, pixels, fast, draft, original, hardware, compareClassic])
  return { original, processed, error, alternative }
}
