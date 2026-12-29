// Run after npm run build, or pass the packaged ImageStride.exe as the only argument.
import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises'
import { basename, extname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, expect as baseExpect } from '@playwright/test'
import { acceptAgreement, openTestProject } from './accept-agreement.mjs'
import { openDevelop, openHardware } from './session.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const executablePath = process.argv[2] ? resolve(process.argv[2]) : undefined
const expect = baseExpect.configure({ timeout: 25_000 })
if (executablePath) {
  await access(executablePath)
} else {
  const html = await readFile(join(root, 'dist/windows/index.html'), 'utf8')
  assert.ok(
    html.includes('data-backend') && html.includes('选择文件夹'),
    '请先执行 npm run build 生成桌面版页面',
  )
}

const local = join(root, '.local')
await mkdir(local, { recursive: true })
assert.equal(relative(await realpath(root), await realpath(local)), '.local')
const work = await realpath(await mkdtemp(join(local, 'smoke-')))
const profile = join(work, 'profile')
const output = join(work, '导出')
await mkdir(profile)
await mkdir(output)
import { makeDng } from '../fixtures/dng.mjs'
const raw = join(work, 'rotate.dng')
await writeFile(raw, makeDng(6))
const hasDng = true
const sources = [join(root, 'src/assets/summer.png'), raw]
const originals = await Promise.all(sources.map((source) => readFile(source)))
const names = sources.map((source) => basename(source))
const report = { mode: executablePath ? 'packaged' : 'source', imports: names, raw: hasDng, passed: false }
console.log('桌面冒烟测试目录', work)

const screenshot = (page, name) =>
  page.screenshot({ path: join(work, name + '.png'), animations: 'disabled', scale: 'css', timeout: 12_000 })
const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const active = (page) => page.locator('.isv-meta')

async function session(stage, run) {
  const application = await _electron.launch({
    cwd: root,
    executablePath,
    args: [...(executablePath ? [] : ['.']), '--user-data-dir=' + profile],
    artifactsDir: work,
    timeout: 45_000,
  })
  let page
  let completed = false
  const errors = []
  try {
    // Only substitute the OS picker. Leave the preload, IPC, image decoder,
    // SQLite persistence and main-process file writes untouched.
    const meta = await application.evaluate(
      ({ app, dialog }, { sources, output }) => {
        dialog.showOpenDialog = async (_window, options) => {
          if (options.properties.includes('openDirectory') && options.title === '选择导出文件夹')
            return { canceled: false, filePaths: [output] }
          if (options.properties.includes('openFile') && options.properties.includes('multiSelections'))
            return { canceled: false, filePaths: sources }
          throw new Error('测试中出现非预期的选择窗口')
        }
        return { profile: app.getPath('userData'), packaged: app.isPackaged, version: app.getVersion() }
      },
      { sources, output },
    )
    assert.equal(relative(await realpath(profile), await realpath(meta.profile)), '', '未使用隔离测试库')
    assert.equal(meta.packaged, !!executablePath)
    report.version = meta.version
    page = await application.firstWindow({ timeout: 35_000 })
    page.setDefaultTimeout(25_000)
    page.on('pageerror', (err) => errors.push(err.message))
    await acceptAgreement(page, application)
    await openTestProject(page)
    await expect(page.locator('.isv-photo canvas').first()).toBeVisible()
    await expect(page.locator('.top-tabs')).toHaveCount(0)
    await expect(button(page.locator('.fs-strip'), '图库')).toBeVisible()
    await expect(button(page.locator('.panel-rail'), '调色')).toHaveAttribute('aria-current', 'page')
    await run(page, application)
    assert.deepEqual(errors, [], '渲染进程发生异常')
    completed = true
  } catch (error) {
    if (page && !page.isClosed()) await screenshot(page, stage + '-failure').catch(() => {})
    if (errors.length) console.error('渲染进程异常', errors)
    throw error
  } finally {
    // A failed export may have a blocking confirmation dialog. Only successful
    // runs need a clean shutdown and a fully flushed library for the restart.
    if (completed) await application.close()
    else await application.evaluate(({ app }) => app.exit(1)).catch(() => {})
  }
}

async function adjust(page, label, value) {
  const input = page.getByLabel(label + '数值', { exact: true })
  await input.fill(String(value))
  await input.press('Enter')
  await expect(page.getByRole('slider', { name: label, exact: true })).toHaveValue(String(value))
}

