import type { Rgb16 } from './surface.ts'

// The legacy filters use display RGB units. Do not truncate them to a byte
// before spatial measurements, colour gates or the final masked blend.
export const level = (value: number) => Math.fround(value * (1 / 257))
export const code = (value: number) => Math.max(0, Math.min(65535, Math.floor(Math.fround(value) * 257 + 0.5)))

// Write through a short ring of output rows. A spatial filter can still
// read the complete original halo when processing the next stripe.
export function delayedRows(image: Rgb16, first: number, last: number, block: number, halo: number) {
  const { width, data } = image
  const stride = width * 3
  const count = Math.min(block + halo, last - first)
  const output = new Uint16Array(count * stride)
  let pending = first
  const offset = (y: number) => ((y - first) % count) * stride
  return {
    output,
    offset,
    start(from: number, to: number) {
      for (let y = from; y < to; y++) output.set(data.subarray(y * stride, (y + 1) * stride), offset(y))
    },
    commit(to: number) {
      const end = to === last ? last : to - halo
      for (; pending < end; pending++) {
        const i = offset(pending)
        data.set(output.subarray(i, i + stride), pending * stride)
      }
    },
  }
}
