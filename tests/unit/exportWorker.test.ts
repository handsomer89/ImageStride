// Exercise the production worker client. The asynchronous substitute transfers
// and detaches input buffers just like the bundled Vite worker.
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import type { Edit } from '../../src/core/model'

type Example = { offset: number; fault?: 'worker' | 'transport' | 'runtime' | 'both' }
const requests: number[] = []
const freshReads: number[] = []
const pool: Renderer[] = []
const timers = new Map<number, () => void>()
let timerId = 0
let busy = 0
let peak = 0

function paint(image: ImageData, edit: Example) {
  if (edit.fault === 'both') throw Error('本地回退也失败')
  image.data[0] += edit.offset
  return image
}
function frame(id: number) {
  return {
    width: 1,
    height: 1,
    getContext: () => ({
      getImageData() {
        freshReads.push(id)
        return { data: new Uint8ClampedArray([id, 0, 0, 255]), width: 1, height: 1 }
      },
    }),
  } as HTMLCanvasElement
}
class Renderer {
  stopped = false
  onmessage?: (message: { data: { error?: string; image?: ImageData; accelerated?: boolean } }) => void
  onerror?: (error: { message: string; preventDefault: () => void }) => void
  onmessageerror?: () => void
  constructor() {
    pool.push(this)
  }
  terminate() {
    this.stopped = true
  }
  postMessage(message: { input: ImageData; edit: Example }, transfer: ArrayBuffer[]) {
    const { input, edit } = structuredClone(message, { transfer })
    requests.push(input.data[0])
    peak = Math.max(peak, ++busy)
    queueMicrotask(() => {
      busy--
      if (edit.fault === 'transport') return this.onmessageerror?.()
      if (edit.fault === 'runtime') return this.onerror?.({ message: '工作线程故障', preventDefault() {} })
      if (edit.fault) return this.onmessage?.({ data: { error: '像素处理失败' } })
      this.onmessage?.({ data: { image: paint(input, edit), accelerated: true } })
    })
  }
}

Object.assign(globalThis, {
  Renderer,
  paint,
  window: {
    setTimeout(fn: () => void) {
      timers.set(++timerId, fn)
      return timerId
    },
    clearTimeout(n: number) {
      timers.delete(n)
    },
  },
})
const hooks = registerHooks({
  resolve(name, ctx, next) {
    if (ctx.parentURL?.endsWith('/engine/workerClient.ts')) {
      if (name === './exportWorker?worker&inline')
        return { shortCircuit: true, url: 'data:text/javascript,export default globalThis.Renderer' }
      if (name === './pipeline')
        return {
          shortCircuit: true,
          url: 'data:text/javascript,export const hardwareEnabled=()=>true,renderPixels=globalThis.paint',
        }
    }
    return next(name, ctx)
  },
})
const { renderExport, exportStats } = await import('../../src/engine/workerClient.ts')
hooks.deregister()

const render = (id: number, edit: Example) =>
  renderExport(frame(id), edit as unknown as Edit).then((image) => image.data[0])

test('后台导出、超清预览与生成并发时单线程顺序处理，每次仅取一份像素', async () => {
  const frames = Array.from({ length: 24 }, (_, i) => i + 1)
  const before = pool.length
  const outputs = await Promise.all(frames.map((i) => render(i, { offset: i + 1 })))
  assert.deepEqual(
    outputs,
    frames.map((i) => 2 * i + 1),
  )
  assert.deepEqual(requests.slice(-frames.length), frames)
  assert.deepEqual(freshReads.slice(-frames.length), frames)
  assert.equal(peak, 1)
  assert.ok(pool.length - before <= 1)
  assert.equal(timers.size, 1)
  assert.equal(pool.at(-1)?.onmessage, null)
})

test('传输与工作线程异常取回原画布像素，后续照片重建并复用工作线程', async () => {
  const before = { ...exportStats }
  const outputs = await Promise.all([
    render(71, { offset: 1, fault: 'worker' }),
    render(72, { offset: 2, fault: 'transport' }),
    render(73, { offset: 3, fault: 'runtime' }),
    render(74, { offset: 4 }),
    render(75, { offset: 5 }),
  ])
  assert.deepEqual(outputs, [72, 74, 76, 78, 80])
  assert.deepEqual(freshReads.slice(-8), [71, 71, 72, 72, 73, 73, 74, 75])
  assert.equal(exportStats.total - before.total, 5)
  assert.equal(exportStats.gpu - before.gpu, 2)
  assert.ok(pool.slice(-4, -1).every((r) => r.stopped))
  assert.equal(pool.at(-1)?.stopped, false)
  assert.equal(timers.size, 1)
})

test('主线程回退失败只拒绝对应请求，排队和空闲释放后的请求仍能完成', async () => {
  const [bad, next] = await Promise.allSettled([
    render(90, { offset: 0, fault: 'both' }),
    render(91, { offset: 3 }),
  ])
  assert.equal(bad.status, 'rejected')
  if (bad.status === 'rejected') assert.match(bad.reason.message, /回退也失败/)
  assert.deepEqual(next, { status: 'fulfilled', value: 94 })
  const previous = pool.at(-1)!
  for (const fn of timers.values()) fn()
  assert.equal(previous.stopped, true)
  assert.equal(await render(92, { offset: 4 }), 96)
  assert.notEqual(previous, pool.at(-1))
  assert.equal(timers.size, 1)
})
