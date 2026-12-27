import { useEffect, useState } from 'react'
import type { Edit, Photo } from '../../core/model'
import { read, sourceFor, cropCanvas, pixelsCanvas, renderPixels } from '../../engine/render'
import { prepareNetwork } from '../../engine/develop/neural'
import { faceArea } from '../../engine/matching/alignment'
import { meter, type Meter } from '../../engine/harmonize/meter'
import { frameQueue, type Reading } from '../../engine/harmonize/batch'

type Frame = { raw: ImageData; before: ImageData; meter: Meter }
type PhotoResult = { frame: Frame } | { error: string }

export function renderPreview(raw: ImageData, edit: Edit) {
  const data = renderPixels(raw, edit)
  return edit.crop ? read(cropCanvas(pixelsCanvas(data), edit)) : data
}

function areas(edit: Edit, source: ImageData) {
  const existing = edit.portrait?.landmarks.faces ?? []
  const crop = edit.crop ?? { x: 0, y: 0, w: 1, h: 1 }
  return existing.flatMap((points) => {
    const area = faceArea(points, source.width / source.height)
    if (!area) return []
    return [{ x: (area.x - crop.x) / crop.w, y: (area.y - crop.y) / crop.h, size: area.size / crop.w }]
  })
}

// Use the saved grade, crop, repair, lighting and local masks. Watermarks
// and captions are overlays for delivery and never enter the colour meter.
async function sample(photo: Photo, signal: AbortSignal): Promise<PhotoResult> {
  const { edit } = photo
  let error = '原片离线或无法解码'
  try {
    const image = await sourceFor(photo, 640)
    signal.throwIfAborted()
    if (edit.develop?.neural) {
      error = '无法应用已保存的 AI 降噪，请检查该照片所需模型'
      await prepareNetwork(image, edit.develop.neural, { signal }, edit.develop.model)
    }
    signal.throwIfAborted()
    error = '无法生成照片预览'
    const raw = read(image)
    const before = renderPreview(raw, edit)
    error = '明暗层次不足，请换一张照片'
    return { frame: { raw, before, meter: meter(before, areas(edit, raw)) } }
  } catch {
    signal.throwIfAborted()
    return { error }
  }
}

function open(setReadings: (rows: Map<string, Reading>) => void) {
  const rows = new Map<string, Reading>()
  let timer = 0
  const cache = frameQueue<PhotoResult>(async (photo, signal) => {
    const result = await sample(photo, signal)
    signal.throwIfAborted()
    rows.set(photo.id, 'frame' in result ? { meter: result.frame.meter } : result)
    if (!timer)
      timer = window.setTimeout(() => {
        timer = 0
        setReadings(new Map(rows))
      }, 60)
    return result
  })
  return {
    ...cache,
    rows,
    close() {
      window.clearTimeout(timer)
      cache.close()
    },
  }
}

type Session = ReturnType<typeof open>
function useImage(session: Session | undefined, photo: Photo | undefined) {
  const [snapshot, show] = useState<{ id: string; result: PhotoResult; session: Session }>()
  useEffect(() => {
    if (!photo || !session) return
    let live = true
    const timer = window.setTimeout(() => {
      void session
        .get(photo)
        .then((result) => {
          if (live) show({ id: photo.id, result, session })
        })
        .catch(() => {})
    }, 50)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [session, photo])
  const result =
    snapshot && snapshot.session === session && snapshot.id === photo?.id ? snapshot.result : undefined
  return result && 'frame' in result ? result.frame : undefined
}

export function useFrames(
  photos: Photo[],
  source: Photo,
  target: Photo | undefined,
  scan: boolean,
  excluded: ReadonlySet<string>,
) {
  const [session, replace] = useState<Session>()
  const [pass, reset] = useState(0)
  const [readings, record] = useState(new Map<string, Reading>())
  useEffect(() => {
    const next = open(record)
    replace(next)
    record(new Map())
    return () => next.close()
  }, [pass])
  const ref = useImage(session, source)
  const active = useImage(session, target)
  // Prioritise the two visible pictures. Do not scan a project with a
  // missing reference until a readable photo has been explicitly chosen.
  useEffect(() => {
    if (!scan || !ref || !session) return
    let live = true
    async function scanRows(run: Session) {
      for (const photo of photos) {
        if (!live) return
        if (excluded.has(photo.id) || run.rows.has(photo.id)) continue
        await run.get(photo)
        await new Promise((done) => window.setTimeout(done, 8))
      }
    }
    void scanRows(session).catch(() => {})
    return () => {
      live = false
    }
  }, [session, photos, scan, ref, excluded])
  return { ref, active, readings, retry: () => reset((n) => n + 1) }
}

export function useResult(frame: Frame | undefined, edit?: Edit) {
  const [result, show] = useState<{ frame: Frame; edit: Edit; image?: ImageData; error?: string }>()
  useEffect(() => {
    if (!frame || !edit) return
    const timer = window.setTimeout(() => {
      try {
        show({ frame, edit, image: renderPreview(frame.raw, edit) })
      } catch {
        show({ frame, edit, error: '无法预览本次调整' })
      }
    }, 74)
    return () => window.clearTimeout(timer)
  }, [frame, edit])
  // Keep the previous render of this photo while the slider is in motion.
  // Switching targets must never show the last photo under a new label.
  return result && result.frame === frame && edit ? { ...result, pending: result.edit !== edit } : undefined
}
