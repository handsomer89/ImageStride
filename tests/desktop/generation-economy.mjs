// Optional real-device check. The economy policy runs on the actual adapter,
// it does not emulate an 8 GB graphics card or a 16 GB host.
import { freemem, totalmem } from 'node:os'
import { realpath, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { expect, workspace, session } from './session.mjs'
import { pickTemplate } from './template-picker.mjs'

if (process.env.IMAGESTRIDE_TEST_GENERATION !== '1' || !process.env.IMAGESTRIDE_TEST_QWEN_INT4)
  throw Error('节省资源实测需要显式启用本机生成，并提供 INT4 补充目录。')
const folder = await realpath(process.env.IMAGESTRIDE_TEST_QWEN_INT4)
const ctx = await workspace('economy', ['segment', 'matte'])
const mib = (bytes) => Math.round(bytes / 1048576)
const evidence = { systemMiB: mib(totalmem()) }
await session(ctx, async ({ page, btn, choose, work, screenshot, profile, digest }) => {
  const initial = await digest()
  await choose([folder])
  const hw = await page.evaluate(async () => {
    const gen = window.imageStride.generation
    const settings = await gen.configure('economy')
    await gen.models('int4Folder')
    await gen.models('verify', 'turbo4')
    await gen.models('prefer', 'turbo4')
    return { device: settings.hardware.gpu, capacity: settings.hardware.vramGiB, profile: settings.plan }
  })
  assert.equal(hw.profile.id, 'economy')
  assert.equal(hw.profile.cache.mode, 'off')
  Object.assign(evidence, hw)
  await btn('AI 生成', page.locator('.tools')).click()
  const dialog = page.getByRole('dialog', { name: '生成工作流' })
  await expect(dialog.locator('.gw-engine')).toContainText('INT4')
  await pickTemplate(dialog, '服装换色')
  await dialog.getByLabel('生成分辨率').selectOption('512')
  await dialog.locator('.gw-advanced summary').click()
  await expect(dialog.getByLabel('节省显存')).toBeChecked()
  await dialog.getByLabel('每次使用随机种子').uncheck()
  await dialog.getByLabel('生成种子').fill('42')
  await expect(btn('开始生成', dialog)).toBeEnabled()
  await page.evaluate(() => {
    let last = performance.now()
    const intervals = []
    const stages = []
    const stop = window.imageStride.generation.onProgress(({ stage, elapsed, device }) => {
      if (stages.at(-1)?.stage !== stage) stages.push({ stage, elapsed, device })
    })
    const timer = setInterval(() => {
      const now = performance.now()
      intervals.push(Math.round(now - last))
      last = now
    }, 100)
    window.finishTiming = () => {
      clearInterval(timer)
      stop()
      const times = intervals.sort((a, b) => a - b)
      return {
        p95IntervalMs: times[Math.floor(times.length * 0.95)],
        maxIntervalMs: times.at(-1),
        ticks: times.length,
        stages,
      }
    }
  })
  evidence.beforeMiB = evidence.minFreeMiB = mib(freemem())
  const monitor = setInterval(() => {
    evidence.minFreeMiB = Math.min(evidence.minFreeMiB, mib(freemem()))
  }, 200)
  try {
    await btn('开始生成', dialog).click()
    await expect(dialog.locator('.gw-job')).toBeVisible()
    await expect(dialog.locator('.gw-job')).toBeHidden({ timeout: 480000 })
    Object.assign(evidence, await page.evaluate(() => window.finishTiming()))
  } finally {
    clearInterval(monitor)
  }
  assert.deepEqual(await dialog.locator('.gw-error').allTextContents(), [])
  const result = dialog.locator('[data-step=mix]')
  await expect(result).toContainText('显存分配峰值')
  evidence.result = await result.locator('p').first().innerText()
  evidence.matte = await result.locator('.gw-matte').innerText()
  const cache = await page.evaluate(async () => (await window.imageStride.generation.models('status')).cache)
  assert.equal(cache.resident, false)
  assert.equal(cache.busy, false)
  assert.equal(cache.mode, 'off')
  assert.ok(evidence.stages.some((x) => x.stage === 'sampling'))
  assert.ok(evidence.ticks > 5)
  const temp = join(profile, 'asset-cache', 'generation-temp')
  await expect.poll(() => readdir(temp).then((items) => items.length)).toBe(0)
  evidence.afterMiB = mib(freemem())
  await screenshot('economy')
  page.once('dialog', (d) => d.accept())
  await btn('关闭工作流', dialog).click()
  await expect(dialog).toBeHidden()
  assert.equal(await digest(), initial)
  await writeFile(join(work, 'economy.json'), JSON.stringify(evidence, null, 2))
  console.log('节省资源模式同图 512 档完成，模型未驻留、临时目录为空', JSON.stringify(evidence))
})
