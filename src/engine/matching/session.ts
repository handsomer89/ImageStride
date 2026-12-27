import type { Photo } from '../../core/model'
import { sizeOf } from '../../core/model'
import { infer, installed } from '../../platform/models'
import { canvas, sourceFor, read } from '../render'
import { landmarksFor, prepareComplexion, prepareRepair } from '../portrait/learned'
import { alignment, caution, edge, faceArea } from './alignment'
import { assess, type Candidate, type MatchRow } from './rank'
import { compareFace, descriptor } from './descriptor'
import { transfer, type Transfer } from './apply'
import type { Field, Style } from './style'
import type { Face } from '../faces'
import type { Landmarks } from '../portrait/types'

export type Source = { candidates: Candidate[]; points: Landmarks }

function avatar(image: HTMLCanvasElement, area: Face) {
  const surface = canvas(96, 96)
  const ctx = surface.getContext('2d')!
  const half = Math.max(8, area.size * image.width * 0.67)
  ctx.fillStyle = '#17181b'
  ctx.fillRect(0, 0, 96, 96)
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(
    image,
    area.x * image.width - half,
    area.y * image.height - half,
    half * 2,
    half * 2,
    0,
    0,
    96,
    96,
  )
  return surface.toDataURL('image/jpeg', 0.88)
}

function candidate(
  image: HTMLCanvasElement,
  points: Landmarks,
  index: number,
  photo: Photo,
): Candidate | undefined {
  const { width, height } = image
  const face = points.faces[index]
  const area = faceArea(face, width / height)
  if (!area) return
  const warning = caution(alignment(face, width, height), area, width / height, photo.edit.crop)
  return { index, area, avatar: avatar(image, area), warning }
}

// All scans and the final commit use the same oriented, uncropped, unretouched
// original. No canvas, mesh or vector per target is retained by the review UI.
async function withFrame<T>(
  photo: Photo,
  gpu: boolean,
  signal: AbortSignal,
  run: (image: HTMLCanvasElement, points: Landmarks) => Promise<T>,
) {
  signal.throwIfAborted()
  const image = await sourceFor(photo, 2048)
  try {
    signal.throwIfAborted()
    const pose = installed('pose-lite') || installed('pose-heavy')
    const points = await landmarksFor(image, photo.edit, gpu, true, pose)
    signal.throwIfAborted()
    return await run(image, points)
  } finally {
    image.width = image.height = 1
  }
}

function extractFor(gpu: boolean) {
  return async (crop: Uint8ClampedArray) => {
    const frame = new ImageData(edge, edge)
    frame.data.set(crop)
    try {
      return (await infer('identity', frame, gpu)).embedding
    } finally {
      frame.data.fill(0)
    }
  }
}

export function sourceFaces(photo: Photo, gpu: boolean, signal: AbortSignal): Promise<Source> {
  return withFrame(photo, gpu, signal, async (image, points) => ({
    points,
    candidates: points.faces.flatMap((_, i) => candidate(image, points, i, photo) ?? []),
  }))
}

export async function referenceFor(
  photo: Photo,
  source: Source,
  selected: Candidate,
  gpu: boolean,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  const image = await sourceFor(photo, 2048)
  try {
    signal.throwIfAborted()
    if (avatar(image, selected.area) !== selected.avatar) throw Error('样片已变化，请重新打开人物匹配')
    const fit = alignment(source.points.faces[selected.index], image.width, image.height)
    if (!fit) throw Error('样片的人脸定位不足，请更换人物或改用手选')
    return await descriptor(read(image), fit, extractFor(gpu), signal)
  } finally {
    image.width = image.height = 1
  }
}

export async function scan(
  photo: Photo,
  reference: Float32Array | undefined,
  source: Candidate,
  gpu: boolean,
  signal: AbortSignal,
): Promise<MatchRow> {
  return withFrame(photo, gpu, signal, async (image, points) => {
    const candidates: Candidate[] = []
    const pixels = reference && points.faces.length ? read(image) : undefined
    for (const [index, face] of points.faces.entries()) {
      signal.throwIfAborted()
      const item = candidate(image, points, index, photo)
      if (!item) continue
      const fit = alignment(face, image.width, image.height)
      if (reference && pixels && fit)
        try {
          item.score = await compareFace(reference, pixels, fit, extractFor(gpu), signal)
        } catch {
          signal.throwIfAborted()
          item.warning = '特征不可用'
        }
      candidates.push(item)
    }
    return { id: photo.id, candidates, ...assess(candidates, source.warning, !reference) }
  })
}

export async function applyCandidate(
  photo: Photo,
  approved: Candidate,
  style: Style,
  fields: ReadonlySet<Field>,
  protect: boolean,
  gpu: boolean,
  signal: AbortSignal,
): Promise<Transfer> {
  return withFrame(photo, gpu, signal, async (image, points) => {
    // Do not silently apply to the next index if a file changed, was rotated,
    // or the detector returned a different ordering on the second pass.
    if (avatar(image, approved.area) !== approved.avatar) throw Error('原片已变化')
    const { width, height } = sizeOf(photo, false)
    const aspect = width / height
    const subject = approved.area
    const matches = points.faces.flatMap((f, index) => {
      const area = faceArea(f, aspect)
      if (!area || Math.abs(area.size / subject.size - 1) > 0.25) return []
      return Math.hypot(area.x - subject.x, (area.y - subject.y) / aspect) < subject.size * 0.2 ? [index] : []
    })
    if (matches.length !== 1) throw Error('人物定位不确定')
    return transfer(
      photo,
      points,
      matches[0],
      style,
      fields,
      protect,
      async (kind, index) => {
        const report = () => signal.throwIfAborted()
        const result =
          kind === 'repair'
            ? await prepareRepair(image, points, style.repair, gpu, report, photo.edit.repair, index)
            : await prepareComplexion(image, points, style.tone!, gpu, report, photo.edit.complexion, index)
        return result.patches.find((p) => p.face === index)
      },
      signal,
    )
  })
}
