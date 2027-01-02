// node tests/desktop/precision-recovery.mjs -  (local DRUNet, no downloads)
// The real IPC queue sees a timeout and two cancellations. Only the selected
// replies are controlled. Every successful AI pass uses the installed model.
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { makeDng } from '../fixtures/dng.mjs'
import { openTestProject } from './accept-agreement.mjs'
import { expect, openModels, session, workspace } from './session.mjs'

const ctx = await workspace('precision-recovery', ['drunet'])
const names = ['grade.dng', 'other.dng']
const files = names.map(name => join(ctx.work, name))
await writeFile(files[0], makeDng(1, 864, 576))
await writeFile(files[1], makeDng(1, 720, 480))

await session(ctx, async ({ app, page, btn, panel, numeric, choose, openDevelop, digest }) => {
  const status = page.locator('.isv-precision')
  const progress = page.locator('.stage-progress')
  const group = page.locator('.ac-panel')
  const ready = async (index = 0) => {
    await expect(page.locator('.isv-meta')).toContainText(names[index])
    await expect(status).toHaveAttribute('title', /高精度/)
    await expect(status).toHaveAttribute('aria-busy', 'false')
    await expect(progress).toBeHidden()
  }
  const select = async index => {
    await btn(names[index], page.locator('.fs-root')).click()
    await ready(index)
  }
  const reads = { raw: 0, ordinary: 0 }
  page.on('request', req => {
    const path = new URL(req.url()).pathname
    if (path.startsWith('/linear/')) reads.raw++
    if (path.startsWith('/photo/')) reads.ordinary++
  })
  await app.evaluate(({ utilityProcess }) => {
    const fork = utilityProcess.fork
    const probe = globalThis.denoiseTest = { next: '', calls: 0 }
    utilityProcess.fork = function (...args) {
      const worker = fork.apply(this, args)
      if (!String(args[0]).endsWith('worker.cjs')) return worker
      const post = worker.postMessage.bind(worker)
      worker.postMessage = data => {
        if (data.task !== 'denoise') return post(data)
        probe.calls++
        const action = probe.next
        probe.next = ''
        if (action === 'timeout') worker.emit('message', { error: '推理超时' })
        else if (action !== 'hold') return post(data)
      }
      return worker
    }
  })
  const calls = () => app.evaluate(() => globalThis.denoiseTest.calls)
  const inject = next => app.evaluate((_, action) => { globalThis.denoiseTest.next = action }, next)
  await choose(files)
  await page.keyboard.press('Control+o')
  await ready()
  await expect(btn('停止后续导入')).toBeHidden()
  const dialog = await openModels(page)
  await btn('算法选择', dialog).click()
  await btn('DRUNet', dialog).click()
  await btn('关闭', dialog).click()
  await openDevelop('细节 · 降噪')
  await numeric('色温', 4)
  await numeric('曝光', 1.11)
  await numeric('阴影', -38)
  await numeric('对比度', 3)
  await ready()
  const before = await digest()
  const baseline = { ...reads }
  await inject('timeout')
  await btn('AI 降噪', group).click()
  await expect(progress).toContainText('AI 降噪超时，预览尚未更新')
  await expect(progress).not.toContainText('studio:inference')
  await expect(status).toHaveAttribute('title', /高精度/)
  assert.equal(await digest(), before)
  assert.equal(await calls(), 1)
  await btn('重试', progress).click()
  await ready()
  const edited = await digest()
  assert.notEqual(edited, before)
  assert.deepEqual(reads, baseline)
  assert.equal(await calls(), 2)
  console.log('超时不更换 RAW 显影路径，同图重试复用工作图')

  await select(1)
  const warm = { ...reads }
  await select(0)
  assert.equal(await digest(), edited)
  await numeric('对比度', 4)
  await ready()
  assert.notEqual(await digest(), edited)
  await numeric('对比度', 3)
  await ready()
  assert.equal(await digest(), edited)
  assert.equal(await calls(), 2)
  assert.deepEqual(reads, warm)
  console.log('切回后调色和降噪逐像素复现，调整对比度没有重读或重推理')

  await btn('经典', group).click()
  await ready()
  const classic = await digest()
  await panel('历史')
  const log = page.locator('.log button')
  const ai = log.filter({ hasText: 'AI 降噪' }).first()
  // A warm history hit must not enter the IPC queue at all.
  await ai.click()
  await ready()
  assert.equal(await digest(), edited)
  assert.equal(await calls(), 2)
  await log.filter({ hasText: '经典降噪' }).first().click()
  await ready()
  assert.equal(await digest(), classic)
  // Park the classic frame. Only the selected result survives parking,
  // so returning to AI now exercises the cancellation path on a real miss.
  await select(1)
  await select(0)
  assert.equal(await digest(), classic)
  assert.deepEqual(reads, warm)
  await inject('hold')
  await ai.click()
  await expect.poll(calls).toBe(3)
  await log.filter({ hasText: '经典降噪' }).first().click()
  await ready()
  assert.equal(await digest(), classic)
  await ai.click()
  await ready()
  assert.equal(await digest(), edited)
  assert.equal(await calls(), 4)
  assert.deepEqual(reads, warm)
  console.log('历史回退中止过期降噪后，恢复 AI 降噪成功')

  await panel('调色')
  await inject('hold')
  await numeric('AI 降噪强度', 43)
  await expect.poll(calls).toBe(5)
  await select(1)
  await select(0)
  assert.equal(await calls(), 6)
  const resumed = await digest()
  await select(1)
  await select(0)
  assert.equal(await digest(), resumed)
  assert.equal(await calls(), 6)
  assert.deepEqual(reads, warm)
  console.log('更新过程中切走再返回，按新强度完成一次，后续直接复用', reads)

  // Reload the saved portrait with no previous display. A cold AI failure
  // must keep other edits visible and a retry must reuse that same source.
  await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
  const id = await page.evaluate(async () => {
    const lib = await window.imageStride.load()
    return lib.projects.find(p => p.id === lib.active).current
  })
  let reopened = 0
  page.on('request', req => {
    if (new URL(req.url()).pathname === '/linear/' + id) reopened++
  })
  await inject('timeout')
  await page.reload()
  await openTestProject(page)
  await expect(page.locator('.isv-meta')).toContainText(names[0])
  await expect(progress).toContainText('AI 降噪超时，预览仅显示其他调整')
  await expect(status).toHaveAttribute('title', /高精度/)
  const partial = await digest()
  await numeric('曝光', 0.4)
  await expect.poll(digest).not.toBe(partial)
  assert.equal(await calls(), 7)
  await btn('重试', progress).click()
  await ready()
  assert.equal(await calls(), 8)
  assert.equal(reopened, 1)
  console.log('首次显影时超时仍可调色，重试无需再读原片')
})
