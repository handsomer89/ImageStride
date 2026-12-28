// Node 24. Optional public sRGB PNG input. No files are written or downloaded.
// node --experimental-strip-types tests/desktop/luma-bench.mjs [astronaut.png]
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PNG } from 'pngjs'
import { blank } from '../../src/core/model.ts'
import { renderCpu } from '../../src/engine/precision/cpu.ts'
import { floatCurve } from '../../src/engine/curves.ts'
import { colorPipeline } from '../../src/engine/precision/color.ts'
import { lookup } from '../../src/engine/srgb.ts'

const s = [[0, 0], [64, 45], [128, 128], [192, 211], [255, 255]]
const warm = { red: [[0, 0], [128, 142], [255, 255]], blue: [[0, 0], [128, 116], [255, 255]] }
const tone = floatCurve(s)
const linear = v => v <= 0.04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4
const encode = x => x <= .0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - .055
const y = ([r, g, b]) => .2126 * r + .7152 * g + .0722 * b
const target = rgb => {
  const index = encode(y(rgb)) * 65535
  const k = Math.min(65534, Math.floor(index))
  return linear((tone[k] + (tone[k+1] - tone[k]) * (index - k)) / 255)
}
const clamp = x => Math.min(1, Math.max(0, x))
const surface = (width, height, data) => ({ width, height, data, transfer: 'srgb', scale: 1 })
const render = (src, curves) => renderCpu(src, { ...blank(), curves }, 0).data
const pixel = (data, i) => [linear(data[i] / 65535), linear(data[i+1] / 65535), linear(data[i+2] / 65535)]

// Independent OKLab polar coordinates. C/L is invariant under linear RGB
// scaling. Ignore near-neutrals when measuring hue, whose angle is ill-defined.
function polar([r, g, b]) {
  const l = Math.cbrt(.4122214708*r + .5363325363*g + .0514459929*b)
  const m = Math.cbrt(.2119034982*r + .6806995451*g + .1073969566*b)
  const s = Math.cbrt(.0883024619*r + .2817188376*g + .6299787005*b)
  const L = .2104542553*l + .793617785*m - .0040720468*s
  const a = 1.9779984951*l - 2.428592205*m + .4505937099*s
  const z = .0259040371*l + .7827717662*m - .808675766*s
  const C = Math.hypot(a, z)
  return { C, sat: L > 0 ? C/L : 0, hue: Math.atan2(z, a)*180/Math.PI }
}
function compare(label, src, out, otherOrder) {
  const dh = [], ds = []
  let error = 0, outside = 0, newlyAtPeak = 0
  for (let i = 0; i < src.length; i+=3) {
    const before = pixel(src, i)
    const expected = target(before)
    const result = out ? pixel(out, i) : before.map(v => y(before) ? v * expected / y(before) : 0)
    if (result.some(v => v > 1 + 1e-9)) outside++
    const after = result.map(clamp)
    error += Math.abs(expected - y(after))
    if (Math.max(...after) === 1 && Math.max(...before) < 1) newlyAtPeak++
    const a = polar(before), b = polar(after)
    if (Math.min(a.C, b.C) < .02) continue
    if (otherOrder && polar(pixel(otherOrder, i)).C < .02) continue
    const delta = Math.abs(b.hue - a.hue)
    dh.push(Math.min(delta, 360 - delta))
    ds.push(Math.abs(b.sat - a.sat))
  }
  const stats = list => {
    list.sort((a, b) => a - b)
    if (!list.length) return []
    return [.5, .95, .99].map(f => +list[Math.floor(f * list.length)].toFixed(6))
  }
  console.log(label, JSON.stringify({ colour: dh.length, outside, newlyAtPeak, hue: stats(dh), saturation: stats(ds),
    meanYError: +(error * 3 / src.length).toFixed(7) }))
}
function report(src) {
  const luma = render(src, { luma: s })
  compare('RGB', src.data, render(src, { rgb: s }))
  compare('ratio + clip', src.data)
  compare('Luma', src.data, luma)
  const base = render(src, warm)
  // Evaluate the alternative without introducing a second 16-bit rounding.
  // Use the same non-neutral sample subset for both orders.
  const first = new Uint16Array(src.data.length)
  const apply = colorPipeline(src, { ...blank(), curves: { luma: s } }, src.width, src.height)
  const rgb = new Float32Array(3)
  const red = floatCurve(warm.red), blue = floatCurve(warm.blue)
  for (let i=0; i < first.length; i+=3) {
    apply(i, rgb, 0, 0, 0)
    first[i] = Math.round(lookup(red, rgb[0]*257) * 257)
    first[i+1] = Math.round(rgb[1] * 257)
    first[i+2] = Math.round(lookup(blue, rgb[2]*257) * 257)
  }
  const last = render(src, { ...warm, luma: s })
  compare('Luma first', base, first, last)
  compare('Luma last', base, last, first)
}
const cube = Uint16Array.from({ length: 33**3 * 3 }, (_, i) =>
  Math.round(Math.floor(i / 3 / (33 ** (i % 3))) % 33 * 65535 / 32))
console.log('33³ sRGB')
report(surface(1089, 33, cube))
if (process.argv[2]) {
  const { width, height, data } = PNG.sync.read(await readFile(process.argv[2]))
  console.log('PNG', width, height)
  report(surface(width, height, Uint16Array.from({ length: width * height * 3 },
    (_, i) => data[i + Math.floor(i / 3)] * 257)))
}
for (const [w,h] of [[512,342], [1920,1080]]) {
  const input = surface(w,h,Uint16Array.from({ length: w*h*3 }, (_, i) => (i*11587) & 65535))
  const cases = { original: undefined, rgb: { rgb: s }, luma: { luma: s }, mixed: { ...warm, luma: s } }
  const samples = {}
  for (let n=0; n<=6; n++) {
    const entries = Object.entries(cases)
    for (const [label, curves] of n%2 ? entries.reverse() : entries) {
      const start = performance.now()
      const result = render(input, curves)
      const ms = performance.now() - start
      assert.ok(result[22])
      if (n > 1) (samples[label] ??= []).push(ms)
    }
  }
  console.log('CPU ms', w, h, Object.fromEntries(Object.entries(samples).map(([label,list]) =>
    [label, +list.sort((a,b) => a-b)[2].toFixed(2)])))
}
