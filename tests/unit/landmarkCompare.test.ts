import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import type { Landmarks, Point } from '../../src/engine/portrait/types.ts'

// Exercise the real plan, queue, cache and geometry without Vite's worker
// loader, model weights or a display. No drawing is allowed on the input.
type Plan = { face: boolean; group: boolean; pose?: string }
const defaults = Object.freeze({ face: true, group: false, pose: 'pose-heavy' })
const requests: Plan[] = []
const sizes: number[][] = []
const dots: number[][] = []
let points: Landmarks = { faces: [], bodies: [] }
let failGroup = false
const source = () => Object.freeze({ width: 400, height: 400 }) as HTMLCanvasElement
const signal = new AbortController().signal
Object.assign(globalThis, {
  window: {
    setTimeout() {
      return 0
    },
    clearTimeout() {},
  },
  document: {
    createElement() {
      return {
        getContext() {
          dots.length = 0
          return {
            canvas: this,
            drawImage() {},
            translate() {},
            beginPath() {},
            moveTo() {},
            lineTo() {},
            stroke() {},
            fill() {},
            arc(x: number, y: number) {
              dots.push([x, y])
            },
            getImageData(_x: number, _y: number, width: number, height: number) {
              return { width, height }
            },
          }
        },
      }
    },
  },
  createImageBitmap: async (_: unknown, { resizeWidth, resizeHeight }: ImageBitmapOptions) => {
    sizes.push([resizeWidth!, resizeHeight!])
    return {}
  },
  fakeVision: class {
    onmessage!: (event: { data: Landmarks }) => void
    postMessage({ plan }: { plan: Plan }) {
      requests.push(plan)
      this.onmessage({ data: points })
    }
    terminate() {}
  },
  fakeModels: {
    currentPlan: () => defaults,
    installed: () => true,
    initModels() {},
    async infer(_: unknown, { width, height }: ImageData) {
      sizes.push([width, height])
      if (failGroup) throw Error('test')
      return { boxes: [] }
    },
  },
})
const hooks = registerHooks({
  resolve(name, ctx, next) {
    if (ctx.parentURL?.endsWith('/engine/portrait/detect.ts')) {
      if (name === './visionWorker?worker&inline')
        return { shortCircuit: true, url: 'data:text/javascript,export default globalThis.fakeVision' }
      if (name === '../../platform/models')
        return {
          shortCircuit: true,
          url: 'data:text/javascript,export const {currentPlan,installed,initModels,infer}=globalThis.fakeModels',
        }
    }
    return next(name, ctx)
  },
})
const { compareLandmarks } = await import('../../src/features/models/landmarkCompare.ts')
const { analyze } = await import('../../src/engine/portrait/detect.ts')
hooks.deregister()

test('试算人脸不连带姿态或覆盖已有识别，合照与基础单独缓存', async () => {
  const input = source()
  const face: Point[] = Array(478)
  for (const [i, x, y] of [
    [234, 0.2, 0.5],
    [454, 0.8, 0.5],
    [10, 0.5, 0.2],
    [152, 0.5, 0.8],
    [33, 0.3, 0.4],
    [133, 0.4, 0.4],
    [263, 0.7, 0.4],
    [362, 0.6, 0.4],
    [1, 0.5, 0.5],
    [61, 0.4, 0.6],
    [291, 0.6, 0.6],
  ])
    face[i] = { x, y }
  points = { faces: [face], bodies: [] }
  const saved = await analyze(input, true)
  const a = await compareLandmarks(input, 'faces', 'base', true, signal)
  assert.equal(a.summary, '定位 1 张脸')
  assert.deepEqual(a.image, { width: input.width, height: input.height })
  assert.equal(dots.length, 5)
  const b = await compareLandmarks(input, 'faces', 'group', true, signal)
  assert.equal(b.summary, a.summary)
  await compareLandmarks(input, 'faces', 'base', true, signal)
  assert.equal(await analyze(input, true), saved)
  assert.deepEqual(
    requests.map(({ face, group, pose }) => [face, group, pose]),
    [
      [true, false, 'pose-heavy'],
      [true, false, undefined],
      [true, true, undefined],
    ],
  )
})

test('姿态只绘制可见关节，半身照不允许瘦腰和瘦腿', async () => {
  const input = source()
  const pose: Point[] = Array(33)
  for (const [i, x, y] of [
    [11, 0.65, 0.2],
    [12, 0.35, 0.2],
    [23, 0.6, 0.53],
    [24, 0.4, 0.53],
    [25, 0.6, 0.7],
    [26, 0.4, 0.7],
    [27, 0.62, 0.9],
    [28, 0.38, 0.9],
  ])
    pose[i] = { x, y, visibility: 0.6 }
  points = { faces: [], bodies: [pose] }
  const full = await compareLandmarks(input, 'pose', 'heavy', false, signal)
  assert.equal(full.summary, '1 个姿态 · 可瘦腰 1 人 · 可瘦腿 1 人')
  assert.equal(dots.length, 8)
  points = { faces: [], bodies: [pose.map((p, i) => (i >= 23 ? { ...p, visibility: 0.59 } : p))] }
  const half = await compareLandmarks(input, 'pose', 'lite', false, signal)
  assert.equal(half.summary, '1 个姿态 · 可瘦腰 0 人 · 可瘦腿 0 人')
  assert.equal(dots.length, 2)
  assert.deepEqual(
    requests.slice(-2).map(({ face, group, pose }) => [face, group, pose]),
    [
      [false, false, 'pose-heavy'],
      [false, false, 'pose-lite'],
    ],
  )
})

test('增强失败不可冒充成功，下次可重新计算。空图和用户取消分别处理', async (t) => {
  const input = source()
  points = { faces: [], bodies: [] }
  const warn = t.mock.method(console, 'warn', () => {})
  failGroup = true
  await assert.rejects(compareLandmarks(input, 'faces', 'group', true, signal), /合照增强/)
  assert.equal(warn.mock.callCount(), 1)
  failGroup = false
  assert.equal((await compareLandmarks(input, 'faces', 'group', true, signal)).summary, '定位 0 张脸')
  assert.equal((await compareLandmarks(input, 'pose', 'heavy', true, signal)).summary, '0 个姿态')
  const count = requests.length
  await assert.rejects(compareLandmarks(input, 'pose', 'group', true, signal), /不匹配/)
  await assert.rejects(compareLandmarks(input, 'faces', 'base', true, AbortSignal.abort()), {
    name: 'AbortError',
  })
  assert.equal(requests.length, count)
})

test('合照候选与关键点共用相同的画幅尺寸，小图保持原尺寸', async () => {
  sizes.length = 0
  const plan = { face: true, group: true, pose: undefined }
  await analyze({ width: 4500, height: 6000 } as HTMLCanvasElement, false, { plan })
  await analyze(source(), false, { plan })
  assert.deepEqual(sizes, [[1200, 1600], [1200, 1600], [400, 400], [400, 400]])
})
