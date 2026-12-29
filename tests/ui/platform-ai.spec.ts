import { test, expect } from '@playwright/test'
import { buildReactFixture } from './react-fixture'

// Exercise the real device panel and persisted preferences with a local
// bridge fixture. The native confirmation and package checks are unit-tested.
test('常规 AI 设备 · 下载可取消，CUDA 与 DirectML 独立选择，CoreML 不显示 GPU 编号', async ({ page }) => {
  const bundle = await buildReactFixture('vision-device-fixture', 'VisionFixture', `
    import { createRoot } from 'react-dom/client'
    import '/src/app/studio.css'
    import VisionDevice from '/src/features/appearance/VisionDevice'
    createRoot(document.body).render(<div className="device-info"><VisionDevice enabled /></div>)
  `)
  await page.route('https://studio.test/', (route) => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><html><body></body></html>',
  }))
  await page.goto('https://studio.test/')
  await page.setViewportSize({ width: 420, height: 740 })
  let platform = 'win32'
  let attempts = 0
  let status = 'missing'
  const first = Promise.withResolvers<void>()
  await page.exposeFunction('visionRuntime', async (action: string) => {
    if (platform === 'darwin') return
    if (action === 'install') {
      status = 'downloading'
      if (++attempts === 1) await first.promise
      else status = 'ready'
    }
    if (action === 'cancel') {
      status = 'missing'
      first.resolve()
    }
    return { state: status, size: 153, percent: status === 'downloading' ? 37 : 0 }
  })
  await page.exposeFunction('modelAdapters', async () => {
    if (platform === 'darwin') return [{ key: 'coreml', provider: 'coreml', gpu: 'Apple Silicon', deviceId: 0 }]
    const card = { gpu: 'NVIDIA RTX 4070', deviceId: 0, vramGiB: 8, sharedGiB: 4 }
    const direct = { ...card, key: 'dxgi' }
    return status === 'ready' ? [direct, { ...card, key: 'cuda-card', provider: 'cuda' }] : [direct]
  })
  async function render() {
    await page.addScriptTag({ content: 'window.imageStride = { modelAdapters, visionRuntime }' })
    await page.addStyleTag({ content: bundle.style })
    await page.addScriptTag({ content: bundle.script })
  }
  await render()
  const choice = page.getByRole('combobox')
  await expect(choice.locator('option')).toHaveCount(3)
  const install = page.getByRole('button', { name: '检测并下载（153 MiB）' })
  expect(attempts).toBe(0)
  await install.click()
  await expect(page.getByText(/37%/)).toBeVisible()
  await page.getByRole('button', { name: '取消' }).click()
  await install.click()
  await expect(choice.locator('option')).toHaveCount(4)
  await choice.selectOption('cuda-card')
  await expect(page.getByRole('status').first()).toContainText('CUDA · GPU 0')
  await page.evaluate(() => localStorage.setItem('imagestride.language', 'en-US'))
  await page.reload()
  await render()
  await expect(choice).toHaveValue('cuda-card')
  await expect(page.getByRole('button', { name: 'Detect again' })).toBeVisible()
  await expect(page.locator('.vision-device')).not.toContainText(/\p{Script=Han}/u)
  await choice.selectOption('dxgi')
  await expect(page.getByRole('status').first()).toContainText('DirectML · GPU 0')
  await choice.selectOption('cpu')
  await expect(page.getByRole('status').first()).toContainText('CPU')
  platform = 'darwin'
  await page.reload()
  await render()
  await choice.selectOption('coreml')
  await expect(page.getByRole('status').first()).toContainText('CoreML')
  await expect(page.locator('.vision-device')).not.toContainText('GPU 0')
  await expect(page.locator('.vision-device')).not.toContainText('NVIDIA')
})
