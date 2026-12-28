// Shared sRGB transfer tables. No allocation until a linear-light operation
// is active. Display values use the editor’s 0…255 coordinate system.
const f = Math.fround
export let inverse: Float32Array, display: Float32Array
export function prepareTransfer() {
  if (inverse) return
  inverse = new Float32Array(65536)
  display = new Float32Array(65536)
  for (let i = 0; i < 65536; i++) {
    const v = i / 65535
    inverse[i] = v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
    display[i] = 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)
  }
}
export function lookup(table: Float32Array, i: number) {
  const left = Math.min(65534, Math.floor(i))
  return f(table[left] + (table[left + 1] - table[left]) * (i - left))
}
export const fromDisplay = (v: number) => lookup(inverse, v * 257)
export const toDisplay = (v: number) => lookup(display, Math.min(65535, v * 65535))
