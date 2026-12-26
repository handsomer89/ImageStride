// Set IMAGESTRIDE_TEST_PIXCAKE to the export directory for summer.png.
// Run with node tests/desktop/frequency-compare.mjs [path/to/ImageStride.exe].
// The reference is supplied by the operator. Never open or automate PixCake.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { differences } from './effect-report.mjs'
import { expect, root, session, workspace } from './session.mjs'

const source = PNG.sync.read(await readFile(join(root, 'src/assets/summer.png')))
const { width, height } = source
assert.deepEqual([width, height], [1536, 1024])
const directory = process.env.IMAGESTRIDE_TEST_PIXCAKE
if (!directory) throw Error('请将 IMAGESTRIDE_TEST_PIXCAKE 设为内置夏日样片的像素蛋糕 PNG 导出目录。')
const file = join(await realpath(directory), 'pixcake-frequency.png')
const info = await lstat(file)
assert.ok(info.isFile() && info.size <= 32 * 1024 * 1024, '请使用常规 PNG 文件。')
const bytes = await readFile(file)
assert.equal(bytes.toString('hex', 0, 16), '89504e470d0a1a0a0000000d49484452')
assert.deepEqual(
  [bytes.readUInt32BE(16), bytes.readUInt32BE(20)],
  [width, height],
  '请按原尺寸导出夏日样片。',
)
const reference = PNG.sync.read(bytes)

// Coordinates are fixed before measuring. Plain cheek regions exclude the mole,
// facial contours and eyes. Measure the small dark mark separately.
const regions = {
  cheekLeft: [785, 404, 80, 32],
  cheekRight: [990, 371, 42, 44],
  forehead: [786, 238, 48, 29],
  chin: [919, 553, 60, 25],
  mole: [807, 447, 8, 7],
  iris: [833, 350, 12, 6],
  lips: [930, 509, 30, 10],
  hair: [614, 230, 66, 76],
  neck: [900, 629, 44, 15],
  sky: [42, 50, 180, 110],
  grass: [205, 740, 160, 155],
}
const textureRegions = ['cheekLeft', 'cheekRight', 'forehead', 'chin']
const round = (x) => +x.toFixed(4)
const yAt = (data, p) => (299 * data[p] + 587 * data[p + 1] + 114 * data[p + 2]) / 1000
function mean(data, x, y, radius) {
  let sum = 0
  for (let j = -radius; j <= radius; j++) {
    let row = 0
    for (let i = -radius; i <= radius; i++)
      row += (radius + 1 - Math.abs(i)) * yAt(data, 4 * ((y + j) * width + x + i))
    sum += (radius + 1 - Math.abs(j)) * row
  }
  return sum / (radius + 1) ** 4
}
function measure(image, [x, y, w, h], texture) {
  const { data } = image
  let changed = 0,
    peak = 0,
    absolute = 0,
    bias = 0,
    fine = 0,
    medium = 0,
    ref = 0
  for (let j = y; j < y + h; j++) {
    for (let i = x; i < x + w; i++) {
      const p = (j * width + i) * 4
      let change = 0
      for (let c = p; c < p + 3; c++) {
        const d = Math.abs(data[c] - source.data[c])
        change += d
        peak = Math.max(peak, d)
        ref += Math.abs(data[c] - reference.data[c])
      }
      if (change) changed++
      absolute += change
      const luma = yAt(data, p)
      bias += luma - yAt(source.data, p)
      if (texture) {
        const narrow = mean(data, i, j, 2)
        fine += (luma - narrow) ** 2
        medium += (narrow - mean(data, i, j, 8)) ** 2
      }
    }
  }
  const area = w * h
  return {
    changed,
    peak,
    meanAbsoluteRGB: round(absolute / (area * 3)),
    meanLumaChange: round(bias / area),
    meanAbsoluteVsPixCake: round(ref / (area * 3)),
    ...(texture && { fineRms: round(Math.sqrt(fine / area)), mediumRms: round(Math.sqrt(medium / area)) }),
  }
}
function analyse(image) {
  assert.deepEqual([image.width, image.height], [width, height])
  return Object.fromEntries(
    Object.entries(regions).map(([key, rect]) => [key, measure(image, rect, textureRegions.includes(key))]),
  )
}
function summarize(original, item) {
  const average = (read) =>
    round(textureRegions.reduce((sum, k) => sum + read(item[k], original[k]), 0) / textureRegions.length)
  return {
    fineChangePercent: average((m, o) => 100 * (m.fineRms / o.fineRms - 1)),
    mediumChangePercent: average((m, o) => 100 * (m.mediumRms / o.mediumRms - 1)),
    meanAbsoluteRGB: average((m) => m.meanAbsoluteRGB),
    meanAbsoluteVsPixCake: average((m) => m.meanAbsoluteVsPixCake),
    moleLumaChange: item.mole.meanLumaChange,
  }
}

