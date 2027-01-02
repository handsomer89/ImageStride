import { noiseParams, sharpParams, type DevelopSettings } from '../develop/settings.ts'
import { detailEdge, detailWasm } from './detailSimd.generated.ts'

type Kernel = {
  memory: WebAssembly.Memory
  buffer(): number
  noise(...args: number[]): number
  micro(...args: number[]): number
}

export type DetailTile = {
  a: Float32Array
  b: Float32Array
  run?(stage: 'noise' | 'micro', w: number, h: number, v: DevelopSettings, reverse?: boolean): boolean
}

// Only the code survives development. Each instance owns both temporary
// tiles for the same lifetime as the existing serial or worker scratch.
let compiled: WebAssembly.Module | null | undefined

export function detailTile(width: number, height: number, accelerate: boolean): DetailTile {
  // A small first tile rarely repays a full Wasm arena and cold compilation.
  const capacity = width * height * 4
  if (accelerate && compiled !== null && width <= detailEdge && height <= detailEdge && width * height >= 512 ** 2) {
    try {
      compiled ??= new WebAssembly.Module(Uint8Array.from(atob(detailWasm), c => c.charCodeAt(0)))
      const m = new WebAssembly.Instance(compiled).exports as unknown as Kernel
      const size = detailEdge * detailEdge * 4
      const a = new Float32Array(m.memory.buffer, m.buffer(), size)
      const b = new Float32Array(m.memory.buffer, a.byteOffset + a.byteLength, size)
      return {
        a, b,
        run(stage, w, h, v, reverse = false) {
          if (!compiled) return false
          try {
            if (stage === 'noise') {
              const p = noiseParams(v)
              return !!m.noise(w, h, p.luma, p.chroma, p.invY, p.invC, p.contrast, p.step, p.smooth)
            }
            if (v.brightDetail) return false
            const p = sharpParams(v)
            return !!m.micro(w, h, +reverse, p.gain, p.detail, p.mask, p.radius2, p.radius3,
              p.radiusScale, p.texture, p.clarity, p.dehaze)
          } catch {
            // Only the destination can have partial writes. Recompute from the untouched source.
            compiled = null
            return false
          }
        },
      }
    } catch {
      // No SIMD, blocked compilation or unavailable scratch memory.
      compiled = null
    }
  }
  return { a: new Float32Array(capacity), b: new Float32Array(capacity) }
}
