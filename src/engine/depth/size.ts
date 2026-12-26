export function depthSize(width: number, height: number) {
  if (![width, height].every((n) => Number.isSafeInteger(n) && n > 0)) throw Error('图片尺寸无效')
  const scale = 518 / Math.max(width, height)
  const size = (value: number) => Math.max(56, Math.min(518, Math.round((value * scale) / 14) * 14))
  return { width: size(width), height: size(height) }
}
