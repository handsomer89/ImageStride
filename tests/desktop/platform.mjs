// Test the packaged application, including the AppImage's extracted AppRun.
// All data are generated and consent applies only to a disposable profile.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, writeFile, readFile, stat } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { _electron, expect as baseExpect } from '@playwright/test'
import { acceptAgreement, editorArgs, openTestProject } from './accept-agreement.mjs'
import { makeDng } from '../fixtures/dng.mjs'

const expect = baseExpect.configure({ timeout: 20000 })
const root = fileURLToPath(new URL('../../', import.meta.url))
const local = join(root, '.local')
await mkdir(local, {recursive:true})
assert.equal(relative(await realpath(root),await realpath(local)), '.local')
const folder = await mkdtemp(join(local, 'platform-'))
console.log('Isolated run', folder)
const data = makeDng(6, 320, 240)
const file = join(folder, '照片 #1.DNG')
await writeFile(file, data)
const executablePath = resolve(process.argv[2])
const win = process.platform === 'win32'
const mac = process.platform === 'darwin'
const profile = join(folder, '资料 profile')
async function launch(stage) {
  const application = await _electron.launch({
    executablePath, cwd:root, timeout:45000,
    args: editorArgs(profile, executablePath, stage === 'open' && !mac ? [pathToFileURL(file).href] : []),
  })
  const errors = []
  try {
    const page = await application.firstWindow()
    page.setDefaultTimeout(20000)
    page.on('pageerror', error => errors.push(error.message))
    // Observe both browser and utility requests made through Electron.
    await application.evaluate(({ app, session }) => {
      if (!app.isPackaged) throw Error('Packaged application required')
      globalThis.externalRequests = 0
      session.defaultSession.webRequest.onBeforeRequest({ urls:['https://*/*','http://*/*'] }, (_r, next) => {
        globalThis.externalRequests++
        next({cancel:true})
      })
    })
    await page.setViewportSize({width:1400,height:920})
    const first = stage === 'choose'
    assert.equal(await acceptAgreement(page, application, {keepChooser:true}), first)
    await expect(page.locator('html')).toHaveAttribute('data-platform',process.platform)
    const box = page.locator('dialog[open]').filter({has:page.locator('.mc-bundles')})
    const btn = (name, scope=page) => scope.getByRole('button',{name,exact:typeof name === 'string'})
    if (first) {
      if (win) {
        await openTestProject(page)
        await page.locator('.is-settings').click()
        await btn('常用模型').click()
      }
      await expect(box).toBeVisible()
      for (const name of ['轻量模型','精细模型']) await expect(btn(name,box)).toHaveAttribute('aria-pressed','false')
      await expect(btn('暂不下载',box)).toBeInViewport()
      await box.screenshot({path:join(folder,'models.png')})
      for (const [name,count] of [['轻量模型',6],['精细模型',8]]) {
        await btn(name,box).click()
        await expect(box.locator('.mc-quick li')).toHaveCount(count)
        await expect(box.locator('.mc-quick .primary')).toContainText(/MiB|GiB/)
      }
      await btn('暂不下载',box).click()
      await expect(box).toBeHidden()
      if (!win) await openTestProject(page)
      await page.locator('.is-settings').click()
      await btn('高级设置').click()
      await btn('GPU 加速').click()
      const dialog=page.getByRole('dialog',{name:'硬件加速',exact:true})
      const picker=dialog.getByLabel('常规 AI 设备')
      await expect(picker).toBeEnabled()
      await expect(picker).toHaveValue('auto')
      if (mac) {
        await expect(dialog.locator('.vision-device')).not.toContainText('CUDA')
      } else {
        const install=btn(/^检测并下载/,dialog)
        await expect(install).toBeVisible()
        // No network confirmation on a machine without NVIDIA prerequisites.
        if (process.env.IMAGESTRIDE_TEST_NO_CUDA === '1') {
          await install.click()
          await expect(dialog).toContainText('尚未下载')
          await expect(picker).not.toContainText('CUDA')
        }
      }
      await dialog.screenshot({path:join(folder,'backend.png')})
      await picker.selectOption('cpu')
      await expect(dialog).toContainText('常规 AI 使用 CPU')
      await picker.selectOption('auto')
      await page.keyboard.press('Escape')
    } else {
      if (mac && stage === 'open') await application.evaluate(({app},path) =>
        app.emit('open-file',{preventDefault() {}},path), file)
      if (stage === 'open') {
        const create = page.getByRole('dialog', {name:'新建项目'})
        await expect(create.getByLabel('项目名称')).toHaveValue('照片 #1')
        await btn('创建项目', create).click()
      } else await openTestProject(page)
      await expect(page.locator('.isv-meta')).toContainText('照片 #1.DNG')
      await expect(page.locator('.isv-meta')).toContainText('240 × 320')
      // Keep the real machine's memory decision on open and reopen. Only
      // accept a fallback backed by the editor's RAW memory diagnostic.
      const status = page.locator('.isv-precision')
      const testBudgets = process.env.IMAGESTRIDE_TEST_PREVIEW_BUDGETS === '1'
      await expect(status).toHaveAttribute('title', testBudgets ? /高精度|^普通处理 · 可用内存不足$/ : /高精度/)
      if ((await status.getAttribute('title')) === '普通处理 · 可用内存不足') {
        await expect.poll(async () => {
          const {events} = await page.evaluate(() => window.imageStride.diagnostics('view'))
          return events.map(line => JSON.parse(line)).some(row =>
            row.event === 'precision.limited' && row.reason === 'memory' && row.format === 'raw')
        }).toBe(true)
        console.log(stage, 'RAW memory fallback confirmed')
      }
      await expect(box).toHaveCount(0)
      if (stage === 'reopen') {
        await page.locator('.is-settings').click()
        await btn('常用模型').click()
        await expect(btn('精细模型',box)).toHaveAttribute('aria-pressed','true')
        await page.keyboard.press('Escape')
      }
    }
    assert.equal(await application.evaluate(() => globalThis.externalRequests), 0)
    assert.deepEqual(errors,[])
    console.log(stage,'OK')
  } catch (error) {
    await application.firstWindow().then(page=>page.screenshot({path:join(folder,'failure.png')})).catch(()=>{})
    throw error
  } finally {await application.close()}
}
for (const stage of ['choose','open','reopen']) await launch(stage)
if (!win) assert.equal((await stat(join(profile,'model-selection-seen.txt'))).mode & 0o077,0)
assert.deepEqual(await readFile(file),data)
