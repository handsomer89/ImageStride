// Offline end-to-end checks with the bundled sample project and a fresh profile.
// Pass a packaged executable as the first argument, or run after npm run build.
import { prime } from './model-cache.mjs'
import { _electron, expect as baseExpect } from '@playwright/test'
import { acceptAgreement, openTestProject } from './accept-agreement.mjs'
import { openHardware, readRenderer } from './session.mjs'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { totalmem } from 'node:os'

const root = fileURLToPath(new URL('../../', import.meta.url))
const local = join(root, '.local')
await mkdir(local, { recursive: true })
assert.equal(relative(await realpath(root), await realpath(local)), '.local')
const work = await mkdtemp(join(local, 'portrait-')),
  output = join(work, 'out'),
  profile = join(work, 'profile')
await Promise.all([mkdir(output), mkdir(profile)])
await prime(profile, ['face', 'pose-lite'])
const executablePath = process.argv[2] ? resolve(process.argv[2]) : undefined
const expect = baseExpect.configure({ timeout: 20000 })
console.log('人像验收目录', work)
const report = { packaged: !!executablePath, ramMiB: Math.round(totalmem() / 1048576), maxWorkingSetMiB: 0 }
async function vram() {
  try {
    const { stdout } = await promisify(execFile)(
      'nvidia-smi',
      ['--query-gpu=memory.used', '--format=csv,noheader,nounits', '--id=0'],
      { windowsHide: true, timeout: 3000 },
    )
    return Number(stdout.trim()) || null
  } catch {
    return null
  }
}
report.beforeMiB = await vram()
report.peakMiB = report.beforeMiB
const errors = [],
  network = []
let app,
  page,
  timer,
  sampling = false