const sample = analyse(reference)
for (const key of ['grass', 'sky'])
  assert.equal(
    sample[key].changed,
    0,
    '参考图背景不同，请确认使用内置 summer.png、原尺寸，且只开脸部高低频磨皮。',
  )
assert.ok(sample.cheekLeft.changed > 0 && sample.cheekRight.changed > 0, '参考图未检测到面部变化。')

const ctx = await workspace('frequency-compare', ['face'])
const { work } = ctx
await session(ctx, async ({ page, panel, canvas, numeric, savePng, btn, digest }) => {
  await expect(page.locator('.isv-meta')).toContainText('IMG_3023.JPG')
  await panel('人像')
  await expect(page.locator('.pt-status')).toContainText('1 张脸')
  await expect(btn('所有人')).toHaveAttribute('aria-pressed', 'true')
  async function exportVariant(name) {
    const preview = PNG.sync.read(
      Buffer.from(await canvas.evaluate((c) => c.toDataURL().split(',')[1]), 'base64'),
    )
    const result = await savePng(work, name)
    assert.ok(result.data.equals(preview.data), name + ' 原尺寸 PNG 与预览不一致')
    return result
  }
  const original = await exportVariant('original')
  assert.ok(source.data.equals(original.data), '内置样片和未编辑导出的 PNG 像素不一致。')
  await numeric('高低频磨皮', 60)
  const slider = (name) => page.getByRole('slider', { name, exact: true })
  for (const key of ['中性灰平整', '低频平整', '高频增强']) await expect(slider(key)).toHaveValue('0')
  const base = await exportVariant('neural')
  // Start from nonzero manual refinements so Undo can verify all three fields.
  await numeric('低频平整', 50)
  await numeric('高频增强', 10)
  const before = await digest()
  const preset = btn('保纹细调')
  async function checkPreset(active) {
    await expect(preset).toHaveAttribute('aria-pressed', String(active))
    await expect(slider('高低频磨皮')).toHaveValue(active ? '30' : '60')
    await expect(slider('低频平整')).toHaveValue(active ? '0' : '50')
    await expect(slider('高频增强')).toHaveValue(active ? '18' : '10')
    await expect(slider('中性灰平整')).toHaveValue('0')
  }
  await preset.click()
  await checkPreset(true)
  await expect.poll(digest).not.toBe(before)
  const tuned = await digest()
  await page.keyboard.press('Control+z')
  await checkPreset(false)
  await expect.poll(digest).toBe(before)
  await page.keyboard.press('Control+y')
  await checkPreset(true)
  await expect.poll(digest).toBe(tuned)
  const detailed = await exportVariant('hybrid')
  // The shared report names three generic slots classic, neural, hybrid.
  // Its on-screen captions describe the actual settings. Retain pixels only.
  await writeFile(join(work, 'classic.png'), PNG.sync.write(reference))
  const observations = {
    original: analyse(original),
    classic: sample,
    neural: analyse(base),
    hybrid: analyse(detailed),
  }
  for (const variant of ['neural', 'hybrid']) {
    for (const key of ['iris', 'lips', 'hair', 'neck', 'sky', 'grass'])
      assert.equal(observations[variant][key].changed, 0, variant + ' 误改了 ' + key)
    assert.ok(observations[variant].cheekLeft.changed > 0)
  }
  assert.ok(!base.data.equals(detailed.data))
  const summary = Object.fromEntries(
    Object.entries(observations).map(([name, items]) => [name, summarize(observations.original, items)]),
  )
  const metrics = {
    focus: { x: 824 / width, y: 425 / height },
    note: '同一张夏日样片，按主滑杆、低频、高频排列。像素蛋糕脸部 60 自动带出 50、10，身体 0。ImageStride 两档分别为 60、0、0 和保纹细调 30、0、18。请放大看脸颊和小痣。',
    classic: { ...differences(original, reference), label: '像素蛋糕 · 脸部 60' },
    neural: { ...differences(original, base), label: 'ImageStride · 60' },
    hybrid: { ...differences(original, detailed), label: 'ImageStride · 保纹细调' },
    regions,
    textureRegions,
    observations,
    summary,
  }
  await writeFile(join(work, 'metrics.json'), JSON.stringify(metrics, null, 2))
  execFileSync(process.execPath, [join(root, 'tests/desktop/compare-report.mjs'), work], { stdio: 'inherit' })
  console.table(summary)
})
