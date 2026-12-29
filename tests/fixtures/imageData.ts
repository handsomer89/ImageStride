// Each Node test file runs in its own process. Pixel-only suites need just
// the width/height constructor and a fresh, zero-filled RGBA8 buffer.
export function installImageData() {
  class Frame {
    width: number
    height: number
    data: Uint8ClampedArray
    constructor(width: number, height: number) {
      this.width = width
      this.height = height
      this.data = new Uint8ClampedArray(width * height * 4)
    }
  }
  Object.assign(globalThis, { ImageData: Frame })
}
