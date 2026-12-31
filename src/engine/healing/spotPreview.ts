// On a straight append, only the little patch differs between two immutable
// previews. A weak link never pins the preceding canvas or an undo chain.
type Update = { from: WeakRef<HTMLCanvasElement>; patch: ImageData; x: number; y: number }
const updates = new WeakMap<HTMLCanvasElement, Update>()

export function appendSpot(from: HTMLCanvasElement, patch: ImageData, x: number, y: number) {
  const canvas = document.createElement('canvas')
  canvas.width = from.width
  canvas.height = from.height
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(from, 0, 0)
  ctx.putImageData(patch, x, y)
  updates.set(canvas, { from: new WeakRef(from), patch, x, y })
  return canvas
}

export function paintSpot(canvas: HTMLCanvasElement, image: HTMLCanvasElement, previous: HTMLCanvasElement) {
  const next = updates.get(image)
  if (next?.from.deref() !== previous || canvas.width !== image.width || canvas.height !== image.height) return false
  canvas.getContext('2d')!.putImageData(next.patch, next.x, next.y)
  return true
}
