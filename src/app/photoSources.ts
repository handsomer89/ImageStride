// Canvas previews are RGBA8. A higher precision or padded source must also
// account for its backing storage, including the owner of a typed array view.
const strides = {
  'rgb-unorm8': 3, 'rgba-unorm8': 4,
  'rgb-unorm16': 6, 'rgba-unorm16': 8,
  'rgb-uint16': 6, 'rgba-uint16': 8,
  'rgb-float16': 6, 'rgba-float16': 8,
  'rgb-float32': 12, 'rgba-float32': 16,
}
export type ProxyFormat = keyof typeof strides
type Surface = {
  width: number
  height: number
  pixelFormat?: ProxyFormat
  byteLength?: number
  data?: { byteLength: number; buffer?: { byteLength: number } }
}

export function sourceBytes(frame: Surface) {
  if (!(frame.width > 0 && frame.height > 0 && Number.isInteger(frame.width) && Number.isInteger(frame.height)))
    return Infinity
  const format = frame.pixelFormat ?? 'rgba-unorm8'
  if (!Object.hasOwn(strides, format)) return Infinity
  const bytes = Math.max(
    frame.width * frame.height * strides[format],
    frame.byteLength ?? 0,
    frame.data?.buffer?.byteLength ?? frame.data?.byteLength ?? 0,
  )
  return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : Infinity
}

type Entry<T> = {
  frame: T
  size: number
  speculative: boolean
  noise?: { pass: string; output: ImageData; size: number }
}

// Keep only immutable inputs to grading. The viewer, comparisons and
// analysis may still be using a canvas after it leaves this cache.
export class PhotoSources<T extends Surface> {
  private ready = new Map<string, Entry<T>>()
  private pending = new Map<string, Promise<T>>()
  private background?: { key: string; controller: AbortController; result: Promise<T | undefined> }
  private exclusive?: { key: string; controller: AbortController }
  private running = false
  private queued?: { run: () => void; skip: () => void }
  private selected?: string
  private previous?: string
  private used = 0
  private budget: number
  private limit: number

  constructor(budget: number, limit = 4) {
    this.budget = budget
    this.limit = limit
  }

  get bytes() {
    return this.used
  }

  resize(budget: number, limit: number) {
    this.budget = budget
    this.limit = limit
    if (limit === 1) {
      this.trim()
      if (this.selected) this.dropNoise(this.selected)
    }
    this.makeRoom()
  }

  // Rendering may be interrupted. Only select/get, after commit, change LRU.
  peek(key: string) {
    return this.ready.get(key)?.frame
  }

  denoised(key: string, frame: T, pass: string) {
    const entry = this.ready.get(key)
    return entry?.frame === frame && entry.noise?.pass === pass ? entry.noise.output : undefined
  }

  // Only the active, committed input can contribute one ungraded result.
  // A late reply cannot attach to a reloaded source with the same ID.
  rememberNoise(key: string, frame: T, pass: string, output?: ImageData) {
    const entry = this.ready.get(key)
    // Undoing AI does not invalidate its input. Only a completed replacement
    // or normal cache eviction should displace the single reusable result.
    if (this.selected !== key || entry?.frame !== frame || !pass || !output) return
    if (this.limit <= 1 || output.width !== frame.width || output.height !== frame.height ||
        output.data.byteLength !== frame.width * frame.height * 4) return
    const size = sourceBytes(output)
    if (size + entry.size > this.budget) return
    this.dropNoise(key)
    entry.noise = { pass, output, size }
    this.used += size
    this.makeRoom()
  }

  select(key: string) {
    if (key !== this.selected && this.selected && this.ready.has(this.selected))
      this.previous = this.selected
    if (key === this.previous) this.previous = undefined
    this.selected = key
    this.touch(key)
    if (this.exclusive && this.exclusive.key !== key) this.cancelFocus()
    this.cancelPreload()
  }

  cancelFocus() {
    const entry = this.exclusive
    if (!entry) return
    this.exclusive = undefined
    this.pending.delete(entry.key)
    entry.controller.abort()
  }

  cancelPreload() {
    // If the user just opened this neighbour, let the foreground join it.
    if (this.background?.key !== this.selected) this.background?.controller.abort()
  }

  // Extra capacity is for photos the user actually opened. Never accumulate
  // an unbounded trail of speculative reads when skipping along the strip.
  retainNeighbors(keys: string[]) {
    for (const [key, entry] of this.ready)
      if (entry.speculative && !keys.includes(key)) this.drop(key)
  }

  trim() {
    this.cancelPreload()
    for (const key of this.ready.keys()) if (key !== this.selected) this.drop(key)
  }

  clear() {
    this.cancelFocus()
    this.queued?.skip()
    this.queued = undefined
    this.selected = undefined
    this.trim()
    // Old explicit requests can still finish for their original callers,
    // but cannot put entries back after a project switch or source reload.
    this.pending.clear()
  }

  private drop(key: string) {
    this.dropNoise(key)
    this.used -= this.ready.get(key)!.size
    this.ready.delete(key)
    if (key === this.previous) this.previous = undefined
  }

  private dropNoise(key: string) {
    const entry = this.ready.get(key)
    if (!entry?.noise) return
    this.used -= entry.noise.size
    entry.noise = undefined
  }

