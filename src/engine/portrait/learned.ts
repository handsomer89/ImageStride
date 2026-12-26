import { encodeBlend, type ComplexionEdit, type ComplexionSettings } from './complexion'
import type { Edit } from '../../core/model'
import { currentPlan, infer, installed } from '../../platform/models'
import { analyze } from './detect'
import {
  extendLandmarks,
  fillMissingFaces,
  fillPatches,
  initialRepair,
  keepLandmarks,
  nearestLandmark,
} from './subjects'
import { encodeRepair, setRepair, type RepairEdit, type RepairPatch, type RepairSettings } from './repair'
import { changePortrait } from './settings'
import type { Point, Landmarks } from './types'

export type Progress = (label: string) => void
export type Generate = (title: string, task: (report: Progress) => Promise<Edit>) => Promise<void>
const cache = new WeakMap<HTMLCanvasElement, WeakMap<Point[], Promise<RepairPatch | null>>>()

async function inferPatch(
  src: HTMLCanvasElement,
  points: Point[],
  face: number,
  gpu: boolean,
  tone = false,
): Promise<RepairPatch | null> {
  const { width, height } = src
  const xs = points.slice(0, 468).map((p) => p.x * width),
    ys = points.slice(0, 468).map((p) => p.y * height)
  const left = Math.min(...xs),
    right = Math.max(...xs),
    top = Math.min(...ys),
    bottom = Math.max(...ys)
  const size = 1.5 * Math.max(right - left, bottom - top)
  if (!Number.isFinite(size) || size < 96) return null
  const x0 = Math.max(0, Math.floor((left + right - size) / 2)),
    y0 = Math.max(0, Math.floor((top + bottom - size) / 2))
  const x1 = Math.min(width, Math.ceil((left + right + size) / 2)),
    y1 = Math.min(height, Math.ceil((top + bottom + size) / 2))
  const w = x1 - x0,
    h = y1 - y0
  if (w <= 0 || h <= 0) return null
  const k = Math.min(1, 1280 / Math.max(w, h))
  const canvas = document.createElement('canvas')
  canvas.width = tone ? 512 : Math.round(w * k)
  canvas.height = tone ? 512 : Math.round(h * k)
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(src, x0, y0, w, h, 0, 0, canvas.width, canvas.height)
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height)
  const local = points.map((p) => ({ x: (p.x * width - x0) / w, y: (p.y * height - y0) / h }))
  if (tone) {
    const { blend } = await infer('tone', image, gpu)
    return {
      face,
      x: x0 / width,
      y: y0 / height,
      w: w / width,
      h: h / height,
      ...encodeBlend(image, local, blend),
    }
  }
  const output = await infer('blemish', image, gpu)
  return {
    face,
    x: x0 / width,
    y: y0 / height,
    w: w / width,
    h: h / height,
    ...encodeRepair(image, local, output.rgba, output.mask),
  }
}
const tones = new WeakMap<HTMLCanvasElement, WeakMap<Point[], Promise<RepairPatch | null>>>()
async function patchesFor(
  src: HTMLCanvasElement,
  points: Landmarks,
  gpu: boolean,
  report: Progress,
  tone: boolean,
  previous: RepairPatch[],
  only?: number,
) {
  const memo = tone ? tones : cache
  const byFace = memo.get(src) ?? new WeakMap<Point[], Promise<RepairPatch | null>>()
  memo.set(src, byFace)
  return fillPatches(points, previous, only, async (face, i) => {
    if (!installed(tone ? 'smooth' : 'abpn'))
      throw Error('请在模型中心安装 ' + (tone ? 'AI 匀肤' : 'AI 祛瑕'))
    report((tone ? '计算肤色与光影' : '检测并修补面部瑕疵') + ' · ' + (i + 1) + ' / ' + points.faces.length)
    const pending = byFace.get(face) ?? inferPatch(src, face, i, gpu, tone)
    byFace.set(face, pending)
    try {
      return await pending
    } catch (error) {
      byFace.delete(face)
      throw error
    }
  })
}

export async function prepareComplexion(
  src: HTMLCanvasElement,
  points: Landmarks,
  settings: ComplexionSettings,
  gpu: boolean,
  report: Progress,
  prev?: ComplexionEdit,
  only?: number,
): Promise<ComplexionEdit> {
  const patches = await patchesFor(src, points, gpu, report, true, prev?.patches ?? [], only)
  return { ...prev, ...settings, patches }
}