async function sample() {
  if (sampling) return
  sampling = true
  try {
    if (report.beforeMiB) report.peakMiB = Math.max(report.peakMiB, (await vram()) ?? 0)
    const ram = await app.evaluate(({ app }) =>
      app.getAppMetrics().reduce((n, p) => n + p.memory.workingSetSize, 0),
    )
    report.maxWorkingSetMiB = Math.max(report.maxWorkingSetMiB, Math.round(ram / 1024))
  } catch {
  } finally {
    sampling = false
  }
}
const button = (name, scope = page) => scope.getByRole('button', { name, exact: true })
const status = () => page.locator('.pt-status')
const target = () => page.locator('.isv-photo canvas').first()
const numeric = (name) => page.getByLabel(name + '数值', { exact: true })
async function change(name, n) {
  const v = numeric(name)
  await v.fill(String(n))
  await v.press('Enter')
  await expect(page.getByRole('slider', { name, exact: true })).toHaveValue(String(n))
}
async function digest(png) {
  return target().evaluate(async (canvas, png) => {
    let c = canvas
    if (png) {
      const im = new Image()
      im.src = 'data:image/png;base64,' + png
      await im.decode()
      c = new OffscreenCanvas(im.width, im.height)
      c.getContext('2d').drawImage(im, 0, 0)
    }
    const { data } = c.getContext('2d').getImageData(0, 0, c.width, c.height)
    if (png) {
      const preview = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
      if (preview.length !== data.length || data.some((value, i) => value !== preview[i]))
        throw Error('PNG 解码后的 RGBA 数据与预览不同')
    }
    let hash = 7
    for (const b of data) hash = (Math.imul(31, hash) + b) >>> 0
    return [c.width, c.height, hash].join('/')
  }, png)
}
async function capture(name) {
  await expect(page.locator('.notice')).toBeHidden()
  await page.mouse.move(1, 1)
  await page.screenshot({ path: join(work, name + '.png'), scale: 'css', animations: 'disabled' })
}
async function start() {
  app = await _electron.launch({
    cwd: root,
    executablePath,
    args: [...(executablePath ? [] : ['.']), '--user-data-dir=' + profile],
    timeout: 45000,
  })
  const info = await app.evaluate(({ app, dialog }, out) => {
    dialog.showOpenDialog = async (_win, o) =>
      o.title === '选择导出文件夹' ? { canceled: false, filePaths: [out] } : { canceled: true, filePaths: [] }
    return { path: app.getPath('userData'), packaged: app.isPackaged }
  }, output)
  assert.equal(relative(await realpath(profile), await realpath(info.path)), '')
  assert.equal(info.packaged, !!executablePath)
  page = await app.firstWindow()
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (r) => {
    if (/^https?:/.test(r.url())) network.push(new URL(r.url()).host)
  })
  page.on('console', (m) => {
    if (/识别失败|通信中断|Content Security Policy/.test(m.text())) console.log(m.text().slice(0, 240))
  })
  page.setDefaultTimeout(20000)
  await page.setViewportSize({ width: 1440, height: 900 })
  await acceptAgreement(page, app)
  await openTestProject(page)
  await expect(target()).toBeVisible()
}
// Two identical halves from the supplied sample give a precise boundary check.
async function verifyGroup() {
  const group = join(work, 'two-faces.png')
  const image = await target().evaluate((canvas) => {
    const c = document.createElement('canvas')
    c.width = 1280
    c.height = 768
    for (const x of [0, 640]) c.getContext('2d').drawImage(canvas, 570, 40, 640, 768, x, 0, 640, 768)
    return c.toDataURL().split(',')[1]
  })
  await writeFile(group, Buffer.from(image, 'base64'))
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, group)
  await page.keyboard.press('Control+o')
  await expect(page.locator('.isv-meta')).toContainText('two-faces.png')
  await expect(status()).toHaveAccessibleDescription(/^2 张脸/)
  // An idle fit calibration can legitimately change the canvas dimensions.
  // Test the same physical pixels after each completed edit.
  await button('100%').click()
  const ready = () => expect(page.locator('.isv-precision')).toHaveAttribute('aria-busy', 'false')
  await ready()
  await expect(target()).toHaveJSProperty('width', 1280)
  const halves = () =>
    target().evaluate((canvas) =>
      [0, 640].map((x) =>
        canvas
          .getContext('2d')
          .getImageData(x, 0, 640, 768)
          .data.reduce((v, b) => (Math.imul(31, v) + b) | 0, 7),
      ),
    )
  const original = await halves()
  assert.equal(original[0], original[1])
  await button('人物 1').click()
  await button('面部重塑').click()
  await change('眼睛大小', 72)
  await change('瘦脸', 50)
  await ready()
  const edited = await halves()
  assert.notEqual(edited[0], original[0])
  assert.equal(edited[1], original[1], '单人精修不得改变另一个人的像素')
  await button('重置此人').click()
  await ready()
  assert.deepEqual(await halves(), original)
  report.twoFaces = true
}
const hero = 'IMG_3023.JPG'
try {
  await start()
  timer = setInterval(sample, 350)
  report.device = await readRenderer(page)
  const before = await digest()
  const startTime = Date.now()
  await button('人像').click()
  await expect(status()).toHaveAccessibleDescription(/^1 张脸/)
  report.detectMs = Date.now() - startTime
  report.engine = await status().innerText()
  if (/NVIDIA/.test(report.device)) assert.match(report.engine, /GPU/)
  await capture('portrait')
  await change('祛斑', 85)
  await expect(status()).toContainText('定位已保存')
  const spotsOnly = await digest()
  assert.notEqual(spotsOnly, before)
  // A fast drag back to zero must retire the in-flight correction.
  const spots = page.getByRole('slider', { name: '祛斑', exact: true })
  await spots.scrollIntoViewIfNeeded()
  const box = await spots.boundingBox()
  assert.ok(box)
  await page.mouse.move(box.x + box.width - 1, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + 1, box.y + box.height / 2, { steps: 4 })
  await page.mouse.up()
  await expect(spots).toHaveValue('0')
  await expect.poll(() => digest()).toBe(before)
  await page.keyboard.press('Control+z')
  await expect(spots).toHaveValue('85')
  await expect.poll(() => digest()).toBe(spotsOnly)
  await change('祛痘', 60)
  await change('质感保留', 35)
  await change('淡化黑眼圈', 30)
  await button('面部重塑').click()
  const repaired = await digest()
  await change('瘦脸', 35)
  const sculpted = await digest()
  assert.notEqual(sculpted, repaired)
  await page.keyboard.press('Control+z')
  assert.equal(await digest(), repaired)
  await page.keyboard.press('Control+y')
  assert.equal(await digest(), sculpted)
  await button('解锁瘦脸左右调整').click()
  await change('瘦脸 · 右', 0)
  assert.notEqual(await digest(), sculpted)
  await button('联动瘦脸左右调整').click()
  assert.equal(await digest(), sculpted)
  await change('眼睛大小', 24)
  await change('瘦鼻翼', 15)
  await change('微笑', 18)
  await button('单人').click()
  await change('祛斑', 15)
  await button('所有人').click()
  await expect(numeric('祛斑')).toHaveValue('85')
  await button('人物 1').click()
  await expect(numeric('祛斑')).toHaveValue('15')
  await button('重置此人').click()
  await expect(numeric('祛斑')).toHaveValue('85')
  await button('所有人').click()
  await button('自然美肤').click()
  await capture('retouched')
  const edited = await digest()
  assert.notEqual(edited, before)
  await button('保存预设').click()
  const save = page.locator('.sy-dialog')
  await save.getByLabel('预设名称').fill('试修')
  await expect(save.getByLabel('瘦脸', { exact: true })).toBeChecked()
  await button('保存', save).click()
  await button('IMG_3025.JPG').click({ modifiers: ['Control'] })
  await button('批量同步设置').click()
  await button('同步至 1 张', save).click()
  await expect(page.locator('.blocker')).toBeHidden()
  await button('IMG_3025.JPG').click()
  await expect(status()).toContainText('已保存')
  await button('面部重塑').click()
  await expect(numeric('瘦脸')).toHaveValue('+35')
  await page.keyboard.press('Control+z')
  await expect(numeric('瘦脸')).toHaveValue('0')
  await page.keyboard.press('Control+y')
  await expect(numeric('瘦脸')).toHaveValue('+35')
  await button('IMG_3021.JPG').click()
  await expect(status()).toHaveAccessibleDescription(/ · 1 个姿态$/)
  await button('全身美型').click()
  const body = await digest()
  await change('一键瘦身', 65)
  assert.notEqual(await digest(), body)
  await change('瘦腰', 55)
  await capture('body')
  await button('IMG_3027.JPG').click()
  await expect(status()).toHaveAccessibleDescription(/^0 张脸/)
  await expect(button('自然美肤')).toBeDisabled()
  await button(hero).click()
  await expect(status()).toContainText('已保存')
  assert.equal(await digest(), edited)
  await page.locator('.export-action').click()
  const dialog = page.getByRole('dialog', { name: '导出照片' })
  await button('选择文件夹', dialog).click()
  await button('PNG', dialog).click()
  await button('导出 1 张', dialog).click()
  await button('完成', dialog).click()
  const [file] = await readdir(output)
  assert.match(file, /\.png$/i)
  const png = await readFile(join(output, file))
  report.exportHash = await digest(png.toString('base64'))
  assert.equal(report.exportHash, edited, 'PNG 全分辨率像素应与同尺寸预览相同')
  await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
  clearInterval(timer)
  await app.close()
  await start()
  await button('人像').click()
  await expect(status()).toContainText('已保存')
  assert.equal(await digest(), edited)
  await openHardware(page)
  await page.getByLabel('优先使用高性能显卡').uncheck()
  await page.keyboard.press('Escape')
  await button('IMG_3026.JPG').click()
  await expect(status()).toContainText('CPU')
  await expect(status()).toHaveAccessibleDescription(/^1 张脸/)
  const old = await digest()
  await button('自然美肤').click()
  assert.notEqual(await digest(), old)
  await button('预设', page.locator('.tools')).click()
  const book = page.locator('.lb-book')
  await button('全部', book.locator('.look-tab')).click()
  const trial = button('试修', book)
  await trial.click()
  await expect(trial).toHaveAttribute('aria-pressed', 'true')
  await button('人像').click()
  await button('面部重塑').click()
  await expect(numeric('瘦脸')).toHaveValue('+35')
  await button(hero).click()
  await expect(status()).toContainText('已保存')
  await verifyGroup()
  assert.deepEqual(errors, [])
  assert.deepEqual(network, [])
  report.passed = true
} finally {
  clearInterval(timer)
  if (!report.passed && page && !page.isClosed()) {
    await page.screenshot({ path: join(work, 'failure.png'), scale: 'css' }).catch(() => {})
    console.log(errors)
  }
  await writeFile(join(work, 'report.json'), JSON.stringify(report, null, 2))
  console.log(report)
  if (report.passed) await app.close()
  else if (app) await app.evaluate(({ app }) => app.exit(1)).catch(() => {})
}
