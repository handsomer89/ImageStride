import { session, workspace, expect } from './session.mjs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
const ctx = await workspace('help-local')
await session(ctx, async ({ app }) => {
  const helper = app.waitForEvent('window')
  await app.evaluate(({BrowserWindow}) => {
    const win = new BrowserWindow({show: false, width: 1220, height: 800, webPreferences: {sandbox:true, contextIsolation:true, nodeIntegration:false}})
    void win.loadURL('about:blank')
  })
  const page = await helper
  const unexpected = []
  page.on('request', request => { if (!request.url().startsWith('file:')) unexpected.push('network') })
  page.on('pageerror', e=> unexpected.push(e.message))
  const url = pathToFileURL(resolve('dist/windows/help/index.html')).href
  await page.goto(url)
  await expect(page.locator('#quickstart')).toBeVisible()
  const search = page.locator('[role=combobox]').first()
  const result = []
  for (const [keyword,id] of [['自动选择精度 TIFF','precision-export'],['原片检查 512 640','precision-preview'],['Automatic precision WebGPU','precision-english'],
    ['8 位局部素材 景深','precision-limits'], ['DRUNet Denoise overlays','precision-english'],
    ['明度曲线 保色','luma-curve'], ['Luma curve histogram','luma-english']]) {
    await search.fill(keyword)
    await search.press('Enter')
    await page.locator('#outline a[href="#'+id+'"]').click()
    await expect(page.locator('#'+id)).toBeInViewport()
    result.push(id)
  }
  const audit = await page.evaluate(()=> {
    const ids = [...document.querySelectorAll('[id]')].map(x=>x.id)
    return {duplicates: ids.length - new Set(ids).size, broken: [...document.links].filter(a=>!document.getElementById(a.hash.slice(1))).length, chapters: document.querySelectorAll('article').length}
  })
  console.log('file://', result, audit, unexpected)
  assert.deepEqual(unexpected,[])
  assert.equal(audit.duplicates+audit.broken,0)
  await page.close()
})
