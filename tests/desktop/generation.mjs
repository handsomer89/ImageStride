// The optional CUDA pass reads only the verified components. A test never
// starts a download, uses a personal project or sends a photo to a server.
import { readFile, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { PNG } from 'pngjs'
import { session, workspace, expect, root, openModels } from './session.mjs'
import { pickTemplate } from './template-picker.mjs'

const real = process.env.IMAGESTRIDE_TEST_GENERATION === '1'
const ctx = await workspace('workflow', real ? ['segment', 'matte'] : [])
const label = '夏日换装测试'
let adopted
await session(ctx, async ({ page, app, btn, digest, work, profile, screenshot, canvas }) => {
  const original = await digest()
  const dialog = page.getByRole('dialog', { name: '生成工作流' })
  const click = (name) => btn(name, dialog).click()
  const fit = async () => {
    for (const selector of [
      '.gw-dialog',
      '.gw-grid',
      '.gw-modes',
      '.gw-right>aside',
      '.gw-title',
      '.gw-path',
      '.tools',
    ]) {
      const spill = await page
        .locator(selector)
        .first()
        .evaluate((el) => el.scrollWidth - el.clientWidth)
      assert.ok(spill <= 1, selector + ' overflows by ' + spill + ' px')
    }
  }
  const models = await openModels(page)
  await btn('生成模型', models).click()
  await expect(models.locator('.qgm-file')).toHaveCount(3)
  await expect(models.locator('.qgm-license')).toContainText('非商业研究')
  const device = models.getByLabel('生成设备', { exact: true })
  const { platform, arch } = await app.evaluate(() => ({ platform: process.platform, arch: process.arch }))
  const windows = platform === 'win32' && arch === 'x64'
  const supported = (platform === 'linux' && arch === 'x64') || (platform === 'darwin' && arch === 'arm64')
  await expect(device.locator('option')).toHaveCount(windows ? 4 : supported ? 2 : 1)
  await expect(btn('选择运行环境', models)).toHaveCount(0)
  if (!real) {
    const status = await page.evaluate(() => window.imageStride.generation.models('status'))
    assert.equal(status.runtime, undefined)
    assert.equal(status.external, null)
    for (const option of status.engine.options)
      assert.equal(
        await device.locator('option[value="' + option.device + '"]').isDisabled(),
        !!option.disabled,
      )
    if (!status.engine.options.find((item) => item.device === 'cpu').disabled) {
      await device.selectOption('cpu')
      await expect(models.locator('.qgm-engine')).toContainText('CPU 兼容模式')
      await expect(btn('导入离线包', models)).toBeEnabled()
      await device.selectOption(status.engine.device)
    }
  }
  await screenshot('generation-models')
  await models.locator('.qgm-variants button').last().click()
  await expect(models.locator('.qgm-file').first()).toContainText('2.1 · INT8')
  if (real) {
    await models.locator('.qgm-variants button').first().click()
    await btn('校验已有文件', models).click()
    await expect(models.locator('.qgm-file [data-state=ready]')).toHaveCount(3, { timeout: 100000 })
    await screenshot('generation-verified')
  }
  await btn('关闭', models).click()
  await btn('AI 生成', page.locator('.tools')).click()
  await expect(dialog).toBeVisible()
  await expect(btn('局部重绘', dialog)).toHaveAttribute('aria-pressed', 'true')
  await expect(dialog.locator('.gw-path')).toBeHidden()
  await expect(dialog.locator('.gw-advanced input').first()).toBeHidden()
  await screenshot('quick-fill')
  await click('查看工作流')
  await expect(dialog.locator('.gw-path')).toBeVisible()
  await click('指令修图')
  await fit()
  await screenshot('instructions')
  // Hold only the test file. Switching modes must invalidate the decoder
  // even if the old bitmap is delivered after the new controls are mounted.
  const referenceInput = dialog.getByLabel('参考图文件')
  const example = join(root, 'src/assets/summer.png')
  await referenceInput.setInputFiles(example)
  await expect(dialog.locator('.gw-reference')).toContainText('summer.png')
  await click('移除参考图')
  await page.evaluate(() => {
    const decode = window.createImageBitmap
    window.createImageBitmap = async function (...args) {
      if (!(args[0] instanceof File)) return decode.apply(window, args)
      window.createImageBitmap = decode
      await new Promise((resolve) => {
        window.resumeReference = resolve
      })
      const bitmap = await decode.apply(window, args)
      const release = bitmap.close.bind(bitmap)
      bitmap.close = () => {
        release()
        window.referenceClosed = true
      }
      return bitmap
    }
  })
  await referenceInput.setInputFiles(example)
  await expect(btn('取消读取参考图', dialog)).toBeVisible()
  await expect(btn(real ? '开始生成' : '准备生成模型', dialog)).toBeDisabled()
  await click('添加物件')
  await page.evaluate(() => window.resumeReference())
  await expect.poll(() => page.evaluate(() => window.referenceClosed)).toBe(true)
  await expect(dialog.locator('.gw-reference')).not.toContainText('summer.png')
  await expect(btn('移除参考图', dialog)).toHaveCount(0)
  await click('局部重绘')
  const stage = dialog.locator('.gw-frame')
  await expect(stage.locator('.gw-draft')).toBeVisible()
  const b = await stage.boundingBox()
  await page.mouse.move(b.x + b.width * 0.4, b.y + b.height * 0.35)
  await page.mouse.down()
  await page.mouse.move(b.x + b.width * 0.44, b.y + b.height * 0.63, { steps: 9 })
  await page.mouse.up()
  const undo = btn('撤销选区笔画', dialog)
  await expect(undo).toBeEnabled()
  await screenshot('selection')
  await undo.click()
  await expect(undo).toBeDisabled()
  await click('创意扩图')
  await dialog.getByLabel('延伸方向').selectOption('left')
  await screenshot('expand')
  await click('文字生图')
  await expect(dialog.getByLabel('画幅比例')).toBeVisible()
  await page.setViewportSize({ width: 1024, height: 668 })
  await fit()
  await screenshot('compact')
  await page.setViewportSize({ width: 1440, height: 900 })
  await pickTemplate(dialog, '服装换色')
  await expect(dialog.getByLabel('生成指令')).toHaveValue(/浅天蓝色/)
  await dialog.getByLabel('生成分辨率').selectOption(real ? '768' : '512')
  await click('保存')
  await dialog.getByLabel('工作流名称').fill(label)
  await click('保存工作流')
  const file = join(work, 'wardrobe.isflow')

  await app.evaluate(({ session }, path) => {
    session.defaultSession.once('will-download', (_e, item) => item.setSavePath(path))
  }, file)
  await click('导出')
  await click('导出工作流文件')
  await expect
    .poll(() =>
      readFile(file, 'utf8')
        .then((t) => t.length)
        .catch(() => 0),
    )
    .toBeGreaterThan(100)
  const text = await readFile(file, 'utf8')
  const saved = JSON.parse(text)
  assert.equal(saved.workflow.name, label)
  assert.ok(!/data:image|\.png|IMG_3023|\.safetensors|\.exe/.test(text))
  await click('文字生图')
  await dialog.getByLabel('工作流文件').setInputFiles(file)
  await expect(dialog.getByLabel('生成指令')).toHaveValue(/浅天蓝色/)
  await click('管理生成模型')
  const popup = page.getByRole('dialog', { name: '管理生成模型' })
  await expect(popup).toBeVisible()
  await btn('关闭生成设置', popup).click()
  await expect(dialog).toBeVisible()
  if (real) {
    await expect(dialog.getByText('正在本机生成选区…')).toHaveCount(0)
    await click('查看选区')
    await screenshot('wardrobe-mask')
    await click('完成选区')
    await expect(dialog.locator('.gw-engine')).toContainText(/\d+ × \d+/)
    await click('开始生成')
    await expect(btn('取消生成', dialog)).toBeVisible()
    await expect(dialog.locator('.gw-job')).toContainText(/引擎|校验|载入|编码|生成|加载/)
    await click('取消生成')
    await expect(dialog.locator('.gw-error')).toContainText('取消', { timeout: 30000 })
    assert.equal(await digest(), original)
    await click('开始生成')
    await expect(dialog.locator('.gw-job')).toBeVisible()
    await screenshot('running')
    await expect(dialog.locator('.gw-job')).toBeHidden({ timeout: 300000 })
    assert.equal(
      await dialog
        .locator('.gw-error')
        .innerText({ timeout: 300 })
        .catch(() => ''),
      '',
    )
    await expect(btn('加入项目', dialog)).toBeVisible()
    console.log('CUDA', await dialog.locator('.gw-section[data-step=mix] p').first().textContent())
    await expect(dialog.getByRole('slider', { name: '原图和生成结果分隔线' })).toBeVisible()
    await screenshot('wardrobe')
    // Exercise switching modes without losing the result, its selection or its seed.
    await click('文字生图')
    await expect(btn('加入项目', dialog)).toBeHidden()
    await click('结果 1')
    await expect(dialog.getByLabel('生效区域')).toHaveValue('clothing')
    await expect(btn('加入项目', dialog)).toBeVisible()
    await click('单图预览')
    await page.keyboard.down('Space')
    await expect(dialog.locator('.gw-tags')).toHaveText('原图')
    await page.keyboard.up('Space')
    const saveCanvas = async (key, index) => {
      const url = await stage
        .locator('canvas')
        .nth(index)
        .evaluate((c) => c.toDataURL('image/png'))
      await writeFile(join(work, key + '.png'), Buffer.from(url.split(',')[1], 'base64'))
    }
    await saveCanvas('original', 0)
    const slider = dialog.getByRole('slider', { name: '融合强度' })
    for (const [key, value] of [
      ['classic', 40],
      ['neural', 70],
      ['hybrid', 100],
    ]) {
      await slider.evaluate((element, value) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(element, String(value))
        element.dispatchEvent(new Event('input', { bubbles: true }))
      }, value)
      await expect(slider).toHaveValue(String(value))
      await saveCanvas(key, 1)
    }
    await writeFile(
      join(work, 'metrics.json'),
      JSON.stringify({
        original: { label: '原图' },
        classic: { label: '换色 40%' },
        neural: { label: '换色 70%' },
        hybrid: { label: '换色 100%' },
        focus: { x: 0.55, y: 0.78 },
        note: '千问 2.1 Turbo INT8 研究评估 · 自动衣服选区，同一次采样调整融合强度。查看衣领、纽扣和边缘。',
      }),
    )
    execFileSync(process.execPath, [join(root, 'tests/desktop/compare-report.mjs'), work])
    await screenshot('wardrobe-result')
    await click('加入项目')
    await expect(dialog).toBeHidden()
    const photo = page.locator('.isv-meta')
    await expect(photo).toContainText('ImageStride-')
    await expect(canvas).toBeVisible()
    await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
    const info = await page.evaluate(async () => {
      const lib = await window.imageStride.load(),
        p = lib.projects.find((p) => p.id === lib.active)
      const target = p.photos.find((ph) => ph.id === p.current)
      return { name: target.name, count: p.photos.length }
    })
    assert.equal(info.count, 14)
    const pixels = PNG.sync.read(await readFile(join(profile, 'generated', info.name)))
    const base = PNG.sync.read(await readFile(join(root, 'src/assets/summer.png')))
    assert.deepEqual([pixels.width, pixels.height], [base.width, base.height])
    assert.ok(PNG.sync.read(await readFile(join(work, 'hybrid.png'))).data.equals(pixels.data))
    let protectedChanges = 0,
      total = 0
    const deltas = [0, 0, 0]
    for (let y = 0; y < base.height; y++)
      for (let x = 0; x < base.width; x++) {
        const i = 4 * (y * pixels.width + x)
        let changed = false
        for (let k = 0; k < 3; k++) {
          const diff = pixels.data[i + k] - base.data[i + k]
          if (diff) changed = true
          deltas[k] += diff
        }
        if (changed) {
          total++
          if (y < base.height * 0.24) protectedChanges++
        }
      }
    console.log('edit', total, 'protectedChanges', protectedChanges, 'RGB delta', deltas)
    assert.ok(total > 1000)
    assert.equal(protectedChanges, 0)
    adopted = await digest()
    assert.notEqual(adopted, original)
    await screenshot('new-photo')
  } else {
    await click('关闭工作流')
    assert.equal(await digest(), original)
  }
})
await session(ctx, async ({ page, btn, digest }) => {
  if (real) await expect.poll(digest).toBe(adopted)
  await btn('AI 生成', page.locator('.tools')).click()
  const panel = page.getByRole('dialog', { name: '生成工作流' })
  await pickTemplate(panel, label)
  await expect(panel.getByLabel('生成指令')).toHaveValue(/浅天蓝色/)
  await btn('关闭工作流', panel).click()
  console.log(
    '生成环境、选区、工作流保存导出与重开通过',
    real ? '含 CUDA 生成、取消、合成与加入项目' : '未运行扩散',
  )
})
