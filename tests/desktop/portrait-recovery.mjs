// An existing edit with no face landmarks. Install one offline model using
// the regular picker. The cached pose and its individual settings must survive.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { prime } from './model-cache.mjs'
import { expect, workspace, session } from './session.mjs'

const ctx = await workspace('portrait-recovery', ['pose-lite'])
const addition = join(ctx.work, 'addition')
await prime(addition, ['face'])

await session(ctx, async ({ page, btn, panel, choose, numeric, digest, canvas }) => {
  await expect(page.locator('.isv-meta')).toContainText('IMG_3023.JPG')
  await panel('人像')
  const status = page.locator('.pt-status')
  const pose = page.getByRole('slider', { name: '一键瘦身', exact: true })
  const preview = async () =>
    PNG.sync.read(Buffer.from(await canvas.evaluate((c) => c.toDataURL().split(',')[1]), 'base64'))
  const savedPortrait = async () => {
    await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
    return page.evaluate(async () => {
      const lib = await window.imageStride.load()
      const demo = lib.projects.find((p) => p.id === 'demo')
      return demo.photos.find((p) => p.sample === -1 && p.name === 'IMG_3023.JPG').edit.portrait
    })
  }
  const requirePerson = async () => {
    await expect(btn('人物 1')).toHaveAttribute('aria-pressed', 'true')
    await expect(btn('单人')).toHaveAttribute('aria-pressed', 'true')
    await expect(btn('全身美型')).toHaveAttribute('aria-expanded', 'true')
    await expect(pose).toHaveValue('48')
  }
  if (process.env.IMAGESTRIDE_TEST_NO_GL === '1') {
    await expect(status).toContainText('WebGL 不可用，仍可调整肤色')
    await expect(btn('重试')).toBeVisible()
    await expect(canvas).toBeVisible()
    console.log('未提供 WebGL 时准确提示，未误报缺少模型')
    return
  }
  await expect(status).toHaveAccessibleDescription('0 张脸 · 1 个姿态')
  const original = await digest()
  await btn('人物 1').click()
  await btn('全身美型').click()
  await numeric('一键瘦身', 48)
  await expect.poll(digest).not.toBe(original)
  const adjusted = await digest()
  const before = await savedPortrait()
  const pixels = await preview()
  await expect(btn('自然美肤')).toBeDisabled()
  await expect(btn('补识别人脸')).toHaveCount(0)
  await page.getByRole('button', { name: /启用人脸和五官调整/ }).click()
  const center = page.getByRole('dialog', { name: '模型中心' })
  await expect(center.locator('.mc-quick .primary')).toContainText('下载所需模型')
  await btn('自定义或导入', center).click()
  await choose([join(addition, 'models')])
  await btn('导入文件夹', center).click()
  await expect(center.getByRole('status')).toContainText('导入 1 个')
  await btn('关闭', center).click()

  await requirePerson()
  await expect(status).toHaveAccessibleDescription('0 张脸 · 1 个姿态')
  assert.equal(await digest(), adjusted)
  await btn('补识别人脸').click()
  await expect(status).toHaveAccessibleDescription('1 张脸 · 1 个姿态')
  await requirePerson()
  await expect(btn('自然美肤')).toBeEnabled()
  await expect(page.getByRole('slider', { name: '祛痘', exact: true })).toHaveValue('0')
  await expect(btn('补识别人脸')).toHaveCount(0)
  const after = await savedPortrait()
  assert.equal(after.landmarks.faces.length, 1)
  assert.deepEqual({ ...after, landmarks: { ...after.landmarks, faces: [] } }, before)
  // The face becomes a new guard for the existing body deformation. Its
  // shoulder-side feather can change, but it must not affect the rest of the image.
  const guarded = await preview()
  const recovered = await digest()
  assert.notEqual(recovered, original)
  const { width: w, height: h } = guarded
  assert.deepEqual([w, h], [pixels.width, pixels.height])
  const row = after.landmarks.faces[0]
  const distance = (a, b) => Math.hypot((a.x - b.x) * w, (a.y - b.y) * h)
  const radius = 0.7 * Math.max(distance(row[10], row[152]), distance(row[234], row[454])) + 18
  const cx = ((row[10].x + row[152].x) * w - 1) / 2
  const cy = ((row[10].y + row[152].y) * h - 1) / 2
  let changed = 0
  for (let i = 0; i < pixels.data.length; i += 4) {
    if (pixels.data.readUInt32LE(i) === guarded.data.readUInt32LE(i)) continue
    const x = (i / 4) % w,
      y = Math.floor(i / 4 / w)
    assert.ok(Math.hypot(x - cx, y - cy) <= radius, '补脸改变了脸部保护区域外的像素')
    changed++
  }
  console.log('补脸后保护范围内的像素变化', changed)
  await page.keyboard.press('Control+z')
  await expect(status).toHaveAccessibleDescription('0 张脸 · 1 个姿态')
  await expect(btn('补识别人脸')).toBeVisible()
  await requirePerson()
  await expect.poll(digest).toBe(adjusted)
  await page.keyboard.press('Control+y')
  await expect(status).toHaveAccessibleDescription('1 张脸 · 1 个姿态')
  await requirePerson()
  await expect.poll(digest).toBe(recovered)
})
if (process.env.IMAGESTRIDE_TEST_NO_GL !== '1')
  console.log('已核对离线安装、旧图补脸、单人身体参数与撤销重做。')
