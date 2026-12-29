// Only the repository demo images and deterministic derivatives are used
// for published comparisons. Camera fixtures stay in isolated task folders.
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { root } from './session.mjs'
import assert from 'node:assert/strict'

export function differences(reference, image) {
  assert.deepEqual([reference.width, reference.height], [image.width, image.height])
  let changedPixels = 0,
    squared = 0,
    absoluteRGB = 0,
    peakRGB = 0
  for (let i = 0; i < image.data.length; i += 4) {
    let change = 0
    for (let k = i; k < i + 3; k++) {
      const delta = reference.data[k] - image.data[k]
      change += Math.abs(delta)
      squared += delta * delta
    }
    absoluteRGB += change
    if (change) changedPixels++
    peakRGB = Math.max(peakRGB, change)
  }
  const psnr = 10 * Math.log10((255 * 255 * 3 * image.width * image.height) / squared)
  return { changedPixels, absoluteRGB, peakRGB, psnr: +psnr.toFixed(3) }
}

export async function writeComparison(dir, metrics) {
  await writeFile(join(dir, 'metrics.json'), JSON.stringify(metrics, null, 2))
  execFileSync(process.execPath, [join(root, 'tests/desktop/compare-report.mjs'), dir], { stdio: 'inherit' })
}

export async function report(dir, source, variants, labels, note, focus = { x: 0.6, y: 0.48 }) {
  const metrics = { focus, note }
  const pixels = new Set()
  for (const [index, name] of ['classic', 'neural', 'hybrid'].entries()) {
    const score = differences(source, variants[index])
    assert.ok(score.changedPixels > 0)
    metrics[name] = { ...score, label: labels[index] }
    pixels.add(score.absoluteRGB)
  }
  assert.equal(pixels.size, 3, 'three modes should produce distinct results')
  await writeComparison(dir, metrics)
  console.log(labels.map((s, i) => [s, metrics[['classic', 'neural', 'hybrid'][i]].changedPixels]))
}
