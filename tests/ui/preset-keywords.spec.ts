import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'
import { build } from 'vite'

// The same recipe is used in all three dialogs. No image loads, model calls,
// desktop library or GitHub requests are needed to test the exported fields.
const fixture = `
  import { useState } from 'react'
  import { createRoot } from 'react-dom/client'
  import '/src/app/studio.css'
  import '/src/features/presets/lookBook.css'
  import { serializePreset } from '/src/core/presetFiles'
  import { emptyShelf } from '/src/core/presets/library'
  import { ItemDialog, PackDialog } from '/src/features/presets/LibraryDialogs'
  import PreviewExport from '/src/features/presets/PreviewExport'
  const source = Object.freeze({name:'夜景人像',values:{temp:-18}})
  const saved = Object.freeze({name:'婚礼暖调', values:{temp:8}, keywords:['旧词','RAW'], hubCode:'IS2.P.warm.1'})
  const silent = Object.freeze({name:'室外', values:{temp:5}, keywords:[]})
  const presets = [source, saved, silent]
  const shelf = {...emptyShelf(),folders:['试拍']}
  const items = presets.map((preset,index)=>({id:'m/'+index,folder:'试拍',kind:'color',preset,index}))
  function Host() {
    const [mode,show] = useState('')
    const [result,report] = useState(null)
    const close = () => show('')
    function done(preset) { report(preset); close() }
    return <>
      <button onClick={()=>show('single')}>单款</button>
      <button onClick={()=>show('manage')}>管理</button>
      <button onClick={()=>show('pack')}>整包</button>
      <output hidden>{JSON.stringify(result)}</output>
      {mode==='single' && <PreviewExport preset={source} folder="试拍" close={close}
        save={p=>done(JSON.parse(serializePreset(p)).preset)} />}
      {mode==='manage' && <ItemDialog item={items[1]} presets={presets} shelf={shelf} close={close}
        save={r=>done(r.presets[1])} add={entries=>done(entries[0].preset)} />}
      {mode==='pack' && <PackDialog items={items} close={close} done={close} />}
    </>
  }
  createRoot(document.body).render(<Host/>)
`
let js: string, css: string
test.beforeAll(async () => {
  const file = process.cwd().replaceAll('\\', '/') + '/src/keyword-fixture.tsx'
  const result = await build({
    configFile: false,
    logLevel: 'error',
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    esbuild: { jsx: 'automatic' },
    build: { write: false, target: 'es2022', lib: { entry: 'keyword-fixture', formats: ['iife'], name: 'Keywords' } },
    plugins: [
      {
        name: 'keyword-fixture',
        resolveId: (id) => id.endsWith('keyword-fixture') ? file : undefined,
        load: (id) => id === file ? fixture : undefined,
      },
    ],
  })
  if (!Array.isArray(result)) throw Error('未能构建关键词测试入口')
  const parts = result[0].output
  js = parts.find((p) => p.type === 'chunk')!.code
  css = parts.map((p) => p.type === 'asset' && p.fileName.endsWith('.css') ? p.source : '').join('\n')
})
test.beforeEach(async ({ page }) => {
  // Use a secure, intercepted origin for the native pack checksum API.
  await page.route('https://keywords.invalid/', (route) => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><body></body></html>',
  }))
  await page.goto('https://keywords.invalid/')
  await page.addStyleTag({ content: css })
  await page.addScriptTag({ content: js })
})

function controls(page: Page) {
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  return {
    button,
    click: (name: string) => button(name).click(),
    tags: page.locator('.lb-keyword-box button'),
    field: page.getByRole('textbox', { name: '关键词', exact: true }),
    result: async () => JSON.parse((await page.locator('output').textContent())!),
  }
}

