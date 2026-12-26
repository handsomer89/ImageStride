// Read only local, manually exported reference frames from the bundled synthetic sample.
// Never connect to another application, read user albums, or consume credits here.
import { readFile, writeFile, mkdir, lstat, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { PNG } from 'pngjs'
import { root, session, workspace, expect } from './session.mjs'

if (!process.env.IMAGESTRIDE_TEST_PIXCAKE)
  throw Error('请指定内置样片的本地对照目录 IMAGESTRIDE_TEST_PIXCAKE。')
const dir = await realpath(process.env.IMAGESTRIDE_TEST_PIXCAKE)
function measure(pic, ref, input) {
  const { data, width, height } = pic
  assert.deepEqual([width, height], [input.width, input.height])
  let clipped = 0,
    white = 0,
    black = 0,
    changedPixels = 0,
    distance = 0,
    brightness = 0
  for (let j = 0; j < data.length; j += 4) {
    assert.equal(data[j + 3], 255)
    const r = data[j],
      g = data[j + 1],
      b = data[j + 2]
    if (Math.max(r, g, b) === 255) clipped++
    if (Math.min(r, g, b) === 255) white++
    if (Math.max(r, g, b) === 0) black++
    if (data.readUInt32LE(j) !== input.data.readUInt32LE(j)) changedPixels++
    for (let k = 0; k < 3; k++) distance += Math.abs(data[j + k] - ref.data[j + k])
    brightness += 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  return {
    clipped,
    white,
    black,
    changedPixels,
    mae: +(distance / (width * height * 3)).toFixed(4),
    luma: +(brightness / (width * height)).toFixed(3),
  }
}
const ctx = await workspace('exposure-reference')
await session(ctx, async ({ page, btn, numeric, work, screenshot, savePng, choose }) => {
  const soft = btn('柔和曝光')
  await expect(soft).toHaveAttribute('aria-pressed', 'true')
  for (const [name, value] of [
    ['plus', 0.5],
    ['minus', -0.5],
    ['series', 1],
  ]) {
    const file = name === 'series' ? 'series.png' : 'summer.png'
    const base = await readFile(join(root, 'src/assets', file))
    const input = PNG.sync.read(base)
    if (name === 'series') {
      const path = join(work, file)
      await writeFile(path, base)
      await choose([path])
      await page.keyboard.press('Control+o')
      await expect(page.locator('.isv-meta')).toContainText(file)
      await expect(soft).toHaveAttribute('aria-pressed', 'true')
    }
    const reference = join(dir, 'pixcake-' + name + '.png')
    const st = await lstat(reference)
    assert.ok(st.isFile() && !st.isSymbolicLink() && st.size < 16 * 1024 ** 2)
    const bytes = await readFile(reference)
    const ref = PNG.sync.read(bytes)
    const original = measure(input, ref, input)
    const referenceStats = measure(ref, ref, input)
    assert.ok((referenceStats.luma - original.luma) * value > 1, '对照文件曝光方向或幅度不符')
    const group = join(work, name)
    await mkdir(group)
    await writeFile(join(group, 'original.png'), base)
    await writeFile(join(group, 'neural.png'), PNG.sync.write(ref))
    await numeric('曝光', value)
    await expect(soft).toHaveAttribute('aria-pressed', 'true')
    await screenshot('soft-' + name)
    const softOutput = await savePng(group, 'hybrid')
    await soft.click()
    await expect(soft).toHaveAttribute('aria-pressed', 'false')
    const linear = await savePng(group, 'classic')
    await soft.click()
    const stats = {
      original,
      classic: measure(linear, ref, input),
      neural: referenceStats,
      hybrid: measure(softOutput, ref, input),
    }
    assert.ok(stats.hybrid.mae < stats.classic.mae, '未改善平均通道差距')
    if (value > 0) assert.ok(stats.hybrid.white < stats.classic.white / 2, '未改善纯白溢出')
    const sign = (value > 0 ? '+' : '−') + Math.abs(value).toFixed(2)
    const metrics = {
      original: { label: '原图' },
      classic: { label: '线性曝光', ...stats.classic },
      neural: { label: '像素蛋糕', ...stats.neural },
      hybrid: { label: '柔和曝光', ...stats.hybrid },
      focus: name === 'series' ? { x: 0.6, y: 0.16 } : value > 0 ? { x: 0.4, y: 0.71 } : { x: 0.51, y: 0.34 },
      note:
        '曝光 ' +
        sign +
        ' · 原尺寸 PNG，仅调整曝光。线性、柔和与像素蛋糕平均通道差为 ' +
        stats.classic.mae.toFixed(2) +
        '、' +
        stats.hybrid.mae.toFixed(2) +
        ' / 255。' +
        (value > 0
          ? '纯白像素 ' +
            stats.classic.white.toLocaleString() +
            ' → ' +
            stats.hybrid.white.toLocaleString() +
            '。请看白衣与云层。'
          : '请看暗部发丝。单张差距不能代表画质排名。'),
    }
    await writeFile(join(group, 'metrics.json'), JSON.stringify(metrics, null, 2))
    await writeFile(join(group, 'measurements.json'), JSON.stringify(stats, null, 2))
    execFileSync(process.execPath, [join(root, 'tests/desktop/compare-report.mjs'), group])
    console.log(name, JSON.stringify(stats))
  }
  console.log('两份样片和三档曝光、原尺寸导出、柔和曝光与对照统计通过')
})
