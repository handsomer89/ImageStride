import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

const sessions: Vision[] = []
let software = false
const timers = new Map<number, { fn: () => void; delay: number }>()
let serial = 0
const desktop = { compact: false }
class Vision {
  stopped = false
  calls: string[] = []
  onmessage?: (message: { data: object }) => void
  constructor() {
    sessions.push(this)
  }
  terminate() {
    this.stopped = true
  }
  postMessage({ delegate, plan }: { delegate: string; plan?: { pose?: string } }) {
    this.calls.push(delegate + '/' + (plan ? (plan.pose ?? 'face') : 'segment'))
    queueMicrotask(() =>
      this.onmessage?.({
        data:
          software && delegate === 'GPU'
            ? { error: 'software', unsupported: true }
            : plan
              ? { faces: [], bodies: [] }
              : { width: 1, height: 1, data: new Uint8Array(2) },
      }),
    )
  }
}
Object.assign(globalThis, {
  Vision,
  desktop,
  createImageBitmap: async () => ({}),
  window: {
    setTimeout(fn: () => void, delay: number) {
      timers.set(++serial, { fn, delay })
      return serial
    },
    clearTimeout(key: number) {
      timers.delete(key)
    },
  },
})
const hooks = registerHooks({
  resolve(name, ctx, next) {
    if (ctx.parentURL?.endsWith('/portrait/detect.ts')) {
      const modules: Record<string, string> = {
        './visionWorker?worker&inline': 'export default globalThis.Vision',
        '../../platform/desktop.ts': 'export const desktop=globalThis.desktop',
        '../../platform/models':
          "export const initModels=async()=>{},installed=()=>true,currentPlan=()=>({face:true,group:false,pose:'pose-heavy'}),infer=()=>{throw Error('unexpected')}",
      }
      if (modules[name])
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(modules[name]) }
    }
    return next(name, ctx)
  },
})
const { analyze, segment } = await import('../../src/engine/portrait/detect.ts')
hooks.deregister()
const photo = () => ({ width: 3072, height: 2048 }) as HTMLCanvasElement
function expire(delay: number) {
  assert.equal(timers.size, 1)
  const [key, { fn, delay: actual }] = [...timers][0]
  assert.equal(actual, delay)
  timers.delete(key)
  fn()
}
test('普通模式按需复用人脸、体态和分割，切换体态模型或计算设备才重建', async () => {
  await segment(photo(), true)
  await analyze(photo(), true)
  await segment(photo(), true)
  await analyze(photo(), true, { facesOnly: true })
  await analyze(photo(), true)
  assert.equal(sessions.length, 1)
  assert.deepEqual(sessions[0].calls, [
    'GPU/segment',
    'GPU/pose-heavy',
    'GPU/segment',
    'GPU/face',
    'GPU/pose-heavy',
  ])
  await segment(photo(), true)
  await analyze(photo(), true, { plan: { face: true, group: false, pose: 'pose-lite' } })
  assert.equal(sessions.length, 2)
  assert.equal(sessions[0].stopped, true)
  assert.deepEqual(sessions[1].calls, ['GPU/pose-lite'])
  await segment(photo(), false)
  assert.equal(sessions[1].stopped, true)
  assert.deepEqual(sessions[2].calls, ['CPU/segment'])
  expire(60000)
  assert.equal(sessions[2].stopped, true)
})
test('节省内存模式不同时保留体态和分割模型，空闲 20 秒释放', async () => {
  desktop.compact = true
  const n = sessions.length
  await analyze(photo(), true)
  await analyze(photo(), true)
  await segment(photo(), true)
  assert.equal(sessions.length, n + 2)
  assert.equal(sessions[n].stopped, true)
  assert.deepEqual(sessions[n].calls, ['GPU/pose-heavy', 'GPU/pose-heavy'])
  await analyze(photo(), true, { facesOnly: true })
  assert.equal(sessions.length, n + 2)
  expire(20000)
  assert.equal(sessions.at(-1)?.stopped, true)
})

test('软件 WebGL 只检测一次，直接回退 CPU 且不再重试显卡', async () => {
  software = true
  desktop.compact = false
  const n = sessions.length
  assert.equal((await analyze(photo(), true)).engine, 'CPU')
  assert.equal((await analyze(photo(), true)).engine, 'CPU')
  await segment(photo(), true)
  assert.equal(sessions.length, n + 2)
  assert.deepEqual(sessions[n].calls, ['GPU/pose-heavy'])
  assert.equal(sessions[n].stopped, true)
  assert.deepEqual(sessions[n + 1].calls, ['CPU/pose-heavy', 'CPU/pose-heavy', 'CPU/segment'])
  expire(60000)
})
