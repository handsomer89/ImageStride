// node tests/desktop/region-object.mjs - [missing|ready|templates]
// Local, isolated profiles. The ready path uses actual SAM encoder + decoder
// weights from IMAGESTRIDE_TEST_MODELS. It does not start a diffusion job.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { expect, session, workspace } from './session.mjs'
import { pickTemplate } from './template-picker.mjs'

const cases = process.argv.length > 3 ? process.argv.slice(3) : ['missing', 'ready']
for (const scenario of cases) {
  assert.ok(['missing', 'ready', 'templates'].includes(scenario))
  const present = scenario === 'ready'
  const ctx = await workspace('region-object-' + scenario, present ? ['sam-encoder', 'sam-decoder'] : [])
  await session(ctx, async ({ page, btn, canvas, screenshot, digest, work }) => {
    const sample = 'IMG_3024.JPG'
    await btn(sample, page.locator('.fs-root')).click()
    await expect(page.locator('.isv-meta')).toContainText(sample)
    await expect.poll(() => canvas.evaluate((c) => c.width)).toBe(439)
    const original = await digest()
    await btn('AI 生成', page.locator('.tools')).click()
    const d = page.getByRole('dialog', { name: '生成工作流' })
    const frame = d.locator('.gw-frame')
    const pins = frame.locator('.gw-object-pin')
    const controls = d.locator('.gw-object-status')
    const click = (name) => btn(name, d).click()
    const check = async (n) => {
      await expect(controls).toHaveAttribute('aria-busy', 'false', { timeout: 120000 })
      await expect(pins).toHaveCount(n)
      await expect(frame.locator('.gw-object-pin[data-pending=true]')).toHaveCount(0)
    }
    const tap = async (x, y) => {
      const box = await frame.boundingBox()
      assert.ok(box)
      await page.mouse.click(box.x + x * box.width, box.y + y * box.height)
    }
    const mask = async (name) => {
      const data = await frame
        .locator('canvas')
        .nth(1)
        .evaluate((c, save) => {
          const px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
          let hash = 7,
            area = 0,
            flowers = 0
          for (let y = 0, i = 3; y < c.height; y++)
            for (let x = 0; x < c.width; x++, i += 4) {
              hash = (Math.imul(hash, 31) + px[i]) | 0
              if (px[i] > 32) {
                area++
                if (x >= 155 && x <= 294 && y >= 60 && y <= 187) flowers++
              }
            }
          return { hash, area, flowers, size: c.width * c.height, url: save ? c.toDataURL('image/png') : '' }
        }, !!name)
      if (name) await writeFile(join(work, name + '.png'), Buffer.from(data.url.split(',')[1], 'base64'))
      const { url, ...report } = data
      return report
    }
    await click('局部重绘')
    await pickTemplate(d, '手持物替换')
    await expect(btn('局部替换', d)).toHaveAttribute('aria-pressed', 'true')
    await expect(frame.locator('.gw-draft')).toBeVisible()
    await page.setViewportSize({ width: 1024, height: 668 })
    const noOverflow = async () => {
      for (const selector of [
        '.gw-preview-tools',
        '.gw-right>aside',
        '.gw-object-tools',
        '.gw-paint-tools',
        '.gw-modes',
      ]) {
        const overflow = await d
          .locator(selector)
          .first()
          .evaluate((n) => n.scrollWidth - n.clientWidth)
        assert.ok(overflow <= 1, selector + ' overflow ' + overflow)
      }
    }
    await noOverflow()
    if (scenario === 'templates') {
      await tap(0.5, 0.5)
      const selected = await mask()
      assert.ok(selected.area > 0)
      for (const label of ['鞋面去污', '裙摆平整', '去摩尔纹', '补草地', '沙滩清理']) {
        await pickTemplate(d, label)
        await expect(btn(label === '沙滩清理' ? '消除杂物' : '修复破损', d)).toHaveAttribute(
          'aria-pressed',
          'true',
        )
        await expect(btn('点选物件', d)).toBeDisabled()
        await expect(btn('套索', d)).toBeEnabled()
        await expect(btn('涂抹', d)).toHaveAttribute('aria-pressed', 'true')
        assert.deepEqual(await mask(), selected)
        await d.getByLabel('生成指令').fill('保留纹理，仅处理选中位置')
        await expect(d.getByLabel('生成指令')).toHaveValue('保留纹理，仅处理选中位置')
        await noOverflow()
      }
      await pickTemplate(d, '老照片修复')
      await expect(btn('指令修图', d)).toHaveAttribute('aria-pressed', 'true')
      const region = d.getByLabel('生效区域', { exact: true })
      await expect(region).toHaveValue('all')
      await expect(d.getByLabel('生成指令')).toHaveValue(/老照片/)
      await region.selectOption({ label: '保护人物 · 仅修背景' })
      await expect(region).toHaveValue('background')
      await expect(d.locator('[data-step=region]')).toContainText('请先安装精细抠图或智能选区')
      await screenshot('protect-person')
      await region.selectOption('brush')
      await expect(frame.locator('.gw-draft')).toBeVisible()
      await tap(0.5, 0.5)
      assert.ok((await mask()).area > 0)
    } else if (!present) {
      const object = btn('点选物件', d)
      await expect(object).toBeDisabled()
      await object.focus()
      const missing = d.getByRole('tooltip').filter({ hasText: '缺少模型' })
      await expect(missing).toContainText('编码器')
      await expect(missing).toContainText('解码器')
      await expect(missing).toBeInViewport()
      await page.keyboard.press('Tab')
      await expect(missing).toHaveCount(0)
      await tap(0.15, 0.2)
      await expect(btn('定位选区', d)).toBeVisible()
      const before = await mask()
      await click('查看 SAM 2.1 模型')
      const center = page.getByRole('dialog', { name: '模型中心' })
      await expect(center).toBeVisible()
      await expect(center.locator('.mc-quick .primary')).toContainText('下载所需模型')
      await btn('自定义或导入', center).click()
      await expect(center.locator('.mc-row.picked')).toHaveCount(2)
      for (const id of ['sam-encoder', 'sam-decoder']) {
        await expect(center.locator('[data-model="' + id + '"] input[type=checkbox]')).toBeChecked()
      }
      await screenshot('components')
      await page.keyboard.press('Escape')
      await expect(center).toHaveCount(0)
      await expect(d).toBeVisible()
      await expect(btn('点选物件', d)).toBeDisabled()
      assert.deepEqual(await mask(), before)
      await click('套索')
      await expect(btn('套索', d)).toHaveAttribute('aria-pressed', 'true')
      await screenshot('fallback')
    } else {
      await click('点选物件')
      await check(0)
      await expect(btn('减选', d)).toBeDisabled()
      await expect(frame.locator('.gw-draft')).toHaveCount(0)
      const start = Date.now()
      await tap(0.53, 0.41)
      await check(1)
      const firstMs = Date.now() - start
      await expect(btn('定位选区', d)).toBeVisible()
      const first = await mask('one-point')
      assert.ok(first.flowers > 8 && first.area < first.size, JSON.stringify(first))
      await screenshot('first')
      await noOverflow()
      await click('加选')
      const second = Date.now()
      await tap(0.46, 0.37)
      await check(2)
      const extraMs = Date.now() - second
      const added = await mask('two-points')
      await click('减选')
      await tap(0.77, 0.26)
      await check(3)
      await expect(pins.last()).toHaveAttribute('data-positive', 'false')
      const refined = await mask('exclude')
      assert.ok(refined.flowers > 8 && refined.area < refined.size)
      await screenshot('compact-refined')
      await page.keyboard.press('Control+z')
      await check(2)
      assert.deepEqual(await mask(), added)
      await click('重做选区笔画')
      await check(3)
      assert.deepEqual(await mask(), refined)
      await click('涂抹')
      await expect(pins).toHaveCount(0)
      await tap(0.13, 0.18)
      const manual = await mask()
      assert.notEqual(manual.hash, refined.hash)
      await click('撤销选区笔画')
      assert.deepEqual(await mask(), refined)
      await click('重做选区笔画')
      await btn('涂抹', d).focus()
      await page.keyboard.press('w')
      await check(3)
      await click('重选')
      await check(0)
      const remaining = await mask()
      assert.ok(remaining.area > 0 && remaining.area < manual.area)
      await click('撤销选区笔画')
      await check(3)
      assert.deepEqual(await mask(), manual)
      await click('还原选区')
      await check(0)
      assert.equal((await mask()).area, 0)
      await page.setViewportSize({ width: 1440, height: 900 })
      await click('点选物件')
      await tap(0.53, 0.41)
      await check(1)
      await click('定位选区')
      await screenshot('focus')
      await click('完成选区')
      await expect(pins).toHaveCount(0)
      await expect(btn('定位选区', d)).toBeVisible()
      const report = { sample, firstMs, extraMs, first, added, refined, manual, remaining }
      console.log(JSON.stringify(report))
      await writeFile(join(work, 'selection.json'), JSON.stringify(report, null, 2))
    }
    await click('关闭工作流')
    await expect(d).toBeHidden()
    assert.equal(await digest(), original)
  })
}
