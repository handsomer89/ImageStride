// Preview requests include both RAW decode controls. A hover and an immediate
// application may need the same bitmap while its first decode is still live.
// Keep only immutable, unedited preview canvases, never full-size export data.
export class PhotoSources<T extends { width: number; height: number }> {
  private ready = new Map<string, T>()
  private pending = new Map<string, Promise<T>>()
  private budget: number
  constructor(budget: number) {
    this.budget = budget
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
