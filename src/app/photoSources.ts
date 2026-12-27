// Preview requests include both RAW decode controls. Analysis and rendering
// can request the same bitmap while its first decode is still live.
// Keep only immutable, unedited preview canvases, never full-size export data.
export class PhotoSources<T extends { width: number; height: number }> {
  private ready = new Map<string, T>()
  private pending = new Map<string, Promise<T>>()
  private foreground = Promise.resolve()
  private budget: number
  constructor(budget: number) {
    this.budget = budget
  }
  // An in-flight full RAW decode may take seconds. While browsing, let
  // only the still-visible request start next. Cached frames remain instant,
  // and explicit analysis/export work keeps its own lifetime.
  focus(key: string, load: () => Promise<T>, current: () => boolean) {
    if (this.ready.has(key) || this.pending.has(key)) return this.get(key, load)
    const job = this.foreground.then(() => current() ? this.get(key, load) : undefined)
    this.foreground = job.then(() => undefined, () => undefined)
    return job
  }
  get(key: string, load: () => Promise<T>): Promise<T> {
    const hit = this.ready.get(key)
    if (hit) {
      this.ready.delete(key)
      this.ready.set(key, hit)
      return Promise.resolve(hit)
    }
    const active = this.pending.get(key)
    if (active) return active
    const work = Promise.resolve()
      .then(load)
      .then((value) => {
        if (!this.budget || value.width * value.height * 4 > this.budget) return value
        this.ready.set(key, value)
        let bytes = 0,
          count = 0
        for (const [id, canvas] of [...this.ready].reverse()) {
          const size = canvas.width * canvas.height * 4
          if (bytes + size > this.budget || count >= 32) this.ready.delete(id)
          else {
            bytes += size
            count++
          }
        }
        return value
      })
      .finally(() => this.pending.delete(key))
    this.pending.set(key, work)
    return work
  }
}