test('单款导出 · 建议、分隔符、限长、去重、快捷删除和未确认的最后一个词', async ({ page }) => {
  await page.setViewportSize({ width: 840, height: 490 })
  const { button, click, field, tags, result } = controls(page)
  await click('单款')
  await expect(button('移除关键词「试拍」')).toBeVisible()
  await expect(button('移除关键词「冷调」')).toBeVisible()
  await click('移除关键词「冷调」')
  await field.fill('冷')
  await click('添加关键词「冷调」')
  await expect(button('移除关键词「冷调」')).toBeVisible()
  await click('清空关键词')
  await field.fill('胶片，RAW、raw;电影#')
  await expect(tags).toHaveText(['胶片', 'RAW', '电影'])
  await field.press('Backspace')
  await expect(tags).toHaveText(['胶片', 'RAW'])
  await field.fill('婚礼')
  await field.press('Enter')
  await expect(tags).toHaveText(['胶片', 'RAW', '婚礼'])
  await click('清空关键词')
  await field.fill('a b c d e f g h i j k l m,')
  await expect(tags).toHaveCount(12)
  await expect(page.getByRole('alert')).toContainText('12')
  await click('清空关键词')
  await field.fill('12345678901234567')
  await expect(page.getByRole('alert')).toContainText('16')
  await expect(button('保存 ISLOOK')).toBeDisabled()
  await field.fill('1234567890123456')
  await field.press(',')
  await field.fill('柔和')
  await expect(button('保存 ISLOOK')).toBeInViewport()
  await click('保存 ISLOOK')
  expect((await result()).keywords).toEqual(['1234567890123456', '柔和'])
})

test('关键词输入 · 中文候选确认不提交，长标签换行后输入框仍可见', async ({ page }) => {
  const { click, field, tags } = controls(page)
  await page.setViewportSize({ width: 840, height: 490 })
  await click('单款')
  await click('清空关键词')
  await field.dispatchEvent('compositionstart')
  await field.fill('降噪')
  await field.press('Enter')
  await expect(tags).toHaveCount(0)
  await field.dispatchEvent('compositionend', { data: '降噪' })
  await field.press('Enter')
  await expect(tags).toHaveText(['降噪'])
  await field.fill(Array.from({ length: 11 }, (_, i) => '暖调人像室内婚礼合照去噪样本' + i).join('，') + '，')
  await expect(tags).toHaveCount(12)
  expect(await field.evaluate((input) => {
    const rect = input.getBoundingClientRect()
    const parent = input.parentElement!.getBoundingClientRect()
    return rect.top >= parent.top && rect.bottom <= parent.bottom
  })).toBe(true)
  await field.press('Backspace')
  await expect(tags).toHaveCount(11)
})

test('管理预设 · 编辑或清空关键词时解除原口令，未编辑时保留', async ({ page }) => {
  const { click, field, tags, result } = controls(page)
  await click('管理')
  await expect(tags).toHaveText(['旧词', 'RAW'])
  await click('保存')
  expect((await result()).hubCode).toBe('IS2.P.warm.1')
  await click('管理')
  await click('清空关键词')
  await click('保存')
  expect((await result()).keywords).toEqual([])
  expect((await result()).hubCode).toBeUndefined()
  await click('管理')
  await field.fill('胶片')
  await click('另存副本')
  expect((await result()).keywords).toEqual(['旧词', 'RAW', '胶片'])
  expect((await result()).hubCode).toBeUndefined()
})

test('批量导出 · 每款独立，取消与切换预览不影响已保存关键词', async ({ page }) => {
  const { click, tags, field } = controls(page)
  await click('整包')
  await page.locator('.lb-pack-previews summary').click()
  await click('编辑「婚礼暖调」关键词和预览图')
  await expect(tags).toHaveText(['旧词', 'RAW'])
  await click('清空关键词')
  await click('完成')
  await page.getByLabel('包含预览图').uncheck()
  await click('编辑「婚礼暖调」关键词')
  await expect(tags).toHaveCount(0)
  await click('添加建议关键词')
  await expect(tags.first()).toBeVisible()
  await page.getByRole('dialog', { name: '设置关键词' }).getByRole('button', { name: '取消' }).click()
  await click('编辑「婚礼暖调」关键词')
  await expect(tags).toHaveCount(0)
  await field.fill('只在包内')
  await click('完成')
  const pending = page.waitForEvent('download')
  await click('导出 3 款')
  const pack = JSON.parse(await readFile(await (await pending).path(), 'utf8'))
  expect(pack.entries[0].preset.keywords).toEqual(expect.arrayContaining(['夜景人像', '试拍', '冷调']))
  expect(pack.entries[1].preset.keywords).toEqual(['只在包内'])
  expect(pack.entries[1].preset.hubCode).toBeUndefined()
  expect(pack.entries[2].preset.keywords).toEqual([])
})
