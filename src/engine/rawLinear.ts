// Desktop RAW input, before the editor's exposure and display transform.
// See docs/native-raw.md. A transferred frame has exactly one buffer owner.
export interface RawLinearFrame {
  width: number
  height: number
  stride: number
  format: 'rgb16'
  channels: 3
  byteOrder: 'le'
  data: ArrayBuffer
  colorSpace: 'linear-srgb'
  transfer: 'linear'
  blackLevel: 0
  whiteLevel: 65535
  orientation: 1
  variant: {
    decoder: 'libraw-native' | 'libraw-wasm'
    version: string
    fbdd: 0 | 1 | 2
    recover: boolean
  }
}
