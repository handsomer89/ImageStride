// Explicit opt-in, local weights only. Do not alter the user's default
// variant or model folders. Test only a synthetic photo in a fresh profile.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { realpath, writeFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { expect, root, session, workspace } from './session.mjs'

if (process.env.IMAGESTRIDE_TEST_GENERATION !== '1' || !process.env.IMAGESTRIDE_TEST_QWEN_INT4)
  throw Error('仅供本机 CUDA 验收，请先启用生成验收并设置 IMAGESTRIDE_TEST_QWEN_INT4 目录。')
const folder = await realpath(process.env.IMAGESTRIDE_TEST_QWEN_INT4)
const files = ['qwen_image_2.1_turbo_int4_convrot.safetensors', 'qwen3vl_8b_int4_convrot.safetensors']
async function fingerprints() {
  return Promise.all(
    files.map(async (file, i) => {
      const s = await stat(join(folder, file)).catch(() =>
        stat(join(folder, i ? 'text_encoders' : 'diffusion_models', file)),
      )
      return [s.size, s.mtimeMs, s.ino]
    }),
  )
}
const unmodified = await fingerprints()
const ctx = await workspace('precision', ['segment', 'matte'])
const details = {
  original: { label: '原图' },
  focus: { x: 0.55, y: 0.78 },
  note: '千问 2.1 Turbo，内置服装换色，固定种子 42、768 档、8 步、融合 100%。第 3、4 张仅改变分段加载。对照衣领、袖口和纹理。',
}
async function open(page, btn) {
  await btn('模型中心', page.locator('.head-right')).click()
  const center = page.locator('.model-center')
  await btn('生成模型', center).click()
  await expect(center.locator('.qgm-file')).toHaveCount(3)
  return center
}
await session(ctx, async ({ page, btn, digest, choose, work, screenshot }) => {
  const initial = await digest()
  const models = await open(page, btn)
  const variants = models.locator('.qgm-variants button')
  await expect(variants.first()).toContainText('默认')
  const verify = async () => {
    const ready = models.locator('.qgm-file [data-state=ready]')
    if ((await ready.count()) !== 3) await btn('校验已有文件', models).click()
    await expect(ready).toHaveCount(3, { timeout: 150000 })
  }
  await verify()
  await variants.nth(1).click()
  await choose([folder])
  await btn('关联 INT4 文件夹', models).click()
  await expect(btn('解除 INT4 关联', models)).toBeVisible()
  await verify()
  await expect(variants.first()).toContainText('默认')
  await screenshot('linked-int4')
  await btn('关闭', models).click()
  await btn('生成工作流', page.locator('.tools')).click()
  const dlg = page.getByRole('dialog', { name: '生成工作流' })
  const click = (name) => btn(name, dlg).click()
  const engine = dlg.locator('.gw-engine')
  await expect(engine).toContainText('INT8')
  await dlg.getByLabel('选择生成模板').selectOption({ label: '服装换色' })
  await dlg.getByLabel('生成分辨率').selectOption('768')
  await dlg.locator('.gw-advanced summary').click()
  await dlg.getByLabel('每次使用随机种子').uncheck()
  await dlg.getByLabel('生成种子').fill('42')
  const compact = dlg.getByLabel('节省显存')
  await compact.uncheck()
  const time = []
  let base
  const capture = async (key, index) => {
    const str = await dlg
      .locator('.gw-frame canvas')
      .nth(index)
      .evaluate((c) => c.toDataURL('image/png'))
    const bytes = Buffer.from(str.split(',')[1], 'base64')
    await writeFile(join(work, key + '.png'), bytes)
    return PNG.sync.read(bytes)
  }
  for (const [key, label] of [
    ['classic', 'INT8'],
    ['neural', 'INT4'],
    ['hybrid', 'INT4 · 节省显存'],
  ]) {
    if (key === 'neural') {
      await click('管理生成模型')
      const popup = page.getByRole('dialog', { name: '管理生成模型' })
      await popup.locator('.qgm-variants button').nth(1).click()
      await btn('使用此方案', popup).click()
      await expect(engine).toContainText('INT4')
    }
    if (key === 'hybrid') await compact.check()
    await expect(dlg.getByLabel('生成种子')).toHaveValue('42')
    await expect(dlg.getByLabel('生成分辨率')).toHaveValue('768')
    await expect(compact).toBeChecked({ checked: key === 'hybrid' })
    const go = btn(key === 'classic' ? '开始生成' : '再生成', dlg)
    await expect(go).toBeEnabled()
    assert.equal(await go.evaluate((b) => getComputedStyle(b).backgroundColor), 'rgb(203, 62, 69)')
    await go.click()
    await expect(dlg.locator('.gw-job')).toBeVisible()
    await expect(dlg.locator('.gw-job')).toBeHidden({ timeout: 420000 })
    assert.equal(
      await dlg
        .locator('.gw-error')
        .innerText({ timeout: 400 })
        .catch(() => ''),
      '',
    )
    await expect(btn('加入项目', dlg)).toBeVisible()
    await expect(dlg.getByRole('slider', { name: '融合强度' })).toHaveValue('100')
    const status = await dlg.locator('.gw-section[data-step=mix] p').first().innerText()
    const matte = await dlg.locator('.gw-matte').innerText()
    const values = status.match(/([0-9.]+) 秒.+?([0-9.]+) GiB/)
    assert.ok(values, status)
    const ms = Math.round(Number(values[1]) * 1000)
    const peakGiB = Number(values[2])
    if (!base) base = await capture('original', 0)
    const output = await capture(key, 1)
    assert.deepEqual([output.width, output.height], [base.width, base.height])
    let changedPixels = 0,
      protectedChanges = 0
    for (let j = 0; j < base.data.length; j += 4) {
      if (output.data.readUInt32LE(j) !== base.data.readUInt32LE(j)) {
        changedPixels++
        if (j < base.data.length * 0.24) protectedChanges++
      }
    }
    assert.ok(changedPixels > 1000)
    assert.equal(protectedChanges, 0)
    time.push({ key, label, ms, peakGiB, changedPixels, protectedChanges, matte })
    details[key] = { label: label + ' · ' + peakGiB + ' GiB', changedPixels, ms }
    console.log(label, status, matte, changedPixels)
    await screenshot('precision-' + key)
  }
  await writeFile(join(work, 'measurements.json'), JSON.stringify(time, null, 2))
  await writeFile(join(work, 'metrics.json'), JSON.stringify(details, null, 2))
  execFileSync(process.execPath, [join(root, 'tests/desktop/compare-report.mjs'), work])
  page.once('dialog', (d) => d.accept())
  await click('关闭工作流')
  await expect(dlg).toBeHidden()
  assert.equal(await digest(), initial)
  const reopened = await open(page, btn)
  await expect(variants.first()).toContainText('默认')
  await variants.nth(1).click()
  await btn('设为默认', reopened).click()
  await expect(variants.nth(1)).toContainText('默认')
  await btn('关闭', reopened).click()
})
await session(ctx, async ({ page, btn }) => {
  const models = await open(page, btn)
  const variants = models.locator('.qgm-variants button')
  await expect(variants.nth(1)).toContainText('默认')
  await expect(btn('更换 INT4 文件夹', models)).toBeVisible()
  await variants.first().click()
  await btn('设为默认', models).click()
  await expect(variants.first()).toContainText('默认')
  await variants.nth(1).click()
  await btn('解除 INT4 关联', models).click()
  await expect(btn('关联 INT4 文件夹', models)).toBeVisible()
  await variants.first().click()
  await expect(models.locator('.qgm-file [data-state=available],.qgm-file [data-state=ready]')).toHaveCount(3)
  await btn('关闭', models).click()
  assert.deepEqual(await fingerprints(), unmodified)
  console.log('同指令、同种子 INT8 与两种 INT4 设置验收通过，独立文件夹、默认方案持久化与只读解除关联通过')
})
