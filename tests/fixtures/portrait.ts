import type { Point } from '../../src/engine/portrait/types.ts'
import { installImageData } from './imageData.ts'

installImageData()

// Geometry only. The tests do not read any photos or model files.
export function mesh(offset = 0) {
  const p: Point[] = Array.from({ length: 478 }, () => ({ x: 0.5 + offset / 256, y: 0.5 }))
  function at(index: number, x: number, y: number) {
    p[index] = { x: (x + offset) / 256, y: y / 256 }
  }
  function ring(indices: number[], cx: number, cy: number, rx: number, ry: number, start = -Math.PI) {
    for (const [i, id] of indices.entries()) {
      const t = start + (2 * Math.PI * i) / indices.length
      at(id, cx + rx * Math.cos(t), cy + ry * Math.sin(t))
    }
  }
  ring(
    [10, 338, 297, 284, 389, 454, 361, 397, 379, 400, 152, 176, 150, 172, 132, 234, 162, 54, 67, 109],
    128,
    128,
    94,
    112,
    -Math.PI / 2,
  )
  ring([33, 160, 159, 158, 133, 153, 145, 144], 88, 102, 21, 10)
  ring([263, 387, 386, 385, 362, 380, 374, 373], 168, 102, -21, 10)
  ring([70, 63, 105, 66, 107, 55, 65, 52, 53, 46], 88, 79, 25, 7)
  ring([300, 293, 334, 296, 336, 285, 295, 282, 283, 276], 168, 79, -25, 7)
  at(468, 88, 102)
  at(473, 168, 102)
  ring([469, 470, 471, 472], 88, 102, 8, 8)
  ring([474, 475, 476, 477], 168, 102, 8, 8)
  ring([61, 40, 37, 0, 267, 270, 291, 321, 314, 17, 84, 91], 128, 180, 36, 17)
  ring([78, 80, 13, 310, 308, 318, 14, 88], 128, 180, 23, 7)
  for (const [i, x, y] of [
    [98, 111, 145],
    [5, 128, 124],
    [327, 145, 145],
    [326, 142, 152],
    [2, 128, 155],
    [97, 114, 152],
    [1, 128, 142],
    [45, 123, 130],
    [48, 119, 139],
    [278, 137, 139],
    [275, 133, 130],
  ])
    at(i, x, y)
  return p
}

// Keep the distinct contour and feature coordinates used by skin colour and frequency tests.
export function skinMesh(dx = 0): Point[] {
  const points = Array.from({ length: 478 }, () => ({ x: (128 + dx) / 256, y: 0.5 }))
  function ring(indices: number[], x: number, y: number, rx: number, ry: number, start = -Math.PI) {
    indices.forEach((id, i) => {
      const t = start + (2 * Math.PI * i) / indices.length
      points[id] = { x: (x + dx + rx * Math.cos(t)) / 256, y: (y + ry * Math.sin(t)) / 256 }
    })
  }
  ring(
    [10, 338, 297, 284, 389, 454, 361, 397, 379, 400, 152, 176, 150, 172, 132, 234, 162, 54, 67, 109],
    128,
    128,
    98,
    115,
    -Math.PI / 2,
  )
  ring([33, 160, 159, 158, 133, 153, 145, 144], 88, 102, 21, 9)
  ring([263, 387, 386, 385, 362, 380, 374, 373], 168, 102, 21, 9)
  ring([70, 63, 105, 66, 107, 55, 65, 52, 53, 46], 88, 80, 25, 6)
  ring([300, 293, 334, 296, 336, 285, 295, 282, 283, 276], 168, 80, 25, 6)
  ring([61, 40, 37, 0, 267, 270, 291, 321, 314, 17, 84, 91], 128, 181, 34, 14)
  ring([78, 80, 13, 310, 308, 318, 14, 88], 128, 181, 22, 7)
  ring([98, 5, 327, 326, 2, 97], 128, 143, 19, 10)
  points[6].y = 100 / 256
  return points
}

export const pixel = (image: ImageData, x: number, y: number) => {
  const i = 4 * (y * image.width + x)
  return Array.from(image.data.subarray(i, i + 4))
}
export function paint(image: ImageData, x: number, y: number, rgb: number[], w = 1, h = 1) {
  for (let v = 0; v < h; v++)
    for (let u = 0; u < w; u++) image.data.set(rgb, 4 * ((v + y) * image.width + x + u))
}
export function tile() {
  const image = new ImageData(256, 256)
  paint(image, 0, 0, [198, 148, 121, 255], 256, 256)
  return image
}
