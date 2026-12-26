// node tests/desktop/upgrade.mjs -                  # installed baselines -> existing dev build
// node tests/desktop/upgrade.mjs <candidate.exe>    # all baselines -> packaged candidate
// node tests/desktop/upgrade.mjs <legacy.exe> <candidate.exe>
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { access, readFile } from 'node:fs/promises'
import { session, workspace, expect, root } from './session.mjs'

const args = process.argv.slice(2)
const { version: candidate } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const versions = ['0.4.0', '0.5.0', '0.6.0']
if (!args.length || args.length > versions.length + 1)
  throw Error('请指定 [旧版程序路径…] 和待验证的 Windows 独立程序路径，开发版填 -')
const latest = args.pop()
const target = latest === '-' ? '-' : resolve(latest)
const legacy = args.length
  ? args.map((file) => resolve(file))
  : versions.map((version) => join(root, 'release', version, 'win-unpacked', 'ImageStride.exe'))
const files = [...legacy, target === '-' ? join(root, 'dist', 'windows', 'index.html') : target]
assert.equal(new Set(files.map((file) => file.toLowerCase())).size, files.length, '旧版和待测程序必须不同')
await Promise.all(files.map((file) => access(file)))

// Applies to these disposable test processes only. The four verified local
// weights exercise preference migration without any network or CUDA service.
process.env.CUDA_VISIBLE_DEVICES = '-1'
const models = ['face', 'pose-lite', 'pose-heavy', 'yunet']
const source = 'IMG_3023.JPG'
const other = 'IMG_3022.JPG'
const tested = new Set()
const setting = (ui, name) => ui.page.getByRole('slider', { name, exact: true })
const saved = (ui) => expect(ui.page.getByText('已保存到本机', { exact: true })).toBeVisible()

async function versionOf(ui, agreement) {
  const version = await ui.app.evaluate(({ app }) => app.getVersion())
  assert.equal(ui.agreementShown, agreement, version + ' 启动协议展示状态不符')
  return version
}

async function processor(ui, initialize = false) {
  await ui.btn('硬件加速').click()
  const input = ui.page.getByLabel('优先使用高性能显卡')
  if (initialize) await input.uncheck()
  await expect(input).not.toBeChecked()
  await ui.page.keyboard.press('Escape')
}

async function algorithms(ui, version, initialize = false) {
  const { page, btn } = ui
  await btn('模型中心', page.locator('.head-right')).click()
  const center = page.locator('.model-center')
  await expect(center.locator('.mc-state.ready')).toHaveCount(models.length)
  if (initialize && version === '0.4.0') {
    const pose = center.getByLabel('姿态识别')
    const group = center.getByLabel('合照增强', { exact: true }).last()
    await pose.selectOption('lite')
    await group.uncheck()
    await expect(pose).toHaveValue('lite')
    await expect(group).not.toBeChecked()
  } else {
    await btn('算法选择', center).click()
    const choices =
      version === '0.4.0'
        ? { noise: 'DRUNet', texture: '高低频', upscale: 'Real-ESRGAN' }
        : {
            noise: 'NAFNet',
            texture: '中性灰',
            upscale: 'QuickSRNet',
            repair: '混合',
            cutout: '快速分区',
            depth: '轻量版',
          }
    for (const [feature, name] of Object.entries({ pose: '轻量姿态', faces: '基础定位', ...choices })) {
      const option = btn(name, center.locator('[data-feature="' + feature + '"]'))
      if (initialize) await option.click()
      await expect(option).toHaveAttribute('aria-pressed', 'true')
    }
  }
  await btn('关闭', center).click()
}

async function checkMarks(ui, migrated = false) {
  const current = ui.page.locator('.fs-item[data-current=true]')
  await expect(current.locator('.fs-photo')).toHaveAttribute('aria-label', source)
  await expect(current.locator('.fs-stars svg')).toHaveCount(4)
  await expect(current.locator('.fs-flag')).toHaveAttribute('aria-pressed', 'true')
  if (migrated) await expect(current.getByTitle('取消留用', { exact: true })).toBeVisible()
  await expect(current.getByTitle('红色标')).toBeVisible()
}

async function savePreset(ui, name) {
  await ui.btn('保存预设').click()
  const dialog = ui.page.getByRole('dialog', { name: '保存新预设' })
  await dialog.getByLabel('预设名称', { exact: true }).fill(name)
  await ui.btn('保存', dialog).click()
  await expect(dialog).toHaveCount(0)
  await saved(ui)
}

async function mine(ui, names) {
  await ui.panel('预设')
  await ui.btn('我的').click()
  const cards = ui.page.locator('.look-grid button')
  await expect(cards).toHaveCount(names.length)
  for (const name of names) await expect(ui.btn(name)).toBeVisible()
  await ui.page.mouse.move(0, 0)
}

