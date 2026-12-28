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
let hold: ((resume: () => void) => void) | undefined
function stallNext() {
  return new Promise<() => void>((resolve) => {
    hold = resolve
  })
}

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
    const respond = () => {
      if (this.stopped) return
      if (edit.fault === 'transport') return this.onmessageerror?.()
      if (edit.fault === 'runtime') return this.onerror?.({ message: '工作线程故障', preventDefault() {} })
      if (edit.fault) return this.onmessage?.({ data: { error: '像素处理失败' } })
      this.onmessage?.({ data: { image: paint(input, edit), accelerated: true } })
    }
    if (hold) {
      const started = hold
      hold = undefined
      return started(respond)
    }
    peak = Math.max(peak, ++busy)
    queueMicrotask(() => {
      busy--
      respond()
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
      if (name === '../platform/desktop' || name === './masks/backgroundMaster')
        return next(name + '.ts', ctx)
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
const { renderExport, renderLook, exportStats } = await import('../../src/engine/workerClient.ts')
hooks.deregister()

const render = (id: number, edit: Example, signal?: AbortSignal) =>
  renderExport(frame(id), edit as unknown as Edit, signal).then((image) => image.data[0])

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

test('取消排队的原片检查立即释放，不打断前面的导出或读取已取消的画布', async () => {
  const start = freshReads.length
  const paused = stallNext()
  const active = render(110, { offset: 2 })
  const resume = await paused
  const worker = pool.at(-1)!
  const controller = new AbortController()
  let status = 'pending'
  const queued = render(111, { offset: 9 }, controller.signal).catch((reason) => (status = reason.name))
  controller.abort()
  const next = render(112, { offset: 4 })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(status, 'AbortError')
  assert.equal(worker.stopped, false)
  assert.deepEqual(freshReads.slice(start), [110])
  resume()
  assert.deepEqual(await Promise.all([active, queued, next]), [112, 'AbortError', 116])
  assert.equal(pool.at(-1), worker)
  assert.deepEqual(freshReads.slice(start), [110, 112])
})

test('取消已发的整图任务只终止对应工作线程，不触发主线程二次渲染', async () => {
  const start = freshReads.length
  const paused = stallNext()
  const controller = new AbortController()
  const active = render(120, { offset: 3 }, controller.signal)
  await paused
  const worker = pool.at(-1)!
  const next = render(121, { offset: 7 })
  controller.abort()
  await assert.rejects(active, { name: 'AbortError' })
  await assert.rejects(render(122, { offset: 2 }, controller.signal), { name: 'AbortError' })
  assert.equal(await next, 128)
  assert.equal(worker.stopped, true)
  assert.notEqual(pool.at(-1), worker)
  assert.deepEqual(freshReads.slice(start), [120, 121])
  assert.equal(timers.size, 1)
})

test('工作线程超时结束任务，不再同步计算整图，允许后续检查重试', async () => {
  const start = freshReads.length
  const paused = stallNext()
  const active = render(130, { offset: 1 })
  await paused
  const worker = pool.at(-1)!
  assert.equal(timers.size, 1)
  for (const fire of timers.values()) fire()
  await assert.rejects(active, { name: 'TimeoutError' })
  assert.equal(worker.stopped, true)
  assert.equal(await render(131, { offset: 3 }), 134)
  assert.deepEqual(freshReads.slice(start), [130, 131])
  assert.equal(timers.size, 1)
})

test('预设与整图导出独立，保留编辑像素和背景代理，取消不影响导出统计和线程', async () => {
  const paused = stallNext()
  const before = { ...exportStats }
  const active = render(142, { offset: 3 })
  const resume = await paused
  const exporting = pool.at(-1)!
  const controller = new AbortController()
  const original = { data: new Uint8ClampedArray([53, 0, 0, 255]), width: 1, height: 1 } as ImageData
  const edit = { offset: 12, background: { mode: 'image', image: { master: {} } } } as unknown as Edit
  const result = await renderLook(original, edit, controller.signal)
  assert.equal(result.data[0], 65)
  assert.equal(original.data[0], 53)
  assert.deepEqual(exportStats, before)
  const waiting = stallNext()
  const second = renderLook(original, edit, controller.signal)
  await waiting
  const preview = pool.at(-1)!
  controller.abort()
  await assert.rejects(second, { name: 'AbortError' })
  assert.equal(preview.stopped, true)
  assert.equal(exporting.stopped, false)
  assert.equal(original.data[0], 53)
  resume()
  assert.equal(await active, 145)
  assert.equal(exportStats.total - before.total, 1)
  assert.equal(exportStats.gpu - before.gpu, 1)
})

test('自动高清工作线程失败不在主线程重试，不计入导出，并允许下一张正式导出', async () => {
  const start = freshReads.length
  const before = { ...exportStats }
  const edit = { offset: 4, fault: 'worker' } as unknown as Edit
  await assert.rejects(renderExport(frame(191), edit, undefined, { untouched: false }), /像素处理失败/)
  assert.deepEqual(freshReads.slice(start), [191])
  assert.deepEqual(exportStats, before)
  assert.equal(await render(192, { offset: 4 }), 196)
})
