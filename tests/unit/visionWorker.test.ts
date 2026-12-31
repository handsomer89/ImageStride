import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

const sessions: Vision[] = []
const inputs: number[][] = []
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
  createImageBitmap: async (_: unknown, { resizeWidth, resizeHeight }: ImageBitmapOptions) => {
    inputs.push([resizeWidth!, resizeHeight!])
    return {}
  },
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
const { analyze, segment, withIdleVision } = await import('../../src/engine/portrait/detect.ts')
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

test('人脸、姿态统一限制长边 1600，小图不放大，智能选区保持独立，缓存只在主动刷新时重算', async () => {
  for (const compact of [false, true]) {
    desktop.compact = compact
    inputs.length = 0
    const image = photo()
    const saved = await analyze(image, false)
    assert.equal(await analyze(image, false), saved)
    await analyze(image, false, { refresh: true })
    await analyze(image, false, { facesOnly: true })
    await analyze({ width: 2048, height: 3072 } as HTMLCanvasElement, false, {
      plan: { face: false, group: false, pose: 'pose-lite' },
    })
    await analyze({ width: 480, height: 640 } as HTMLCanvasElement, false)
    await segment(image, false)
    assert.deepEqual(inputs, [[1600, 1067], [1600, 1067], [1600, 1067], [1067, 1600], [480, 640], [512, 341]])
    expire(compact ? 20000 : 60000)
  }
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

test('识别任务阻止模型位置变更，切换视觉目录时释放驻留会话，刷新结束后才能开始下一次识别', async () => {
  desktop.compact = false
  const active = segment(photo(), false)
  assert.throws(() => withIdleVision(true, async () => {}), /请等待推理/)
  await active
  const warm = sessions.at(-1)!
  await withIdleVision(false, async () => {})
  assert.equal(warm.stopped, false)
  const gate = Promise.withResolvers<void>()
  const change = withIdleVision(true, async () => {
    assert.equal(warm.stopped, true)
    await gate.promise
  })
  const next = segment(photo(), false)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(sessions.at(-1), warm)
  gate.resolve()
  await Promise.all([next, change])
  assert.notEqual(sessions.at(-1), warm)
  expire(60000)
})
