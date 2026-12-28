// Little-endian is a wire property. Consumers use native, aligned Uint16Array
// views. Never infer transfer, white point, orientation or range from pixels.
export type RawLinearFrame = {
  width: number
  height: number
  channels: 3
  stride: number
  format: 'rgb16le'
  colorSpace: 'linear-srgb'
  orientation: 1
  variant: { fbdd: number; recover: boolean }
  scale: 1 | 2
  data: ArrayBuffer
}
export type Rgb16 = { width: number; height: number; data: Uint16Array }
// RAW values represent input * scale / 65535 in linear sRGB (D65).
// Keep non-linear PNG codes losslessly until conversion into the FP32 tile.
export type LinearSurface = Rgb16 & { scale: 1 | 2; transfer?: 'srgb' }

export function checkDimensions(width: number, height: number) {
  if (
    !Number.isInteger(width) || !Number.isInteger(height) ||
    width < 1 || height < 1 || width > 65535 || height > 65535 ||
    width * height > 96_000_000
  ) throw Error('高精度处理超出尺寸限制，请使用普通导出')
}

export function fromRawFrame(frame: RawLinearFrame): LinearSurface {
  const { width, height, data, scale, variant } = frame
  checkDimensions(width, height)
  if (
    frame.format !== 'rgb16le' || frame.colorSpace !== 'linear-srgb' || frame.orientation !== 1 ||
    frame.channels !== 3 || frame.stride !== width * 6 ||
    !(data instanceof ArrayBuffer) || data.byteLength !== frame.stride * height ||
    !variant || ![0, 1, 2].includes(variant.fbdd) || typeof variant.recover !== 'boolean' ||
    scale !== (variant.recover ? 2 : 1)
  ) throw Error('RAW 线性数据与请求不符')
  let pixels = new Uint16Array(data)
  if (new Uint8Array(Uint16Array.of(1).buffer)[0] !== 1) {
    const bytes = new DataView(data)
    pixels = new Uint16Array(pixels.length)
    for (let i = 0; i < pixels.length; i++) pixels[i] = bytes.getUint16(2 * i, true)
  }
  return { width, height, data: pixels, scale }
}

export function checkSurface(input: LinearSurface) {
  const { width, height, scale, transfer, data } = input
  checkDimensions(width, height)
  if (
    !(data instanceof Uint16Array) || data.length !== width * height * 3 ||
    (scale !== 1 && scale !== 2) ||
    (transfer !== undefined && (transfer !== 'srgb' || scale !== 1))
  ) throw Error('高精度像素格式无效')
}
