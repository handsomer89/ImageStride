// Each acceptance run gets its own catalog, test model cache and output root.
import { mkdir, mkdtemp, realpath, readFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, expect as baseExpect } from '@playwright/test'
import { PNG } from 'pngjs'
import assert from 'node:assert/strict'
import { prime, watchFixture } from './model-cache.mjs'
import { acceptAgreement, editorArgs, openTestProject } from './accept-agreement.mjs'
export const root = fileURLToPath(new URL('../../', import.meta.url))
export const expect = baseExpect.configure({ timeout: 45000 })
const developFields = new Map(
  Object.entries({
    'RAW 影调': ['影调强度'],
    白平衡: ['色温', '色调'],
    光线: ['曝光', '对比度', '高光', '阴影', '白色色阶', '黑色色阶'],
    颜色: ['自然饱和度', '饱和度'],
    '细节 · 降噪': [
      'AI 降噪强度',
      '亮度降噪',
      '亮度细节',
      '亮度对比度',
      '颜色降噪',
      '颜色细节',
      '颜色平滑度',
      '减少彩斑',
      '锐化数量',
      '锐化半径',
      '锐化细节',
      '锐化蒙版',
      '亮部细节',
    ],
    效果: ['纹理', '清晰度', '去除薄雾', '暗角', '颗粒'],
  }).flatMap(([title, labels]) => labels.map((label) => [label, title])),
)

// Opening a second group leaves the first one open. Never toggle an
// already expanded section or activate the same-named panel rail button.
export async function openDevelop(page, title) {
  const header = page.locator('.ac-panel').getByRole('button', { name: title, exact: true })
  await expect(header).toBeVisible()
  if ((await header.getAttribute('aria-expanded')) === 'false') await header.click()
  await expect(header).toHaveAttribute('aria-expanded', 'true')
}

export async function openSettings(page) {
  await page.locator('.head-right').getByRole('button', { name: '设置', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '设置', exact: true })
  await expect(dialog).toBeVisible()
  return dialog
}

// Reopen a real saved fixture without precision metadata, matching the
// project layout from before RGB16 imports. Never alter a user catalogue.
export async function reopenLegacyFixture(page) {
  await expect(page.getByText('已保存到本机', { exact: true })).toBeAttached()
  await page.evaluate(async () => {
    const lib = await window.imageStride.load()
    const photos = lib.projects.find(p => p.id === lib.active).photos.filter(p => p.sample === undefined)
    if (!photos.length || photos.some(p => !p.raw)) throw Error('Expected a RAW fixture')
    for (const photo of photos) delete photo.precisionSource
    await window.imageStride.save(lib)
  })
  await page.reload()
  await openTestProject(page)
  await expect(page.locator('.isv-photo canvas').last()).toBeVisible()
  await expect(page.locator('.isv-precision')).toHaveCount(0)
}

export async function openModels(page) {
  const settings = await openSettings(page)
  await settings.getByRole('button', { name: '高级设置', exact: true }).click()
  await settings.getByRole('button', { name: '模型与算法', exact: true }).click()
  const center = page.getByRole('dialog', { name: '模型中心', exact: true })
  await expect(center).toBeVisible()
  return center
}

// The importer reads its catalog in a dedicated Electron session. Keep the
// test instance offline even when its local file picker is the only action.
export async function offlineHub(app) {
  await app.evaluate(({ session }) => {
    session.fromPartition('imagestride-library').enableNetworkEmulation({ offline: true })
  })
}

async function hardwareEntry(page) {
  const settings = await openSettings(page)
  await settings.getByRole('button', { name: '高级设置', exact: true }).click()
  return settings.getByRole('button', { name: 'GPU 加速', exact: true })
}

export async function openHardware(page) {
  const entry = await hardwareEntry(page)
  const backend = await entry.getAttribute('data-backend')
  assert.match(backend, /^(GPU|CPU)$/)
  await entry.click()
  const info = page.getByRole('dialog', { name: '硬件加速', exact: true }).locator('.device-info')
  await expect(info).toBeVisible()
  return { info, backend }
}

export async function readRenderer(page) {
  const entry = await hardwareEntry(page)
  const renderer = await entry.getAttribute('title')
  await page.keyboard.press('Escape')
  await expect(entry).toBeHidden()
  return renderer
}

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
export async function session({ work, profile, startAtHome = false, files = [] }, run, executable = process.argv[2]) {
  const executablePath = executable && executable !== '-' ? resolve(executable) : undefined
  const generation =
    process.env.IMAGESTRIDE_TEST_GENERATION === '1'
      ? await (
          await import('./generation-fixture.mjs')
        ).generationFixture(profile, executablePath, process.env.IMAGESTRIDE_TEST_ENGINE_POOL)
      : undefined
  const app = await _electron.launch({
    cwd: root,
    executablePath,
    args: editorArgs(profile, executablePath, files),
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
    await watchFixture(profile, app.process())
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
    if (!startAtHome && !files.length) await openTestProject(p)
    const btn = (name, scope = p) => scope.getByRole('button', { name, exact: true })
    const canvas = p.locator('.isv-photo canvas').last()
    await expect(startAtHome ? p.locator('.project-home') : canvas).toBeVisible()
    async function panel(name) {
      const direct = btn(name, p.locator('.panel-rail'))
      if (name === '预设' && !(await direct.count())) {
        const preset = p.locator('.tb-key[data-action="presets"]')
        if ((await preset.getAttribute('aria-expanded')) !== 'true') await preset.click()
        await expect(p.locator('.look-shelf .lb-book')).toBeVisible()
      } else await direct.click()
    }
    async function numeric(name, value) {
      const field = p.getByLabel(name + '数值', { exact: true })
      const group = developFields.get(name)
      if (group) {
        // An imported photo may still be decoding. Some panels expose the
        // same slider names without a collapsible group.
        const section = p.locator('.ac-panel .ac-section').first()
        await expect(field.or(section).first()).toBeVisible()
        if (await section.isVisible()) await openDevelop(p, group)
      }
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
    await generation?.prepare(p, choose)
    await run({
      app,
      agreementShown,
      page: p,
      btn,
      panel,
      openDevelop: (title) => openDevelop(p, title),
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
    if (done) {
      await app.close()
      await generation?.release()
    } else {
      console.log(errors)
      if (p && !p.isClosed())
        await p.screenshot({ path: join(work, 'failure.png'), scale: 'css' }).catch(() => {})
      await app.evaluate(({ app }) => app.exit(1)).catch(() => {})
    }
  }
}
