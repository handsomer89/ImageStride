import { writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { expect, test, type Page } from '@playwright/test'
import { build } from 'vite'
import { themes, themeKey } from '../../src/features/appearance/theme'

// Exercise real styles (including the generation footer's more specific
// button rules) on a fresh offline origin. Never open the user's workspace.
const shell = `
  <body style="background:#222326">
    <div class="device-info" id="preferences" style="width:252px"></div>
    <button class="primary" id="regular">导出</button>
    <div class="gw-actions" style="width:340px"><div>
      <button class="primary is-intensive" id="load">开始生成</button>
      <button class="primary" id="add">加入项目</button>
    </div></div>
    <div class="ac-short"><button class="is-intensive" id="plain">开始</button></div>
    <nav class="panel-rail"><button class="active" id="chosen">调色</button></nav>
    <div class="fin-wheels"><button class="fin-wheel"></button></div>
    <div class="ac-hist"><button aria-pressed="true"></button><button aria-pressed="true"></button></div>
    <div class="sy-dialog"><div class="sy-footer"><button class="sy-confirm"></button></div></div>
    <div class="ex-dialog"><div class="ex-footer"><button class="ex-primary"></button></div></div>
    <div class="isv-viewer"><div class="isv-options"><button class="isv-apply"></button></div></div>
  </body>
`
let script: string, style: string
test.beforeAll(async () => {
  const entry = process.cwd().replaceAll('\\', '/') + '/src/appearance-probe.tsx'
  const result = await build({
    configFile: false,
    logLevel: 'error',
    esbuild: { jsx: 'automatic' },
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    plugins: [
      {
        name: 'appearance-probe',
        resolveId(id) {
          if (id.endsWith('appearance-probe')) return entry
        },
        load(id) {
          if (id !== entry) return
          return `
        import { createRoot } from 'react-dom/client'
        import '/src/app/studio.css'
        import '/src/app/windows.css'
        import '/src/features/develop/develop.css'
        import '/src/features/editor/sync.css'
        import '/src/features/editor/viewer.css'
        import '/src/features/export/export.css'
        import '/src/features/finishing/finishing.css'
        import '/src/features/generation/workflow.css'
        import AppearanceSettings from '/src/features/appearance/AppearanceSettings.tsx'
        createRoot(document.getElementById('preferences')).render(<AppearanceSettings/>)
      `
        },
      },
    ],
    build: {
      write: false,
      target: 'es2022',
      lib: { entry: 'appearance-probe', formats: ['iife'], name: 'appearanceProbe' },
    },
  })
  if (!Array.isArray(result)) throw Error('无法构建外观测试入口')
  const output = result[0].output
  script = output.find((item) => item.type === 'chunk')!.code
  style = output
    .map((item) => (item.type === 'asset' && item.fileName.endsWith('.css') ? String(item.source) : ''))
    .join('\n')
})
async function start(page: Page) {
  const path = test.info().outputPath('appearance.html')
  await writeFile(path, '<!doctype html><meta charset="UTF-8">' + shell)
  await page.goto(pathToFileURL(path).href)
  await page.addStyleTag({ content: style })
  await page.addScriptTag({ content: script })
  await expect(page.getByRole('radiogroup', { name: '主题色' })).toBeVisible()
}
const radio = (page: Page, name: string) => page.getByRole('radio', { name, exact: true })
function luminance(rgb: string) {
  const values = rgb
    .match(/\d+/g)!
    .slice(0, 3)
    .map((s) => Number(s) / 255)
  return values.reduce(
    (sum, x, i) =>
      sum + [0.2126, 0.7152, 0.0722][i] * (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4),
    0,
  )
}
async function contrast(page: Page, selector: string) {
  const [a, b] = await page.locator(selector).evaluate((el) => {
    const css = getComputedStyle(el)
    return [css.color, css.backgroundColor]
  })
  const left = luminance(a) + 0.05,
    right = luminance(b) + 0.05
  return Math.max(left, right) / Math.min(left, right)
}
test('外观 · 主题作用于主窗口与弹窗，红色模型按钮和调色用色不随主题变化', async ({ page }) => {
  await start(page)
  const wheel = await page.locator('.fin-wheel').evaluate((el) => getComputedStyle(el).backgroundImage)
  expect(wheel).toContain('conic-gradient')
  for (const theme of themes) {
    await radio(page, theme.label).check()
    const rgb =
      'rgb(' +
      theme.color
        .slice(1)
        .match(/../g)!
        .map((hex) => parseInt(hex, 16))
        .join(', ') +
      ')'
    for (const id of ['#regular', '#add', '.sy-confirm', '.ex-primary', '.isv-apply'])
      await expect(page.locator(id)).toHaveCSS('background-color', rgb)
    await expect(page.locator('#chosen')).toHaveCSS('color', rgb)
    for (const id of ['#load', '#plain']) {
      await expect(page.locator(id)).toHaveCSS('background-color', 'rgb(203, 62, 69)')
      await expect(page.locator(id)).toHaveCSS('color', 'rgb(255, 255, 255)')
    }
    expect(await contrast(page, '#regular')).toBeGreaterThan(7)
    expect(await contrast(page, '#load')).toBeGreaterThan(4.5)
    await expect(page.locator('.fin-wheel')).toHaveCSS('background-image', wheel)
    await expect(page.locator('.ac-hist button').last()).toHaveCSS('color', 'rgb(255, 112, 95)')
  }
  await page.locator('#load').hover()
  await expect(page.locator('#load')).toHaveCSS('background-color', 'rgb(211, 61, 67)')
  expect(await contrast(page, '#load')).toBeGreaterThan(4.5)
  expect(
    await page.locator('#preferences').evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1)
})
test('外观 · 默认葱绿，键盘切换、重开和恢复默认', async ({ page }) => {
  await start(page)
  await expect(radio(page, '葱绿')).toBeChecked()
  await radio(page, '松石').check()
  await page.keyboard.press('ArrowRight')
  await expect(radio(page, '晴蓝')).toBeChecked()
  await start(page)
  await expect(radio(page, '晴蓝')).toBeChecked()
  await page.getByRole('button', { name: '恢复默认主题色' }).click()
  await start(page)
  await expect(radio(page, '葱绿')).toBeChecked()
  expect(await page.evaluate((key) => localStorage.getItem(key), themeKey)).toBeNull()
})
test('外观 · 存储被禁用时即时切换并指出无法持久保存', async ({ page }) => {
  await page.addInitScript(() =>
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw Error('denied')
      },
    }),
  )
  await start(page)
  await radio(page, '银灰').check()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'silver')
  await expect(page.getByRole('status')).toContainText('未能保存到本机')
})
