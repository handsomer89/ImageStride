// Isolated CPU function timing. Both modes use the same original pixels,
// dimensions, edits and formulas. Pixel equality is checked outside timing.
import { performance } from 'node:perf_hooks'
import assert from 'node:assert/strict'
import { blank, type Edit } from '../../src/core/model.ts'
import { liquify, previewLiquify, type Warp } from '../../src/engine/liquify.ts'
import { renderCpu, type ManualWarpCache } from '../../src/engine/precision/cpu.ts'
import { installImageData } from '../fixtures/imageData.ts'
installImageData()

function run(width: number, height: number, old: number, depth: 8 | 16, frames: number) {
  const rgba = new ImageData(width, height)
  const rgb = new Uint16Array(width * height * 3)
  for (let y = 0, p = 0; y < height; y++) for (let x = 0; x < width; x++, p++) {
    for (let c = 0; c < 3; c++) {
      const v = ((x * 179 + y * 257 + (x ^ y) * 341) * (c + 1)) & 65535
      rgb[p * 3 + c] = v
      rgba.data[p * 4 + c] = v / 257
    }
    rgba.data[p * 4 + 3] = x < width / 4 ? y & 255 : 255
  }
  const source = { width, height, scale: 1 as const, transfer: 'srgb' as const, data: rgb }
  const manual: ManualWarpCache = { limit: 192 * 1024 ** 2 }
  const previous = previewLiquify()
  const history: Warp[] = []
  let seed = 131
  const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32)
  for (let i = 0; i < old; i++)
    history.push({ x: .12 + rnd() * .76, y: .12 + rnd() * .76, r: .035, dx: .009, dy: .007 })
  const edit = blank()
  edit.values.exposure = .22
  const wall: number[][] = [[], []], cpu: number[][] = [[], []], initial = [0, 0]
  const render = (mode: number, current: Edit) => depth === 8 ?
    (mode ? previous.render(rgba, current.warps) : liquify(rgba, current.warps)).data :
    renderCpu(source, current, 0, 64, undefined, mode ? manual : undefined).data
  for (let n = 0; n <= frames; n++) {
    history.push({ x: .38 + n * .012, y: .46 + n * .002, r: .035, dx: .008, dy: .004 })
    const current = { ...edit, warps: history.slice() }
    const results: (Uint8ClampedArray | Uint16Array)[] = []
    for (const mode of n % 2 ? [1, 0] : [0, 1]) {
      const before = process.cpuUsage(), start = performance.now()
      results[mode] = render(mode, current)
      const elapsed = performance.now() - start
      const usage = process.cpuUsage(before)
      if (n) {
        wall[mode].push(elapsed)
        cpu[mode].push((usage.user + usage.system) / 1000)
      } else initial[mode] = elapsed
    }
    assert.ok(Buffer.from(results[0].buffer).equals(Buffer.from(results[1].buffer)), 'same full image at frame ' + n)
  }
  const stats = (samples: number[][]) => samples.map(values => {
    const sorted = [...values].sort((a,b) => a-b)
    return { p50: sorted[Math.ceil(sorted.length*.5) - 1], p95: sorted[Math.ceil(sorted.length*.95) - 1], values }
  })
  const retained = manual.entry ? manual.entry.base.byteLength + manual.entry.image.data.byteLength : previous.bytes
  assert.equal(retained, width * height * (depth === 8 ? 4 : 12))
  manual.entry = undefined
  previous.clear()
  return { width, height, old, depth, frames, initial, retained, wall: stats(wall), cpu: stats(cpu), equal: frames + 1 }
}

const quick = process.argv.includes('--quick')
const frames = quick ? 4 : 8
for (const depth of [8, 16] as const)
  for (const [w, h] of quick ? [[769, 517]] : [[1920,1080], [3840,2160]])
    for (const old of quick ? [0, 32] : [0, 8, 32, 96]) console.log(JSON.stringify(run(w, h, old, depth, frames)))
