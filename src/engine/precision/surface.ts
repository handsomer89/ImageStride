import { maxLinearBytes } from '../../../desktop/raw/linear-limit.mjs'

// Little-endian is a wire property. Consumers use native, aligned Uint16Array
// views. Never infer transfer, white point, orientation or range from pixels.
import type { RawLinearFrame } from '../rawLinear.ts'
export type { RawLinearFrame } from '../rawLinear.ts'
export type SrgbFrame = { width: number; height: number; data: ArrayBuffer; transfer: 'srgb' }
export type PrecisionSource = RawLinearFrame | SrgbFrame
export const littleEndian = new Uint8Array(Uint16Array.of(1).buffer)[0] === 1
export function fromPrecisionSource(frame: PrecisionSource): LinearSurface {
  if (frame.transfer !== 'srgb') return fromRawFrame(frame)
  if (!(frame.data instanceof ArrayBuffer)) throw Error('高精度像素格式无效')
  const result: LinearSurface = { width: frame.width, height: frame.height,
    data: new Uint16Array(frame.data), scale: 1, transfer: 'srgb' }
  checkSurface(result)
  return result
}
export type Rgb16 = { width: number; height: number; data: Uint16Array }
// RAW values represent input * scale / 65535 in linear sRGB (D65).
// Keep sRGB codes intact until conversion into the FP32 tile.
export type LinearSurface = Rgb16 & {
  domain?: import('../nativeWindow.ts').Domain
  scale: number
  transfer?: 'srgb'
}

function validScale(scale: number) {
  return Number.isFinite(scale) && scale >= 1 && scale <= 65535
}

export function checkDimensions(width: number, height: number) {
  if (
    !Number.isInteger(width) || !Number.isInteger(height) ||
    width < 1 || height < 1 || width > 65535 || height > 65535 ||
    width * height * 6 > maxLinearBytes
  ) throw Error('高精度上限为 RGB16 576 MiB、单边 65535 像素，请使用普通导出')
}

export function fromRawFrame(frame: RawLinearFrame): LinearSurface {
  const { width, height, data, variant } = frame
  checkDimensions(width, height)
  if (
    frame.format !== 'rgb16' || frame.byteOrder !== 'le' || frame.transfer !== 'linear' ||
    frame.blackLevel !== 0 || frame.whiteLevel !== 65535 || !validScale(frame.scale) ||
    frame.colorSpace !== 'linear-srgb' || frame.orientation !== 1 ||
    frame.channels !== 3 || frame.stride !== width * 6 ||
    !(data instanceof ArrayBuffer) || data.byteLength !== frame.stride * height ||
    !variant ||
    (variant.decoder !== 'libraw-native' && variant.decoder !== 'libraw-wasm') ||
    typeof variant.version !== 'string' || !variant.version.trim()
  ) throw Error('RAW 线性数据与请求不符')
  let pixels = new Uint16Array(data)
  if (!littleEndian) {
    const bytes = new DataView(data)
    pixels = new Uint16Array(pixels.length)
    for (let i = 0; i < pixels.length; i++) pixels[i] = bytes.getUint16(2 * i, true)
  }
  return { width, height, data: pixels, scale: frame.scale }
}

export function checkSurface(input: LinearSurface) {
  const { width, height, scale, transfer, data } = input
  checkDimensions(width, height)
  if (
    !(data instanceof Uint16Array) || data.length !== width * height * 3 ||
    !validScale(scale) || (transfer !== undefined && (transfer !== 'srgb' || scale !== 1))
  ) throw Error('高精度像素格式无效')
}