export async function prepareRepair(
  src: HTMLCanvasElement,
  points: Landmarks,
  settings: RepairSettings,
  gpu: boolean,
  report: Progress,
  prev?: RepairEdit,
  only?: number,
): Promise<RepairEdit> {
  const patches = await patchesFor(src, points, gpu, report, false, prev?.patches ?? [], only)
  return { ...prev, ...settings, manual: false, patches }
}

export async function landmarksFor(
  src: HTMLCanvasElement,
  edit: Edit,
  gpu: boolean,
  face = true,
  body = false,
) {
  const saved = edit.portrait?.landmarks
  if (saved && (!face || saved.faces.length) && (!body || saved.bodies.length)) return saved
  return extendLandmarks(saved, (await analyze(src, gpu)).points)
}

// A full preset may need both detectors. Keep the fast joint pass (including
// its pose hints for small faces). If a model fails to initialize, try only
// the missing parts in isolation and never renumber a saved person or pose.
export async function recipeLandmarks(
  src: HTMLCanvasElement,
  edit: Edit,
  gpu: boolean,
  face: boolean,
  body: boolean,
  report: Progress,
): Promise<Landmarks> {
  try {
    return await landmarksFor(src, edit, gpu, face, body)
  } catch (cause) {
    const saved = edit.portrait?.landmarks
    let faces = saved?.faces ?? []
    let bodies = saved?.bodies ?? []
    const plan = currentPlan()
    if (body && !bodies.length && plan.pose) {
      report('单独定位身形')
      try {
        const single = { face: false, group: false, pose: plan.pose }
        bodies = (await analyze(src, gpu, { plan: single })).points.bodies
      } catch {
        /* The face controls below can still be applied. */
      }
    }
    if (face && !faces.length && plan.face) {
      report('单独定位人脸')
      try {
        faces = (await analyze(src, gpu, { facesOnly: true, poseHints: bodies })).points.faces
      } catch {
        /* The body controls above can still be applied. */
      }
    }
    if (!faces.length && !bodies.length) throw cause
    return { faces, bodies }
  }
}

export async function selectRepair(
  src: HTMLCanvasElement,
  edit: Edit,
  settings: RepairSettings,
  gpu: boolean,
  report: Progress,
  who: number | null = null,
): Promise<Edit> {
  if (settings.mode === 'classic')
    return edit.repair ? { ...edit, repair: setRepair(edit.repair, who, settings) } : edit
  const points = await landmarksFor(src, edit, gpu)
  if (!points.faces.length) throw Error('未检测到人脸，请先安装面部精修或更换照片')
  const portrait = initialRepair(edit, who)
    ? changePortrait(edit.portrait, points, { acne: 75, spots: 75 }, who === null ? undefined : { face: who })
    : keepLandmarks(edit, points)
  const repair = setRepair(edit.repair, who, settings)
  repair.patches = await patchesFor(src, points, gpu, report, false, repair.patches, who ?? undefined)
  return { ...edit, portrait, repair }
}

export async function detectMissingFaces(src: HTMLCanvasElement, edit: Edit, gpu: boolean): Promise<Edit> {
  const saved = edit.portrait?.landmarks
  if (!saved || saved.faces.length) return edit
  const { points } = await analyze(src, gpu, { facesOnly: true, refresh: true, poseHints: saved.bodies })
  return fillMissingFaces(edit, points)
}

// Preserve existing indices, including single-person overrides and associated
// repair patches. Refuse ambiguous or missing matches instead of reassigning.
function aligned(previous: Point[][], current: Point[][], feature: keyof Landmarks, ratio: number) {
  const pool = current.slice()
  const retained = previous.map((old) => {
    const i = nearestLandmark(old, pool, feature, ratio)
    if (i < 0) throw Error('人物对应关系不确定，已保留原定位和单人设置')
    return pool.splice(i, 1)[0]
  })
  return [...retained, ...pool]
}
export async function redetect(src: HTMLCanvasElement, edit: Edit, gpu: boolean): Promise<Edit> {
  const prev = edit.portrait
  if (!prev) return edit
  const { points } = await analyze(src, gpu, { refresh: true })
  const ratio = src.width / src.height
  const faces = installed('face')
    ? aligned(prev.landmarks.faces, points.faces, 'faces', ratio)
    : prev.landmarks.faces
  const bodies =
    installed('pose-lite') || installed('pose-heavy')
      ? aligned(prev.landmarks.bodies, points.bodies, 'bodies', ratio)
      : prev.landmarks.bodies
  return { ...edit, portrait: { ...prev, landmarks: { faces, bodies } } }
}
