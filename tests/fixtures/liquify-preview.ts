import { blank } from '../../src/core/model'
import type { Warp } from '../../src/engine/liquify'
import DraftWorker from '../../src/engine/exportWorker?worker&inline'
import PreviewWorker from '../../src/engine/precision/previewWorker?worker&inline'

function request(worker: Worker, data: object) {
  return new Promise<{ image?: ImageBitmap; edited?: ImageBitmap; retained?: number; liquify?: boolean }>((resolve, reject) => {
    const failed = (e: ErrorEvent) => reject(Error(e.message))
    worker.addEventListener('error', failed, { once: true })
    worker.addEventListener('message', event => {
      worker.removeEventListener('error', failed)
      if (event.data.error) reject(Error(event.data.error))
      else resolve(event.data)
    }, { once: true })
    worker.postMessage(data)
  })
}

export async function paired(width: number, height: number, old: number, depth: 8 | 16, frames = 8, firstBudget = false) {
  const data = new Uint8ClampedArray(width * height * 4)
  const rgb = new Uint16Array(width * height * 3)
  for (let y = 0, p = 0; y < height; y++) for (let x = 0; x < width; x++, p++) {
    for (let k = 0; k < 3; k++) {
      const v = ((x * 179 + y * 257 + (x ^ y) * 341) * (k + 1)) & 65535
      rgb[p * 3 + k] = v
      data[p * 4 + k] = v / 257
    }
    data[p * 4 + 3] = (x < width / 4 ? (y & 255) : 255)
  }
  const input = new ImageData(data, width, height)
  const stable = { width, height, scale: 1, transfer: 'srgb', data: rgb }
  const workers = [depth === 8 ? new DraftWorker() : new PreviewWorker(), depth === 8 ? new DraftWorker() : new PreviewWorker()]
  const canvases = [0, 1].map(() => {
    const c = document.createElement('canvas')
    c.width = width
    c.height = height
    document.body.append(c)
    return c.getContext('2d', { willReadFrequently: true })!
  })
  const timings: number[][] = [[], []]
  const history: Warp[] = []
  let seed = 131
  const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32)
  for (let i = 0; i < old; i++)
    history.push({ x: .12 + rnd() * .76, y: .12 + rnd() * .76, r: .035, dx: .009, dy: .007 })
  const edit = blank()
  edit.values.exposure = .22
  const budgets = [0, 192 * 1024 ** 2]
  let retained = 0, cacheReplies = 0, checked = 0, initial = [0, 0]
  try {
    if (depth === 16) for (let i = 0; i < 2; i++) {
      workers[i].postMessage({ resume: { stable }, edge: Math.max(width, height), draft: Math.max(width, height) })
      workers[i].postMessage({ effects: budgets[i] })
    }
    for (let frame = 0; frame <= frames; frame++) {
      // Small repeated strokes around the centre avoid making the whole
      // image dirty while still crossing many older strokes and tile edges.
      history.push({ x: .38 + frame * .012, y: .46 + frame * .002, r: .035, dx: .008, dy: .004 })
      for (const i of frame % 2 ? [1, 0] : [0, 1]) {
        const start = performance.now()
        const target = { ...edit, warps: history.slice() }
        const reply = await request(workers[i], depth === 8 ? {
          draft: true, shape: true, hardware: false, edit: target,
          liquifyBudget: frame || firstBudget ? budgets[i] : 0, ...(frame ? {} : { input }),
        } : { draft: true, base: false, hardware: false, edit: target })
        const image = reply.image ?? reply.edited
        if (!image || image.width !== width || image.height !== height) throw Error('Invalid preview dimensions')
        canvases[i].clearRect(0, 0, width, height)
        canvases[i].drawImage(image, 0, 0)
        image.close()
        const ms = performance.now() - start
        if (frame) timings[i].push(ms)
        else initial[i] = ms
        if (i && frame && depth === 8 && reply.liquify !== false) cacheReplies++
        if (i && depth === 16) retained = Math.max(retained, reply.retained ?? 0)
      }
      const a = canvases[0].getImageData(0, 0, width, height).data
      const b = canvases[1].getImageData(0, 0, width, height).data
      for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) throw Error('Pixel mismatch at ' + i)
      checked++
    }
    // Explicitly drop the cache without changing the shape. The next
    // gesture must again produce the same bytes.
    if (depth === 16) workers[1].postMessage({ effects: 0 })
    else await request(workers[1], { releasePlate: 1 })
    const reply = await request(workers[1], depth === 16 ? { edit: { ...edit, warps: history }, draft: true, base: false, hardware: false } :
      { edit: { ...edit, warps: history }, draft: true, shape: true, hardware: false, liquifyBudget: 0 })
    const image = reply.image ?? reply.edited
    if (!image) throw Error('No pressure frame')
    canvases[1].clearRect(0, 0, width, height)
    canvases[1].drawImage(image, 0, 0)
    image.close()
    const a = canvases[0].getImageData(0, 0, width, height).data, b = canvases[1].getImageData(0, 0, width, height).data
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) throw Error('Pressure frame mismatch')
    if (depth === 16 && reply.retained !== 0) throw Error('Pressure retained bytes')
    checked++
    const stats = timings.map(values => {
      const sorted = [...values].sort((a,b) => a-b)
      return { p50: sorted[Math.ceil(sorted.length / 2)-1], p95: sorted[Math.ceil(sorted.length*.95)-1], values }
    })
    return { width, height, old, depth, frames, initial, stats, checked, cacheReplies, retained }
  } finally {
    workers.forEach(w => w.terminate())
    canvases.forEach(c => c.canvas.remove())
  }
}
