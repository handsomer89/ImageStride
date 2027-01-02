import { portraitEdge } from '../analysisSize.ts'
import { fullSize } from '../fullSize.ts'
import VisionWorker from './visionWorker?worker&inline'
import { desktop } from '../../platform/desktop.ts'
import { currentPlan, infer, initModels, installed } from '../../platform/models'
import type { FaceBox } from '../../platform/modelTypes'
import type { Landmarks } from './types'

export type Analysis = {
  points: Landmarks
  engine: 'GPU' | 'CPU' | '已保存' | '未安装'
  groupFailed?: boolean
}
type Plan = ReturnType<typeof currentPlan> & { boxes?: FaceBox[]; poseHints?: Landmarks['bodies'] }
type Mask = { width: number; height: number; data: Uint8Array }
const cache = new WeakMap<HTMLCanvasElement, Map<string, Promise<Analysis>>>()
let worker: Worker | undefined
let unsupported = false
const gpuRetry = new Map<string, number>()
let workerGpu: boolean | undefined
let loadedPose: Plan['pose']
let cooldown = 0
let queue: Promise<unknown> = Promise.resolve()
let pending = 0

function release() {
  worker?.terminate()
  worker = undefined
  workerGpu = undefined
  loadedPose = undefined
}
function size(canvas: HTMLCanvasElement, edge: number) {
  const k = Math.min(1, edge / Math.max(canvas.width, canvas.height))
  return {
    width: Math.max(1, Math.round(canvas.width * k)),
    height: Math.max(1, Math.round(canvas.height * k)),
  }
}
async function boxes(canvas: HTMLCanvasElement, gpu: boolean) {
  const c = document.createElement('canvas')
  Object.assign(c, size(canvas, portraitEdge))
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(canvas, 0, 0, c.width, c.height)
  return (await infer('faces', ctx.getImageData(0, 0, c.width, c.height), gpu)).boxes
}

