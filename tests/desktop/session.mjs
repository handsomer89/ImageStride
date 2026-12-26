// Each acceptance run gets its own catalog, test model cache and output root.
import { mkdir, mkdtemp, realpath, readFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, expect as baseExpect } from '@playwright/test'
import { PNG } from 'pngjs'
import assert from 'node:assert/strict'
import { prime } from './model-cache.mjs'
import { acceptAgreement } from './accept-agreement.mjs'
export const root = fileURLToPath(new URL('../../', import.meta.url))
export const expect = baseExpect.configure({ timeout: 45000 })
export async function workspace(prefix, ids = []) {
  const local = join(root, '.local')
  await mkdir(local, { recursive: true })
  assert.equal(relative(await realpath(root), await realpath(local)), '.local')
  const work = await mkdtemp(join(local, prefix + '-'))
  const profile = join(work, 'profile')
  await prime(profile, ids)
  console.log(prefix, work)
  return { work, profile }
}
export async function session({ work, profile }, run, executable = process.argv[2]) {
  const executablePath = executable && executable !== '-' ? resolve(executable) : undefined
  const app = await _electron.launch({
    cwd: root,
    executablePath,
    args: [...(executablePath ? [] : ['.']), '--user-data-dir=' + profile],
    timeout: 45000,
  })
  let p,
    done = false
  const errors = [],
    network = []
  try {
    const info = await app.evaluate(({ app }) => ({
      profile: app.getPath('userData'),
      packaged: app.isPackaged,
    }))
    assert.equal(relative(await realpath(profile), await realpath(info.profile)), '')
    assert.equal(info.packaged, !!executablePath)
    p = await app.firstWindow()
    p.setDefaultTimeout(40000)
    p.on('pageerror', (e) => errors.push(e.message))
    p.on('request', (r) => {
      if (/^https?:/.test(r.url())) network.push(r.url().split('?')[0])
    })
    p.on('console', (m) => {
      if (['warning', 'error'].includes(m.type()) && !m.text().includes('Electron Security Warning'))
        console.log(m.text().slice(0, 230))
    })
    await p.setViewportSize({ width: 1440, height: 900 })
    const agreementShown = await acceptAgreement(p, app)
    const btn = (name, scope = p) => scope.getByRole('button', { name, exact: true })
    const canvas = p.locator('.isv-photo canvas').last()
    await expect(canvas).toBeVisible()
    async function panel(name) {
      await btn(name, p.locator('.panel-rail')).click()
    }
    async function numeric(name, value) {
      const field = p.getByLabel(name + '数值', { exact: true })
      await field.fill(String(value))
      await field.press('Enter')
      await expect(p.getByRole('slider', { name, exact: true })).toHaveValue(String(value))
    }
    async function screenshot(name) {
      await p.mouse.move(0, 0)
      await expect(p.locator('.notice')).toBeHidden()
      await p.screenshot({ path: join(work, name + '.png'), scale: 'css', animations: 'disabled' })
    }
    async function digest() {
      return canvas.evaluate((c) => {
        const pixels = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
        return pixels.reduce((s, v) => (Math.imul(31, s) + v) | 0, 3)
      })
    }
    async function choose(paths) {
      await app.evaluate(({ dialog }, files) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: files })
      }, paths)
    }
    async function savePng(dir, name) {
      await mkdir(dir, { recursive: true })
      await choose([dir])
      await p.locator('.export-action').click()
      const win = p.getByRole('dialog', { name: '导出照片' })
      await btn('选择文件夹', win).click()
      await btn('PNG', win).click()
      await win.getByLabel('文件命名').selectOption('base')
      await win.getByRole('textbox').fill(name)
      await btn('导出 1 张', win).click()
      await btn('完成', win).click()
      return PNG.sync.read(await readFile(join(dir, name + '.png')))
    }
    await run({
      app,
      agreementShown,
      page: p,
      btn,
      panel,
      canvas,
      numeric,
      screenshot,
      choose,
      digest,
      savePng,
      work,
      profile,
    })
    assert.deepEqual(errors, [])
    assert.deepEqual(network, [])
    done = true
  } finally {
    if (done) await app.close()
    else {
      console.log(errors)
      if (p && !p.isClosed())
        await p.screenshot({ path: join(work, 'failure.png'), scale: 'css' }).catch(() => {})
      await app.evaluate(({ app }) => app.exit(1)).catch(() => {})
    }
  }
}