async function exportBoth(page, repeat) {
  await page.locator('.export-action').click()
  const dialog = page.getByRole('dialog', { name: '导出照片' })
  await button(dialog, '选择文件夹').click()
  await expect(dialog.getByText(output, { exact: true })).toBeVisible()
  // Changing the second batch makes an accidental replacement observable.
  if (repeat) await dialog.getByRole('slider', { name: '图片质量' }).press('Home')
  await button(dialog, '导出 2 张').click()
  await expect(button(dialog, '打开文件夹')).toBeVisible()
  await expect(dialog.locator('.ex-status')).toContainText('已导出 2 张照片')
  if (!repeat) await screenshot(page, '03-export')
  await button(dialog, '完成').click()
}

async function edit(page, application) {
  await expect(active(page)).toContainText(/IMG_\d+\.JPG/i)
  await screenshot(page, '01-first-run')
  const thumbnails = page.locator('.fs-photo')
  const initialCount = await thumbnails.count()
  assert.ok(initialCount > 0, '首次启动缺少示例照片')
  await page.keyboard.press('Control+o')
  await expect(thumbnails).toHaveCount(initialCount + 2, { timeout: 60_000 })
  await expect(active(page)).toContainText(names[0])
  await button(page, names[1]).click()
  await expect(active(page)).toContainText(names[1])
  if (hasDng) await expect(active(page)).toContainText('80 × 120')
  await button(page, names[0]).click()
  await expect(active(page)).toContainText(names[0])
  await openDevelop(page, '光线')
  await openDevelop(page, '白平衡')
  await adjust(page, '曝光', 0.35)
  await adjust(page, '色温', 22)

  const { info, backend } = await openHardware(page)
  report.device = { status: backend, details: (await info.innerText()).trim() }
  assert.ok(report.device.details, '未展示渲染设备信息')
  console.log('实际渲染设备', report.device)
  await screenshot(page, '02-device')
  await page.keyboard.press('Escape')
  await expect(info).toBeHidden()

  await button(page, names[1]).click({ modifiers: ['Control'] })
  await expect(page.locator('.fs-item[data-selected=true]')).toHaveCount(2)
  await exportBoth(page, false)
  const stems = names.map((name) => basename(name, extname(name)) + '_精修')
  const first = stems.map((stem) => join(output, stem + '.jpg'))
  const saved = await Promise.all(first.map((file) => readFile(file)))
  await exportBoth(page, true)
  const second = stems.map((stem) => join(output, stem + '_2.jpg'))
  const files = [...first, ...second]
  assert.deepEqual((await readdir(output)).sort(), files.map((file) => basename(file)).sort())
  for (let i = 0; i < first.length; i++) {
    assert.ok((await readFile(first[i])).equals(saved[i]), '重名导出修改了已有文件')
    assert.ok(!(await readFile(second[i])).equals(saved[i]), '质量变化没有影响输出')
  }
  // Decode all four saved files with the system-facing Electron image API.
  const sizes = await application.evaluate(
    ({ nativeImage }, files) => files.map((file) => nativeImage.createFromPath(file).getSize()),
    files,
  )
  const expected = originals.map((data, i) =>
    hasDng && i === 1
      ? { width: 80, height: 120 }
      : { width: data.readUInt32BE(16), height: data.readUInt32BE(20) },
  )
  assert.deepEqual(sizes, [...expected, ...expected])
  report.outputs = files.map((file, i) => ({ name: basename(file), ...sizes[i] }))
  await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
}

async function verifyRestart(page) {
  await expect(active(page)).toContainText(names[0])
  for (const name of ['光线', '白平衡'])
    await expect(button(page.locator('.ac-panel'), name)).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByLabel('曝光', { exact: true })).toHaveValue('0.35')
  await expect(page.getByLabel('色温', { exact: true })).toHaveValue('22')
  for (const name of names) await expect(button(page, name).getByTitle('已导出')).toHaveCount(1)
  await screenshot(page, '04-restart')
  await button(page, names[1]).click()
  await expect(active(page)).toContainText(names[1])
  await expect(button(page.locator('.ac-panel'), '光线')).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByLabel('曝光', { exact: true })).toHaveValue('0')
  if (hasDng) await expect(active(page)).toContainText('80 × 120')
}

try {
  await session('first', edit)
  await session('restart', verifyRestart)
  for (const [i, source] of sources.entries())
    assert.ok((await readFile(source)).equals(originals[i]), '原片被改动')
  report.passed = true
  console.log('桌面冒烟测试通过', report)
} catch (error) {
  report.error = error.message
  throw error
} finally {
  await writeFile(join(work, 'report.json'), JSON.stringify(report, null, 2) + '\n')
}