async function settings(ui, expected) {
  await ui.panel('质感')
  if (expected.detail) await expect(setting(ui, '原有锐化')).toHaveCount(0)
  else await expect(setting(ui, '原有锐化')).toHaveValue(String(expected.sharpness))
  if (expected.blue !== undefined) {
    await ui.panel('混色')
    await ui.page.getByLabel('蓝色', { exact: true }).click()
    await expect(setting(ui, '明度')).toHaveValue(String(expected.blue))
  }
  await ui.panel('调色')
  await ui.btn('基本').click()
  await expect(setting(ui, '曝光')).toHaveValue(String(expected.exposure))
  await expect(setting(ui, '色温')).toHaveValue(String(expected.temp))
  await ui.btn('细节 · 降噪').click()
  await expect(setting(ui, '颜色降噪')).toHaveValue(String(expected.noise))
  if (expected.detail) await expect(setting(ui, '锐化数量')).toHaveValue(String(expected.detail))
}

async function migrate(executable) {
  // A distinct profile per migration. It is only reused for the three
  // sessions below. No profile path can be supplied via command line.
  const ctx = await workspace('upgrade', models)
  let version, original, updated, before, initialName, nextName
  await session(
    ctx,
    async (ui) => {
      version = await ui.app.evaluate(({ app }) => app.getVersion())
      assert.equal(ui.agreementShown, version === '0.6.0')
      assert.ok(versions.includes(version) && !tested.has(version), '旧版本无效或重复 ' + version)
      tested.add(version)
      console.log('验证 ' + version + ' → ' + candidate)
      before =
        version === '0.4.0'
          ? { exposure: 0.27, temp: 13, sharpness: 19, noise: 0 }
          : version === '0.6.0'
            ? { exposure: 0.21, temp: -8, detail: 39, noise: 28, blue: -16 }
            : { exposure: 0.36, temp: -12, sharpness: 23, noise: 24, blue: -28 }
      initialName = '旧版婚礼 ' + version
      nextName = '新版婚礼 ' + version
      await processor(ui, true)
      await algorithms(ui, version, true)
      await ui.page.keyboard.press('4')
      await ui.page.keyboard.press('p')
      await ui.page.keyboard.press('6')
      await checkMarks(ui)
      await ui.numeric('曝光', before.exposure)
      await ui.numeric('色温', before.temp)
      if (before.noise) {
        await ui.btn('细节 · 降噪').click()
        await ui.numeric('颜色降噪', before.noise)
        if (before.detail) await ui.numeric('锐化数量', before.detail)
      }
      if (before.blue !== undefined) {
        await ui.panel('混色')
        await ui.page.getByLabel('蓝色', { exact: true }).click()
        await ui.numeric('明度', before.blue)
      }
      await ui.panel('质感')
      if (!before.detail) await ui.numeric('锐化', before.sharpness)
      await savePreset(ui, initialName)
      await mine(ui, [initialName])
      await ui.panel('质感')
      original = await ui.digest()
      await saved(ui)
    },
    executable,
  )

  await session(
    ctx,
    async (ui) => {
      // 0.6.0 already records consent to this edition of the terms.
      assert.equal(await versionOf(ui, version !== '0.6.0'), candidate)
      await expect.poll(ui.digest).toBe(original)
      await checkMarks(ui, true)
      await processor(ui)
      await algorithms(ui, version)
      await settings(ui, before)
      await ui.panel('人像')
      await expect(ui.page.locator('.portrait-models')).toContainText('轻量姿态')
      await expect(ui.page.locator('.portrait-models')).not.toContainText('合照增强')
      // Apply the old preset to a *different* photo. A title in the drawer
      // alone does not demonstrate that the old parameters are usable.
      await ui.panel('调色')
      await ui.btn(other).click()
      await mine(ui, [initialName])
      await ui.btn('应用「' + initialName + '」').click()
      await settings(ui, before)
      await ui.btn(source).click()
      await expect.poll(ui.digest).toBe(original)
      await ui.numeric('颜色降噪', 33)
      await savePreset(ui, nextName)
      updated = await ui.digest()
      assert.notEqual(updated, original)
      await saved(ui)
    },
    target,
  )

  await session(
    ctx,
    async (ui) => {
      assert.equal(await versionOf(ui, false), candidate)
      await expect.poll(ui.digest).toBe(updated)
      await checkMarks(ui, true)
      await processor(ui)
      await algorithms(ui, version)
      await settings(ui, { ...before, noise: 33 })
      await mine(ui, [initialName, nextName])
      await ui.btn(other).click()
      await settings(ui, before)
      await saved(ui)
    },
    target,
  )
  console.log(version + ' → ' + candidate + ' 协议、像素、旗标评分、预设复用、模型偏好和重启通过')
}

for (const executable of legacy) await migrate(executable)
