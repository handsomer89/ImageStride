// Existing portrait parameters refer to display RGB in the range 0…255.
// A high-precision face crop uses the same units with fractional channels.
// Only the legacy canvas path quantizes assignments to a byte.
export type FloatCrop = { width: number; height: number; data: Float32Array }
export type PortraitImage = ImageData | FloatCrop
export type PortraitData = PortraitImage['data']

export function copyPortrait(input: PortraitImage): PortraitImage {
  const { data, width, height } = input
  if (data instanceof Float32Array) return { width, height, data: data.slice() }
  const copy = new ImageData(width, height)
  copy.data.set(data)
  return copy
}

export function precisionAmount(data: PortraitData, value: number) {
  return data instanceof Float32Array ? value : Math.round(value)
}
