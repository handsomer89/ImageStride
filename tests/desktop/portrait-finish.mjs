// Real full-resolution PNG exports of a bundled practice shot in a clean catalog.
// node tests/desktop/portrait-finish.mjs release/1.0.0/win-unpacked/ImageStride.exe
import assert from 'node:assert/strict'
import { PNG } from 'pngjs'
import { workspace, session, expect } from './session.mjs'
import { differences, report } from './effect-report.mjs'

function measure(a, b, [x, y, width, height]) {
  const crop = (img) => {
    const patch = new PNG({ width, height })
    PNG.bitblt(img, patch, x, y, width, height, 0, 0)
    return patch
  }
  return differences(crop(a), crop(b))
}

// Compare stable interior regions of IMG_3023. Ignore the natural ambiguity
// of the feature contours near the edge of the mask on different GPUs.
function checkRegions(original, base, eyes, tint) {
  const regions = {
    leftIris: [833, 350, 12, 6],
    rightIris: [973, 323, 14, 6],
    sclera: [853, 350, 11, 5],
    lip: [937, 509, 22, 11],
    brow: [830, 303, 25, 9],
    cheek: [790, 395, 64, 50],
    background: [50, 100, 600, 500],
    forehead: [845, 235, 70, 49],
  }
  const count = (a, b, key) => measure(a, b, regions[key]).changedPixels
  for (const key of ['leftIris', 'rightIris', 'sclera', 'lip']) {
    assert.equal(count(original, base, key), 0, '皮肤处理不应改变眼睛和唇缘内部 ' + key)
  }
  for (const key of ['leftIris', 'rightIris', 'sclera']) {
    assert.ok(count(base, eyes, key) > 0, '眼部调整没有生效 ' + key)
  }
  for (const key of ['leftIris', 'rightIris', 'sclera', 'cheek', 'forehead']) {
    assert.equal(count(eyes, tint, key), 0, '眉唇妆效不应影响其他区域 ' + key)
  }
  assert.ok(count(original, base, 'cheek') > 0)
  assert.ok(count(eyes, tint, 'lip') > 0 && count(eyes, tint, 'brow') > 0)
  for (const image of [base, eyes, tint]) assert.equal(count(original, image, 'background'), 0)
  console.log('经典净肤保留眼白、虹膜及唇内区域。眉唇妆效只改变局部。')
}

const ctx = await workspace('portrait-finish', ['face'])
let final
await session(ctx, async ({ page, btn, canvas, digest, work, panel, numeric, screenshot, savePng }) => {
  await expect(page.locator('.isv-meta')).toContainText('IMG_3023.JPG')
  await panel('人像')
  await expect(page.locator('.pt-status')).toHaveAccessibleDescription(/^1 张脸/)
  await expect(page.getByRole('group', { name: '匀肤方式' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /安装 AI 匀肤/ })).toHaveCount(1)
  await expect(page.getByRole('slider', { name: '均匀肤色', exact: true })).toBeVisible()
  const slider = (name) => page.getByRole('slider', { name, exact: true })
  const capture = async (name) => {
    const rendered = PNG.sync.read(
      Buffer.from(await canvas.evaluate((c) => c.toDataURL().split(',')[1]), 'base64'),
    )
    const file = await savePng(work, name)
    assert.deepEqual([file.width, file.height], [1536, 1024])
    assert.deepEqual([file.width, file.height], [rendered.width, rendered.height])
    assert.ok(rendered.data.equals(file.data), name + ' 预览和 PNG 导出不同')
    return file
  }
  const source = await capture('original')
  const original = await digest()
  await btn('人物 1').click()
  await expect(btn('单人')).toHaveAttribute('aria-pressed', 'true')
  assert.equal(await digest(), original)
  await numeric('祛油光', 51)
  await expect.poll(digest).not.toBe(original)
  const shine = await digest()
  await numeric('减淡眼袋', 56)
  await expect.poll(digest).not.toBe(shine)
  // Only the landmark model is installed here. The blemish pass is classic.
  await numeric('祛痘', 52)
  await numeric('祛斑', 32)
  await numeric('质感保留', 65)
  await numeric('高低频磨皮', 32)
  await numeric('高频增强', 10)
  const base = await capture('classic')
  await btn('面部祛纹').click()
  await btn('自然淡纹').click()
  await expect(slider('法令纹')).toHaveValue('34')
  await btn('解锁法令纹左右调整').click()
  await numeric('法令纹 · 左', 72)
  await expect(slider('法令纹 · 右')).toHaveValue('34')
  await btn('眼部与牙齿').click()
  await numeric('眼白净化', 36)
  await numeric('虹膜提亮', 45)
  await numeric('眼神光增强', 63)
  await numeric('牙齿祛黄', 40)
  await numeric('牙齿清晰度', 20)
  const beforeMakeup = await digest()
  const eyes = await capture('neural')
  await btn('妆容调整').click()
  await btn('柔亮', page.getByRole('group', { name: '眉唇妆效' })).click()
  await expect(slider('自然唇色')).toHaveValue('35')
  await expect.poll(digest).not.toBe(beforeMakeup)
  await page.keyboard.press('Control+z')
  await expect.poll(digest).toBe(beforeMakeup)
  await page.keyboard.press('Control+y')
  await expect(slider('自然唇色')).toHaveValue('35')
  final = await digest()
  await screenshot('finish')
  const tint = await capture('hybrid')
  checkRegions(source, base, eyes, tint)
  // The shared report consumes these four filenames for any effect family.
  // Labels describe what was actually rendered, not the storage slot names.
  await report(
    work,
    source,
    [base, eyes, tint],
    ['经典净肤 · 保留纹理', '叠加淡纹与亮眼', '再加眉唇 · 柔亮'],
    '同一张内置原片，逐栏叠加。左侧祛痘 52、祛斑 32、祛油光 51、眼袋 56、质感保留 65、高低频 32、高频增强 10。中间加淡纹和眼部增强，右侧加柔亮眉唇。均为本地经典算法。',
    { x: 0.55, y: 0.344 },
  )
  await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
})
await session(ctx, async ({ page, btn, panel, digest }) => {
  await expect.poll(digest).toBe(final)
  await panel('人像')
  await expect(page.locator('.pt-status')).toHaveAccessibleDescription(/^1 张脸/)
  await btn('人物 1').click()
  await expect(btn('单人')).toHaveAttribute('aria-pressed', 'true')
  await btn('面部祛纹').click()
  await expect(page.getByRole('slider', { name: '法令纹 · 左', exact: true })).toHaveValue('72')
  await expect(page.getByRole('slider', { name: '法令纹 · 右', exact: true })).toHaveValue('34')
  console.log('面部细分、分侧参数、眉唇妆效、撤销、重开和原尺寸导出通过')
})
