// Run with: node tests/desktop/retouch-effects.mjs <exe or -> <portrait>
// The report compares decoded full-resolution exports, never mock-ups.
import { resolve, join, basename } from 'node:path'
import { writeFile, readFile, mkdir, copyFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { workspace, session, expect, root } from './session.mjs'
const fixture = resolve(process.argv[3] || 'src/assets/summer.png')
const originalFile = await readFile(fixture)
const context = await workspace('effects', ['face', 'abpn', 'smooth', 'matte', 'segment'])
const metrics = {
  focus: { x: 0.519, y: 0.7325 },
  note: '同图、同裁切，祛痘与祛斑均为 85，质感保留为 0。AI 和混合模式开启深色痣保护。',
}
function compare(source, dst) {
  assert.equal(dst.width, source.width)
  assert.equal(dst.height, source.height)
  let changedPixels = 0,
    total = 0,
    max = 0
  for (let i = 0; i < dst.data.length; i += 4) {
    let change = 0
    for (let j = 0; j < 3; j++) change += Math.abs(dst.data[i + j] - source.data[i + j])
    if (change) changedPixels++
    total += change
    max = Math.max(max, change)
  }
  return { changedPixels, absoluteRGB: total, peakRGB: max }
}
function report(dir, data) {
  return writeFile(join(dir, 'metrics.json'), JSON.stringify(data, null, 2)).then(() => {
    execFileSync(process.execPath, [join(root, 'tests/desktop/compare-report.mjs'), dir], {
      stdio: 'inherit',
    })
  })
}
await session(
  context,
  async ({ app, page, work, btn, panel, numeric, choose, savePng, digest, screenshot }) => {
    await choose([fixture])
    await page.keyboard.press('Control+o')
    await expect(page.locator('.isv-meta')).toContainText(basename(fixture))
    const dir = join(work, 'skin')
    const original = await savePng(dir, 'original')
    await panel('人像')
    await expect(page.locator('.pt-status')).toContainText('1 张脸')
    await btn('经典', page.getByRole('group', { name: '祛瑕方式' })).click()
    await numeric('祛痘', 85)
    await numeric('祛斑', 85)
    const classic = await savePng(dir, 'classic')
    metrics.classic = compare(original, classic)
    const started = Date.now()
    await btn('AI 祛瑕').click()
    await expect(btn('与经典对比')).toBeVisible()
    console.log('AI cold wall time', Date.now() - started)
    const neural = await savePng(dir, 'neural')
    metrics.neural = compare(original, neural)
    await btn('与经典对比').click()
    await expect(page.locator('.isv-pane')).toHaveCount(2)
    await btn('100%').click()
    await screenshot('skin-comparison')
    await btn('退出对比').click()
    await btn('适应').click()
    await btn('混合').click()
    await expect(btn('混合')).toHaveAttribute('aria-pressed', 'true')
    const hybrid = await savePng(dir, 'hybrid')
    metrics.hybrid = compare(original, hybrid)
    console.log(metrics)
    await report(dir, metrics)
    await screenshot('hybrid')
    assert.ok(metrics.neural.changedPixels > 0, '模型没有检测到可修补点')
    assert.ok(compare(classic, neural).changedPixels > 0)
    assert.ok(compare(neural, hybrid).changedPixels > 0)
    await page.getByLabel('保留深色痣').uncheck()
    const unguarded = await savePng(work, 'unguarded')
    console.log('guarded and unguarded', compare(hybrid, unguarded))
    const mark = join(work, 'marks')
    await mkdir(mark)
    for (const [source, target] of [
      ['skin/original', 'original'],
      ['skin/classic', 'classic'],
      ['unguarded', 'neural'],
      ['skin/hybrid', 'hybrid'],
    ])
      await copyFile(join(work, source + '.png'), join(mark, target + '.png'))
    await report(mark, {
      classic: { label: '经典算法' },
      neural: { label: '混合 · 保护关' },
      hybrid: { label: '混合 · 保护开' },
      focus: { x: 0.635, y: 0.542 },
      note: '同一张原片，祛痘与祛斑均为 85。比较右脸深色小点，保护开关只影响模型修补区域。',
    })
    await btn('重置效果').click()
    const tone = join(work, 'complexion')
    await mkdir(tone)
    const raw = await savePng(tone, 'original')
    assert.equal(compare(original, raw).changedPixels, 0, '重置应还原原片')
    await numeric('均匀肤色', 65)
    const even = await savePng(tone, 'classic')
    await numeric('均匀肤色', 0)
    await btn('AI 匀肤').click()
    await expect(page.getByRole('slider', { name: '匀肤强度' })).toHaveValue('65')
    const natural = await savePng(tone, 'neural')
    await numeric('匀肤强度', 100)
    await numeric('肌理保留', 0)
    const strong = await savePng(tone, 'hybrid')
    const comparison = {
      classic: { ...compare(raw, even), label: '均匀肤色 65' },
      neural: { ...compare(raw, natural), label: 'AI 匀肤 65' },
      hybrid: { ...compare(raw, strong), label: 'AI 匀肤 100' },
      focus: { x: 0.64, y: 0.56 },
      note: '只改变匀肤参数。传统均匀肤色 65，对照 AI 匀肤 65（肌理保留 40）及 100（肌理保留 0）。注意鼻翼、毛孔和发际线。',
    }
    assert.ok(
      comparison.neural.changedPixels &&
        compare(even, natural).changedPixels &&
        compare(strong, natural).changedPixels,
    )
    await report(tone, comparison)
    console.log('complexion', comparison)
    await btn('重置效果').click()
    const frequency = join(work, 'frequency')
    await mkdir(frequency)
    const reset = await savePng(frequency, 'original')
    assert.equal(compare(original, reset).changedPixels, 0)
    const changes = {}
    for (const [key, label, args] of [
      ['classic', '中性灰平整', [['中性灰平整', 75]]],
      ['neural', '高低频磨皮', [['高低频磨皮', 75]]],
      [
        'hybrid',
        '平整与纹理',
        [
          ['高低频磨皮', 75],
          ['低频平整', 35],
          ['高频增强', 45],
        ],
      ],
    ]) {
      for (const [name, n] of args) await numeric(name, n)
      const processed = await savePng(frequency, key)
      changes[key] = { label, ...compare(original, processed) }
      assert.ok(changes[key].changedPixels > 0, label)
      if (key === 'hybrid') await screenshot('texture')
      await btn('重置效果').click()
    }
    await report(frequency, {
      ...changes,
      focus: { x: 0.64, y: 0.57 },
      note: '三种本地频率处理。左侧中性灰 75，中间高低频磨皮 75，右侧另加低频平整 35、高频增强 45。未启用 AI 匀肤和祛瑕。',
    })
    console.log('texture', changes)
    const bg = join(work, 'background')
    await mkdir(bg)
    assert.equal(compare(original, await savePng(bg, 'original')).changedPixels, 0)
    await panel('背景')
    const results = {}
    for (const [name, key] of [
      ['快速抠图', 'classic'],
      ['精细抠图', 'neural'],
    ]) {
      await btn('模型中心', page.locator('.head-right')).click()
      const center = page.locator('.model-center')
      await btn('算法选择', center).click()
      await btn(name === '快速抠图' ? '快速分区' : '精细抠图', center).click()
      await btn('关闭', center).click()
      await btn(key === 'classic' ? '一键抠图' : '重新抠图').click()
      await expect(page.locator('.blocker')).toBeHidden()
      await expect(btn('重新抠图')).toBeVisible()
      results[key] = compare(original, await savePng(bg, key))
    }
    await numeric('去除杂色', 75)
    await numeric('边缘羽化', 12)
    results.hybrid = compare(original, await savePng(bg, 'hybrid'))
    await report(bg, {
      ...results,
      focus: { x: 0.76, y: 0.14 },
      classic: { ...results.classic, label: '快速分区' },
      neural: { ...results.neural, label: '精细抠图' },
      hybrid: { ...results.hybrid, label: '精细 + 边缘调整' },
      note: '同图、同底色。前两组使用默认边缘值，最后一组去除杂色 75、羽化 12。',
    })
    console.log('background', results)
    await screenshot('background')
    const before = await digest()
    await btn('透明').click()
    assert.notEqual(await digest(), before)
    const png = await savePng(work, 'cutout')
    let clear = 0,
      solid = 0,
      edge = 0
    for (let i = 3; i < png.data.length; i += 4)
      png.data[i] === 0 ? clear++ : png.data[i] === 255 ? solid++ : edge++
    assert.ok(clear && solid && edge)
    await btn('硬件加速').click()
    const stats = await page.locator('.device-info').innerText()
    console.log(stats.split('\n').filter((s) => s.includes('ms')))
    await page.keyboard.press('Escape')
    await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
    assert.ok((await readFile(fixture)).equals(originalFile))
  },
)