async function run<T>(canvas: HTMLCanvasElement, gpu: boolean, plan?: Plan): Promise<T> {
  window.clearTimeout(cooldown)
  // A class mask or face-only request doesn't switch the pose model.
  // Keep the three compatible tasks warm for the next portrait in a set.
  // On smaller machines release the pose model before segmenting.
  const next = plan?.pose
  const change = loadedPose !== next && (desktop?.compact || (loadedPose && next))
  if (workerGpu !== gpu || change) release()
  workerGpu = gpu
  if (next) loadedPose = next
  const runner = (worker ??= new VisionWorker())
  const { width, height } = size(canvas, plan ? portraitEdge : 512)
  const image = await createImageBitmap(canvas, {
    resizeWidth: width,
    resizeHeight: height,
    resizeQuality: 'high',
  })
  let timeout = 0
  try {
    return await new Promise<T>((resolve, reject) => {
      timeout = window.setTimeout(() => reject(Error('识别超时')), 45000)
      runner.onerror = (e) => {
        e.preventDefault()
        reject(Error(e.message))
      }
      runner.onmessageerror = () => reject(Error('识别进程通信中断'))
      runner.onmessage = ({ data }) => {
        if (data.unsupported) unsupported = true
        if (data.error) reject(Error(data.error))
        else resolve(data)
      }
      runner.postMessage({ image, delegate: gpu ? 'GPU' : 'CPU', plan }, [image])
    })
  } finally {
    window.clearTimeout(timeout)
    cooldown = window.setTimeout(release, desktop?.compact ? 20000 : 60000)
  }
}
function enqueue<T>(fn: () => Promise<T>, bytes?: number) {
  pending++
  const result = queue.then(() => fullSize.run(undefined, fn, bytes)).finally(() => { pending-- })
  queue = result.catch(release)
  return result
}
// MediaPipe runs in this renderer, outside the main process task guard.
// Keep new jobs behind the folder change until the catalog is refreshed.
export function withIdleVision<T>(unload: boolean, change: () => Promise<T>) {
  if (pending || fullSize.busy()) throw Error('请等待推理、下载或生成任务结束')
  return enqueue(() => {
    if (unload) release()
    return change()
  }, 0)
}
async function withFallback<T>(canvas: HTMLCanvasElement, gpu: boolean, plan?: Plan) {
  const task = plan ? (plan.pose ?? 'face') : 'segment'
  const started = performance.now()
  const report = (ok: boolean, accelerated: boolean) => desktop?.diagnosticEvent?.(ok ? 'vision.done' : 'vision.failed', {
    model: task, backend: accelerated ? 'WebGL' : 'CPU', ms: performance.now() - started, fallback: gpu && !accelerated,
  })
  if (gpu && !unsupported && Date.now() >= (gpuRetry.get(task) ?? 0)) {
    try {
      const result = await run<T>(canvas, true, plan)
      report(true, true)
      return { result, engine: 'GPU' as const }
    } catch (error) {
      release()
      gpuRetry.set(task, Date.now() + 15 * 60 * 1000)
      if (!unsupported) console.warn('显卡识别失败，正在重试 CPU', error)
    }
  }
  try {
    const result = await run<T>(canvas, false, plan)
    report(true, false)
    return { result, engine: 'CPU' as const }
  } catch (error) {
    report(false, false)
    throw error
  }
}
export async function analyze(
  canvas: HTMLCanvasElement,
  gpu: boolean,
  flags: {
    facesOnly?: boolean
    refresh?: boolean
    preserveSaved?: boolean
    plan?: ReturnType<typeof currentPlan>
    poseHints?: Landmarks['bodies']
  } = {},
): Promise<Analysis> {
  await initModels()
  // Comparisons use an explicit, private plan. Never write a temporary
  // preference or let a trial replace the editor's cached landmarks.
  const plan: Plan = { ...(flags.plan ?? currentPlan()), boxes: [] }
  if (flags.facesOnly) {
    plan.pose = undefined
    if (flags.poseHints?.length) plan.poseHints = flags.poseHints
  }
  if (!plan.face && !plan.pose) return { points: { faces: [], bodies: [] }, engine: '未安装' }
  if (
    flags.plan &&
    ((plan.face && !installed('face')) ||
      (plan.group && !installed('yunet')) ||
      (plan.pose && !installed(plan.pose)))
  )
    throw Error('所选识别模型未安装')
  const key = JSON.stringify([!!flags.plan, gpu, plan.face, plan.pose, plan.group, !!flags.preserveSaved])
  const entries = cache.get(canvas) ?? new Map<string, Promise<Analysis>>()
  const prior = entries.get(key)
  if (!plan.poseHints && !flags.refresh && prior) return prior
  const result = enqueue(async () => {
    let groupFailed = false
    if (plan.group)
      try {
        plan.boxes = await boxes(canvas, gpu)
      } catch (error) {
        // A user-initiated refresh must keep existing face indices and
        // adjustments intact if the selected group detector was unavailable.
        if (flags.preserveSaved) throw Error('合照增强的本机推理失败，已保留原定位和单人设置。请重试。')
        groupFailed = true
        console.warn('合照增强不可用，使用基础识别', error)
      }
    const { result: points, engine } = await withFallback<Landmarks>(canvas, gpu, plan)
    return { points, engine, groupFailed }
  })
  // Saved poses are specific to one edit. A retry must not change the
  // ordinary face-only result reused by other workflows on this canvas.
  if (plan.poseHints) return result
  cache.set(canvas, entries)
  entries.set(key, result)
  const discard = () => {
    if (entries.get(key) === result) entries.delete(key)
  }
  result.then((value) => {
    if (value.groupFailed) discard()
  }, discard)
  return result
}
export function segment(canvas: HTMLCanvasElement, gpu: boolean) {
  if (!installed('segment')) throw Error('请先安装智能选区模型')
  return enqueue(() => withFallback<Mask>(canvas, gpu))
}
