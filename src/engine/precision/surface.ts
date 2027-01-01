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
  scale: 1 | 2
  transfer?: 'srgb'
  protect?: boolean
}

// A fixture or a decoder with one reserved stop needs a
// shoulder. Native highlight recovery requests the shoulder at unity scale.
export function needsShoulder(input: LinearSurface) {
  return input.scale === 2 || input.protect === true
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
    frame.blackLevel !== 0 || frame.whiteLevel !== 65535 || 'scale' in frame ||
    frame.colorSpace !== 'linear-srgb' || frame.orientation !== 1 ||
    frame.channels !== 3 || frame.stride !== width * 6 ||
    !(data instanceof ArrayBuffer) || data.byteLength !== frame.stride * height ||
    !variant || ![0, 1, 2].includes(variant.fbdd) || typeof variant.recover !== 'boolean' ||
    (variant.decoder !== 'libraw-native' && variant.decoder !== 'libraw-wasm') ||
    typeof variant.version !== 'string' || !variant.version.trim()
  ) throw Error('RAW 线性数据与请求不符')
  let pixels = new Uint16Array(data)
  if (!littleEndian) {
    const bytes = new DataView(data)
    pixels = new Uint16Array(pixels.length)
    for (let i = 0; i < pixels.length; i++) pixels[i] = bytes.getUint16(2 * i, true)
  }
  // Both decoders use no_auto_bright=1 and bright=1. Applying the ordinary
  // PNG decoder's -1 EV compensation here would double the user's exposure.
  return { width, height, data: pixels, scale: 1, protect: variant.recover }
}

export function checkSurface(input: LinearSurface) {
  const { width, height, scale, transfer, data } = input
  checkDimensions(width, height)
  if (
    !(data instanceof Uint16Array) || data.length !== width * height * 3 ||
    (scale !== 1 && scale !== 2) ||
    (input.protect !== undefined && typeof input.protect !== 'boolean') ||
    (transfer !== undefined && (transfer !== 'srgb' || needsShoulder(input)))
  ) throw Error('高精度像素格式无效')
}
