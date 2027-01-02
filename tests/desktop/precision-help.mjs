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
  const { version, folder } = await app.evaluate(({app}) => ({
    version: app.getVersion(),
    folder: app.isPackaged ? process.resourcesPath : 'dist/windows',
  }))
  const url = pathToFileURL(resolve(folder, 'help/index.html')).href
  await page.goto(url)
  await expect(page.locator('#quickstart')).toBeVisible()
  await expect(page.locator('#help-version')).toHaveText(version)
  assert.ok((await page.title()).includes('ImageStride ' + version))
  const search = page.locator('[role=combobox]').first()
  const result = []
  for (const [keyword,id] of [['自动选择精度 TIFF','precision-export'],['高精度工作图 物理像素','precision-preview'],['自动高清与实际像素','preview-quality'],['Automatic precision WebGPU','precision-english'],
    ['8 位局部素材 景深','precision-limits'], ['DRUNet Denoise overlays','precision-english'],
    ['千问 迁移模型','model-folders'], ['Move models Qwen','model-folders-english'],
    ['增量保存','projects'], ['分块写入','batch'], ['旧迁移副本','storage'],
    ['明度曲线 保色','luma-curve'], ['Luma curve histogram','luma-english']]) {
    await search.fill(keyword)
    await search.press('Enter')
    if (['projects', 'batch', 'storage'].includes(id)) {
      // Chapter hits open directly. The secondary outline links only to
      // subheadings, so verify the navigation state and visible text match.
      await expect(page.locator('#groups a[href="#'+id+'"]')).toHaveAttribute('aria-current', 'page')
      const hit = page.locator('#'+id+' mark').first()
      await expect(hit).toHaveText(keyword)
      await expect(hit).toBeInViewport()
    } else {
      await page.locator('#outline a[href="#'+id+'"]').click()
      await expect(page.locator('#'+id)).toBeInViewport()
    }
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
