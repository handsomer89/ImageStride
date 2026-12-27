import { expect, test } from '@playwright/test'
import { build } from 'vite'
import { createSources } from '../../desktop/hub-sources.cjs'

// Exercise the real settings popup, renderer bridge and disk store in a
// disposable Playwright directory. No catalog, Worker or user profile access.
test('共享库设置 · 双官方来源、独立统计、编辑自建来源和删除确认', async ({ page }, info) => {
  const entry = process.cwd().replaceAll('\\', '/') + '/src/hub-settings-fixture.tsx'
  const built = await build({
    configFile: false,
    logLevel: 'error',
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    esbuild: { jsx: 'automatic' },
    build: {
      write: false,
      target: 'es2022',
      lib: { entry: 'hub-settings-fixture', formats: ['iife'], name: 'HubSettingsFixture' },
    },
    plugins: [{
      name: 'hub-settings-fixture',
      resolveId(id) {
        if (id.endsWith('hub-settings-fixture')) return entry
      },
      load(id) {
        if (id !== entry) return
        return `
          import { useState } from 'react'
          import { createRoot } from 'react-dom/client'
          import '/src/app/studio.css'
          import { Popup } from '/src/app/Help'
          import Settings from '/src/features/appearance/Settings'
          function App() {
            const [page, onPage] = useState('外观')
            return <Popup title="设置" close={() => {}}>
              <Settings page={page} onPage={onPage} openModels={() => {}} openDevice={() => {}} accelerated />
            </Popup>
          }
          createRoot(document.body).render(<App />)
        `
      },
    }],
  })
  if (!Array.isArray(built)) throw Error('无法构建设置窗口')
  const store = createSources(info.outputPath('sources'))
  const requests: string[] = []
  page.on('request', (r) => requests.push(r.url()))
  await page.setViewportSize({ width: 1024, height: 668 })
  await page.setContent('<!doctype html><html lang="zh-CN"><body></body></html>')
  await page.exposeFunction('configureSources', store.configure)
  await page.addScriptTag({ content: 'window.imageStride = {hubSources: window.configureSources}' })
  for (const item of built[0].output)
    if (item.type === 'asset' && item.fileName.endsWith('.css'))
      await page.addStyleTag({ content: String(item.source) })
  await page.addScriptTag({ content: built[0].output.find((item) => item.type === 'chunk')!.code })
  const box = page.getByRole('dialog', { name: '设置' })
  const btn = (name: string) => box.getByRole('button', { name, exact: true })
  const select = (name: string) => box.getByRole('combobox', { name, exact: true })
  const preset = select('预设来源')
  const workflow = select('工作流来源')
  const name = box.getByLabel('来源名称', { exact: true })
  const url = box.getByLabel('来源地址', { exact: true })
  const stats = box.getByLabel('统计服务地址', { exact: true })
  const save = btn('保存并启用')
  const saveStats = btn('保存统计设置')
  const restoreStats = btn('恢复官方统计地址')
  const fits = async () => {
    expect(await box.locator('.modal-content').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  }

  await btn('共享库').click()
  await expect(preset).toHaveValue('cloudflare')
  await expect(workflow).toHaveValue('cloudflare')
  await expect(box).not.toContainText('恢复默认源只将所选类别')
  await expect(preset.locator('option')).toHaveText(['GitHub', 'Cloudflare'])
  await expect(workflow.locator('option')).toHaveText(['GitHub', 'Cloudflare'])
  await expect(box.getByText('官方 · 已启用统计')).toHaveCount(1)
  await expect(box.locator('.ih-description').filter({ hasText: 'GitHub' }).locator('span')).toHaveText('官方')
  await expect(btn('编辑来源「GitHub」')).toHaveCount(0)
  await expect(btn('删除来源「GitHub」')).toHaveCount(0)
  await expect(btn('删除来源「Cloudflare」')).toHaveCount(0)
  const cloud = await store.resolve('preset', 'cloudflare')
  await expect(btn('恢复预设默认源')).toBeDisabled()
  await expect(btn('恢复工作流默认源')).toBeDisabled()
  await workflow.selectOption('official')
  await expect(workflow).toHaveValue('official')
  const edit = btn('编辑来源「Cloudflare」')
  await edit.click()
  await expect(name).not.toBeEditable()
  await expect(url).not.toBeEditable()
  await expect(select('保存后启用')).toHaveCount(0)
  await expect(stats).toHaveValue(cloud.url)
  await expect(restoreStats).toBeDisabled()
  await expect(saveStats).toBeInViewport({ ratio: 0.98 })
  await expect(box).toContainText('不发送照片或提示词')
  await btn('清空统计服务地址').click()
  await saveStats.click()
  await expect(box.getByText('官方 · 仅本机排名')).toHaveCount(1)
  await expect(preset).toHaveValue('cloudflare')
  await expect(workflow).toHaveValue('official')
  await edit.click()
  await expect(stats).toHaveValue('')
  await stats.fill('https://stats.example.org')
  await saveStats.click()
  await edit.click()
  await expect(stats).toHaveValue('https://stats.example.org/')
  await restoreStats.click()
  await expect(stats).toHaveValue(cloud.url)
  await saveStats.click()
  await expect(preset).toHaveValue('cloudflare')
  await expect(workflow).toHaveValue('official')
  await edit.click()
  await expect(stats).toHaveValue(cloud.url)
  await btn('取消').click()
  await btn('恢复工作流默认源').click()
  await expect(workflow).toHaveValue('cloudflare')

  await btn('新增来源').click()
  await name.fill('工作室')
  await url.fill('https://github.com/example/library')
  await select('保存后启用').selectOption('workflow')
  await box.getByText('高级 · 统计服务').click()
  await expect(restoreStats).toHaveCount(0)
  await expect(stats).toHaveValue('')
  await stats.fill('http://stats.example.org')
  await save.click()
  await expect(box.getByRole('alert')).toContainText('HTTPS')
  await expect(box.getByRole('alert')).toBeInViewport({ ratio: 0.98 })
  await expect(name).toHaveValue('工作室')
  await expect(url).toHaveValue('https://github.com/example/library')
  await expect(select('保存后启用')).toHaveValue('workflow')
  await stats.fill('https://stats.example.org')
  await save.click()
  await expect(workflow.locator('option:checked')).toHaveText('工作室')
  await expect(preset).toHaveValue('cloudflare')
  await expect(box).toContainText('https://raw.githubusercontent.com/example/library/main/')
  await preset.selectOption({ label: '工作室' })
  await expect(btn('恢复预设默认源')).toBeEnabled()
  await btn('编辑来源「工作室」').click()
  await expect(box).toContainText('两个共享库')
  await expect(stats).toHaveValue('https://stats.example.org/')
  await page.setViewportSize({ width: 820, height: 490 })
  const long = '光影'.repeat(32)
  await name.fill(long)
  await url.fill('https://assets.example.org/' + 'studio/'.repeat(50))
  await fits()
  await save.scrollIntoViewIfNeeded()
  await expect(save).toBeInViewport({ ratio: 0.98 })
  await save.click()
  await expect(workflow.locator('option:checked')).toHaveText(long)
  await expect(preset.locator('option:checked')).toHaveText(long)
  await fits()
  await btn('恢复工作流默认源').click()
  await expect(workflow).toHaveValue('cloudflare')
  await expect(preset.locator('option:checked')).toHaveText(long)
  const remove = btn('删除来源「' + long + '」')
  await remove.click()
  await fits()
  await btn('取消').click()
  await remove.click()
  await btn('确认删除').click()
  await expect(preset).toHaveValue('cloudflare')
  await expect(workflow.locator('option')).toHaveText(['GitHub', 'Cloudflare'])
  expect((await store.configure()).active.model).toBe('official')
  expect(requests).toEqual([])
})