  private touch(key: string) {
    const hit = this.ready.get(key)
    if (hit) {
      hit.speculative = false
      this.ready.delete(key)
      this.ready.set(key, hit)
    }
    return hit?.frame
  }

  private fits(key: string, size: number, speculative: boolean) {
    if (this.limit === 1 && this.selected && key !== this.selected) return false
    let count = 1
    for (const id of [this.selected, speculative && this.previous]) {
      const entry = id && id !== key && this.ready.get(id)
      if (entry) {
        size += entry.size + (speculative ? entry.noise?.size ?? 0 : 0)
        count++
      }
    }
    return count <= this.limit && size <= this.budget
  }

  private makeRoom(size = 0, count = 0, speculative = false) {
    const fits = () => this.used + size <= this.budget && this.ready.size + count <= this.limit
    if (fits()) return
    // Evict unused preloads first, then in LRU order. Under pressure keep
    // the last viewed image and the active image as long as each fits.
    const rank = (id: string) => id === this.selected ? 3 : id === this.previous ? 2 :
      this.ready.get(id)!.speculative ? 0 : 1
    const order = [...this.ready.keys()].sort((a, b) => rank(a) - rank(b))
    for (const id of order) {
      if (!this.ready.get(id)!.speculative && this.ready.size + count <= this.limit) break
      this.drop(id)
      if (fits()) return
    }
    // Reclaim optional denoise buffers before evicting any more sources.
    for (const id of order) {
      if (speculative && (id === this.selected || id === this.previous)) continue
      this.dropNoise(id)
      if (fits()) return
    }
    for (const id of order) {
      if (!this.ready.has(id)) continue
      this.drop(id)
      if (fits()) break
    }
  }

  private keep(key: string, frame: T, speculative = false) {
    const size = sourceBytes(frame)
    if (this.ready.has(key) || !this.fits(key, size, speculative)) return
    this.makeRoom(size, 1, speculative)
    this.ready.set(key, { frame, size, speculative })
    this.used += size
  }

  // One speculative read at most. Never queue one behind a foreground read,
  // never use a failed cache-only RAW probe as a foreground decode failure.
  async preload(key: string, estimate: number, load: (controller: AbortController) => Promise<T | undefined>) {
    if (this.background || this.pending.size || this.running) return false
    if (this.ready.has(key) || !this.fits(key, estimate, true)) return true
    const controller = new AbortController()
    const result = Promise.resolve()
      .then(() => controller.signal.aborted ? undefined : load(controller))
      .then((value) => {
        if (!value || controller.signal.aborted) return
        this.keep(key, value, this.selected !== key)
        return value
      })
      .catch(() => undefined)
    this.background = { key, controller, result }
    try {
      await result
      // A higher-priority job canceled this read. Stop the entire batch.
      return !controller.signal.aborted
    } finally {
      this.background = undefined
      controller.abort()
    }
  }

  // A RAW request belongs to navigation only until an explicit caller joins.
  // Keep one replaceable slot even when the decoder takes time to drain.
  focus(key: string, load: (signal?: AbortSignal) => Promise<T>, current: () => boolean, abortable = false) {
    this.select(key)
    if (this.ready.has(key)) return this.get(key, load)
    const pending = this.pending.get(key)
    if (pending) return pending
    const read = async () => {
      if (!current()) return
      if (this.background?.key === key) {
        const value = await this.background.result
        if (value || !current() || this.selected !== key) return value
      }
      if (!abortable || this.pending.has(key)) return this.get(key, load)
      const owner = this.exclusive = { key, controller: new AbortController() }
      try {
        return await this.get(key, () => load(owner.controller.signal), true)
      } catch (error) {
        if (!owner.controller.signal.aborted) throw error
      } finally {
        if (this.exclusive === owner) this.exclusive = undefined
      }
    }
    // One replaceable waiting slot; a long decode must not retain hundreds
    // of obsolete edit snapshots and callbacks when holding an arrow key.
    return new Promise<T | undefined>((resolve, reject) => {
      const run = () => {
        this.running = true
        read().finally(() => {
          this.running = false
          const next = this.queued
          this.queued = undefined
          next?.run()
        }).then(resolve, reject)
      }
      if (!this.running) run()
      else {
        this.queued?.skip()
        this.queued = { run, skip: () => resolve(undefined) }
      }
    })
  }

  get(key: string, load: () => Promise<T>, navigation = false): Promise<T> {
    if (!navigation && this.exclusive?.key === key) this.exclusive = undefined
    const hit = this.touch(key)
    if (hit) return Promise.resolve(hit)
    const active = this.pending.get(key)
    if (active) return active
    const warm = this.background?.key === key && !this.background.controller.signal.aborted
      ? this.background.result
      : undefined
    if (!warm) this.cancelPreload()
    const work = Promise.resolve(warm)
      .then((value) => value ?? load())
      .then((value) => {
        if (this.pending.get(key) === work) this.keep(key, value)
        return value
      })
      .finally(() => {
        if (this.pending.get(key) === work) this.pending.delete(key)
      })
    this.pending.set(key, work)
    return work
  }
}
