import { effectStep, sampleInterval } from '../previewMemory.ts'
import type { PrecisionBackend } from './pipeline.ts'

export const tileEdge = 1536
// Packed source, high plane, residual, shared skin/output and readback. Reserve the
// bounded tables, axes and alignment too. This is an admission estimate
// against ImageStride's allowance, not a measurement of free VRAM.
export function tileBytes(width: number, height: number) {
  return Math.min(tileEdge, width) * Math.min(tileEdge, height) * 40 + 2 * 1024 ** 2
}

// One configured RGBA surface, its presentation/exchange buffers and an
// in-flight packed upload. Do not keep a second resident source image.
export function presentationBytes(width: number, height: number) {
  return width * height * (3 * 4 + 6)
}

export type GpuBlock = 'memory' | 'device' | 'unavailable'
export type GpuLease = {
  bytes: number
  probe: boolean
  revoke?: () => void
  release: () => void
  result: (backend: PrecisionBackend) => void
}

// One editor, including its one-shot inspection/export workers. A preview
// keeps its tile reservation while warm. Outputs return theirs after grading.
// Only a real render can probe recovery. No timer creates devices in the idle UI.
export class GpuBudget {
  private limit?: number
  private leases = new Set<GpuLease>()
  private need = 0
  private since?: number
  private failed?: GpuBlock
  private retry = 0
  private delay = sampleInterval
  private probe?: GpuLease
  preview?: (effects: number | undefined) => void

  private free(preview = false) {
    let bytes = this.limit ?? Infinity
    for (const lease of this.leases) if (!preview || lease.revoke) bytes -= lease.bytes
    return bytes
  }
  allowance() {
    return this.limit === undefined ? undefined : Math.max(0, this.free(true))
  }
  private refresh() {
    if (this.need) {
      if (this.free() >= this.need + effectStep) this.since ??= performance.now()
      else this.since = undefined
    }
    this.preview?.(this.allowance())
  }
  update(limit?: number) {
    if (limit === this.limit) return
    this.limit = limit
    // Shed optional presentation first. Revoke the newest reservation
    // only when the remaining tile sets themselves no longer fit.
    for (const lease of [...this.leases].reverse()) {
      if (this.free() >= 0) break
      this.leases.delete(lease)
      if (lease === this.probe) this.probe = undefined
      this.need = lease.bytes
      lease.revoke?.()
    }
    this.refresh()
  }
  tighten(limit?: number) {
    if (limit !== undefined && limit < (this.limit ?? Infinity)) this.update(limit)
  }
  blocked(bytes: number): GpuBlock | undefined {
    if ((this.limit ?? Infinity) < bytes || this.free() < bytes) return 'memory'
    if (this.probe) return this.failed ?? 'memory'
    if (this.need && (this.free() < bytes + effectStep || this.since === undefined ||
      performance.now() - this.since < sampleInterval)) return 'memory'
    if (this.failed && performance.now() < this.retry) return this.failed
  }
  request(bytes: number, revoke?: () => void): GpuLease | GpuBlock {
    if (!this.probe && (this.need || (this.limit ?? Infinity) < bytes)) {
      this.need = bytes
      this.refresh()
    }
    const reason = this.blocked(bytes)
    if (reason) return reason
    const lease: GpuLease = {
      bytes, revoke, probe: !!(this.need || this.failed),
      release: () => {
        if (!this.leases.delete(lease)) return
        if (this.probe === lease) this.probe = undefined
        this.refresh()
      },
      result: backend => {
        if (this.limit === undefined || !this.leases.has(lease)) return
        if (this.probe === lease) {
          this.probe = undefined
          lease.probe = false
          if (backend.kind === 'webgpu') {
            this.need = 0
            this.failed = undefined
            this.delay = sampleInterval
          }
        }
        if (backend.kind === 'cpu' && (backend.reason === 'device' || backend.reason === 'unavailable')) {
          this.failed = backend.reason
          this.retry = performance.now() + this.delay
          this.delay = Math.min(16 * sampleInterval, this.delay * 2)
        }
      },
    }
    if (lease.probe) this.probe = lease
    this.leases.add(lease)
    if (revoke) this.refresh()
    return lease
  }
}
