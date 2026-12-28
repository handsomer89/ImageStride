// New, disposable profile. Neither the browser nor the system HTML viewer
// should actually open during the link checks.
import assert from 'node:assert/strict'
import { termsAt } from '../../desktop/agreement.cjs'
import { workspace, session, expect, openSettings, offlineHub, root as projectRoot } from './session.mjs'

const ctx = await workspace('preferences')
const terms = termsAt(projectRoot)
const source = (box, kind) => box.getByRole('combobox', { name: kind + '来源', exact: true })
await session(ctx, async ({ app, page, btn, digest, screenshot }) => {
  const pixels = await digest()
  const root = page.locator('html')
  await expect(root).toHaveAttribute('data-theme', 'scallion')
  await expect(page.locator('.top-tabs')).toHaveCount(0)
  await expect(btn('帮助', page.locator('.panel-rail'))).toHaveCount(0)
  const header = page.locator('.topbar')
  await expect(btn('设置', header)).toHaveAttribute('title', '设置')
  await expect(btn('帮助', header)).toHaveAttribute('title', '帮助')
  await expect(header).not.toContainText(/模型与算法|GPU|CPU/)
  await expect(header.getByRole('button', { name: /模型中心|模型与算法|硬件加速|GPU|CPU/ })).toHaveCount(0)
  const layout = btn('工作区布局', header)
  await expect(layout).toHaveText('')
  await expect(layout.locator('svg')).toBeVisible()
  await expect(layout).toHaveAttribute('aria-keyshortcuts', 'Control+Shift+L')
  const icon = async (button) => {
    const svg = button.locator('svg')
    await expect(svg).toBeVisible()
    return svg.innerHTML()
  }
  assert.notEqual(
    await icon(btn('预设', page.locator('.tools'))),
    await icon(btn('图层', page.locator('.panel-rail'))),
    '预设和图层需要可区分的图标',
  )
  for (const width of [1024, 1100, 1180, 1190, 1270, 1341, 1440, 1600, 1920]) {
    await page.setViewportSize({ width, height: width > 1400 ? 920 : 668 })
    const issues = await page.evaluate(() => {
      const errors = []
      for (const selector of ['.topbar', '.tools', '.head-right', '.head-left', '.panel-rail']) {
        const el = document.querySelector(selector)
        if (el.scrollWidth > el.clientWidth + 1)
          errors.push(selector + ' width ' + (el.scrollWidth - el.clientWidth))
      }
      const text = document.querySelector('.head-right .local')
      if (!text.clientWidth || !document.querySelector('.home-button').clientWidth)
        errors.push('save status or home button is missing')
      if (text.clientHeight > 22) errors.push('save text wrapping')
      const right = document.querySelector('.head-right')
      if (
        document.querySelector('.head-left').getBoundingClientRect().right >
        right.getBoundingClientRect().x + 1
      )
        errors.push('header actions overlap')
      if (right.getBoundingClientRect().right > innerWidth - 136) errors.push('caption buttons overlap')
      const cluster = [...right.querySelectorAll('button')].filter((button) => button.offsetWidth > 0)
      const start = cluster.findIndex((button) => button.getAttribute('aria-label') === '工作区布局')
      const utilities = cluster.slice(start, start + 3)
      if (utilities.map((button) => button.getAttribute('aria-label')).join() !== '工作区布局,设置,帮助')
        errors.push('layout, settings and help must be grouped on the right')
      for (const button of utilities) {
        const rect = button.getBoundingClientRect()
        const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
        if (!button.contains(hit)) errors.push(button.getAttribute('aria-label') + ' is obstructed')
      }
      return errors
    })
    assert.deepEqual(issues, [], width + ' px ' + issues.join(' / '))
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await screenshot('studio')
  await page.setViewportSize({ width: 1024, height: 668 })
  await btn('帮助', page.locator('.head-right')).click()
  const help = page.getByRole('dialog', { name: '帮助', exact: true })
  await expect(help).toBeVisible()
  const manual = help.getByRole('link', { name: '打开帮助文档' })
  const about = help.getByRole('region', { name: '关于与许可' })
  const body = about.getByRole('region', { name: '协议和许可正文' })
  const repo = 'https://github.com/handsomer89/ImageStride'
  await expect(help.locator('details, summary, .keys')).toHaveCount(0)
  await expect(help.getByRole('link').first()).toHaveAttribute('href', 'help/index.html')
  await expect(manual).toBeInViewport({ ratio: 1 })
  await expect(about.getByRole('heading', { name: '关于与许可' })).toBeVisible()
  await expect(about).toContainText('handsomer89')
  await expect(about.locator('.help-brand')).toContainText(await app.evaluate(({ app }) => app.getVersion()))
  await expect(about.locator('p').first()).toContainText('自有内容采用 CC BY-NC-SA 4.0')
  await expect(about.getByRole('link')).toHaveAttribute('href', repo)
  assert.ok(await help.locator('.modal-content').evaluate((el) => el.scrollHeight <= el.clientHeight + 1))
  assert.ok(await body.evaluate((el) => el.scrollHeight > el.clientHeight && el.scrollWidth <= el.clientWidth))
  assert.equal(await body.locator('pre').first().textContent(), terms.agreement)
  assert.equal(await body.locator('pre').nth(1).textContent(), terms.license)
  await screenshot('help')
  for (const title of [
    'CC BY-NC-SA 4.0',
    '第三方组件许可',
    '关键点和分区模型 · MediaPipe',
    '合照、精修、抠图和超清模型',
    '千问 2.1 生成模型与授权',
    '推理引擎 · ONNX Runtime',
    'LibRaw 解码器与许可',
    '用户协议',
  ]) {
    await btn(title, about).click()
    await expect(btn(title, about)).toHaveAttribute('aria-current', 'location')
    await expect(body.getByRole('heading', { name: title })).toBeInViewport({ ratio: 1 })
  }
  const localUrl = page.url()
  await app.evaluate(({ shell }) => {
    globalThis.openedByTest = []
    shell.openExternal = async (url) => {
      globalThis.openedByTest.push(url)
    }
    shell.openPath = async (path) => {
      globalThis.openedByTest.push(path)
      return ''
    }
  })
  await manual.click()
  await about.getByRole('link').click()
  await expect.poll(() => app.evaluate(() => globalThis.openedByTest)).toEqual([
    expect.stringMatching(/[\\/]help[\\/]index\.html$/i),
    repo,
  ])
  assert.equal(page.url(), localUrl)
  await expect(help.getByRole('alert')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(help).toBeHidden()
  await page.setViewportSize({ width: 1440, height: 900 })
  const box = await openSettings(page)
  await expect(box).not.toContainText('只改变工作区控件')
  await expect(box.getByRole('radio')).toHaveCount(6)
  await screenshot('themes')
  const models = page.getByRole('dialog', { name: '模型中心', exact: true })
  const device = page.getByRole('dialog', { name: '硬件加速', exact: true })
  await page.setViewportSize({ width: 1024, height: 668 })
  await expect(btn('模型与算法', box)).toHaveCount(0)
  await btn('高级设置', box).click()
  await expect(btn('模型与算法', box)).toBeInViewport({ ratio: 0.98 })
  await expect(btn('GPU 加速', box)).toBeInViewport({ ratio: 0.98 })
  await btn('模型与算法', box).click()
  await expect(btn('模型下载', models)).toHaveAttribute('aria-pressed', 'true')
  await btn('返回设置', models).click()
  await expect(models).toBeHidden()
  await expect(btn('高级设置', box)).toHaveAttribute('aria-pressed', 'true')
  await btn('外观', box).click()
  await expect(btn('外观', box)).toHaveAttribute('aria-pressed', 'true')
  await page.setViewportSize({ width: 1440, height: 900 })
  for (const color of ['晴蓝', '松石', '鸢紫', '琥珀', '银灰', '晴蓝']) {
    await box.getByText(color, { exact: true }).click()
    await expect(box.getByRole('radio', { name: color })).toBeChecked()
    const colors = await page.evaluate(() =>
      ['.is-gen-tool', '.export-action'].map(
        (selector) => getComputedStyle(document.querySelector(selector)).backgroundColor,
      ),
    )
    assert.equal(colors[0], 'rgb(203, 62, 69)')
    assert.notEqual(colors[1], colors[0])
    assert.equal(await digest(), pixels)
  }
  await btn('高级设置', box).click()
  await expect(box.getByText('生成模型资源', { exact: true })).toBeVisible()
  await expect(btn('自动', box)).toHaveAttribute('aria-pressed', 'true')
  await screenshot('resources')
  await btn('节省资源', box).click()
  await expect(btn('节省资源', box)).toHaveAttribute('aria-pressed', 'true')
  await expect(btn('立即释放', box)).toBeDisabled()
  const gpu = btn('GPU 加速', box)
  await expect(gpu).toContainText('自动 · ' + (await page.evaluate(() => window.imageStride.compact) ? 2048 : 3072) + ' px')
  const renderer = await gpu.getAttribute('title')
  await expect(gpu).toHaveAttribute('data-backend', /^(GPU|CPU)$/)
  await gpu.click()
  await expect(device.getByLabel('优先使用高性能显卡')).toBeVisible()
  if (renderer) await expect(device.locator('.device-info')).toContainText(renderer)
  const acceleration = device.getByLabel('优先使用高性能显卡')
  const picker = device.getByLabel('常规 AI 设备')
  const adapters = (await page.evaluate(() => window.imageStride.modelAdapters())) ?? []
  await expect(picker).toBeEnabled()
  await expect(picker).toHaveValue('auto')
  await expect(picker.locator('option')).toHaveCount(adapters.length + 2)
  const sampling = device.getByLabel('用本机推理记录优化自动选择')
  await expect(sampling).toBeChecked()
  await sampling.uncheck()
  await picker.selectOption('cpu')
  await expect(device).toContainText('常规 AI 使用 CPU')
  for (const adapter of adapters) {
    await picker.selectOption(adapter.key)
    await expect(picker.locator('option:checked')).toHaveText('GPU ' + adapter.deviceId + ' · ' + adapter.gpu)
  }
  await acceleration.uncheck()
  await expect(picker).toBeDisabled()
  await acceleration.check()
  await btn('返回设置', device).click()
  await gpu.click()
  await expect(picker).toHaveValue(adapters.at(-1)?.key ?? 'cpu')
  await expect(sampling).not.toBeChecked()
  await picker.selectOption('auto')
  await btn('返回设置', device).click()
  await expect(device).toBeHidden()
  await expect(btn('高级设置', box)).toHaveAttribute('aria-pressed', 'true')
  await expect(btn('节省资源', box)).toHaveAttribute('aria-pressed', 'true')
  await expect(box.locator('.is-preferences nav button')).toHaveText(['外观', '常用模型', '共享库', '更新', '高级设置'])
  await expect(box).not.toContainText(/handsomer89|用户协议|关于与许可/)
  await offlineHub(app)
  await btn('共享库', box).click()
  await expect(source(box, '预设')).toHaveValue('cloudflare')
  await expect(source(box, '工作流')).toHaveValue('cloudflare')
  await expect(source(box, '预设').locator('option')).toHaveText(['GitHub', 'Cloudflare'])
  await expect(btn('编辑来源「GitHub」', box)).toHaveCount(0)
  await source(box, '预设').selectOption('official')
  await expect(source(box, '预设')).toHaveValue('official')
  await btn('编辑来源「Cloudflare」', box).click()
  await btn('清空统计服务地址', box).click()
  await btn('保存统计设置', box).click()
  await expect(source(box, '预设')).toHaveValue('official')
  await btn('新增来源', box).click()
  await box.getByLabel('来源名称').fill('工作室')
  await box.getByLabel('来源地址').fill('https://gitee.com/example/studio')
  await box.getByRole('combobox', { name: '保存后启用' }).selectOption('workflow')
  await btn('保存并启用', box).click()
  await expect(source(box, '预设')).toHaveValue('official')
  await expect(source(box, '工作流').locator('option:checked')).toHaveText('工作室')
  await btn('关闭', box).click()
  await page.keyboard.press('Control+f')
  const search = page.getByRole('dialog', { name: '搜索照片和功能' })
  await search.getByRole('searchbox').fill('用户协议')
  await expect(search.getByText('设置', { exact: true })).toHaveCount(0)
  await search.getByText('帮助', { exact: true }).click()
  await expect(about).toBeVisible()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+f')
  await search.getByRole('searchbox').fill('DRUNet')
  await search.getByText('模型与算法', { exact: true }).click()
  await expect(models.locator('[data-feature=noise].is-relevant')).toBeVisible()
  await btn('返回设置', models).click()
  await expect(btn('高级设置', box)).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Escape')
  await expect(models).toBeHidden()
  await expect(box).toBeHidden()
  await page.keyboard.press('Control+f')
  await search.getByRole('searchbox').fill('显存')
  await search.getByText('硬件加速', { exact: true }).click()
  await expect(device).toBeVisible()
  await expect(btn('返回设置', device)).toHaveCount(0)
  await btn('生成模型性能设置', device).click()
  await expect(btn('高级设置', box)).toHaveAttribute('aria-pressed', 'true')
  await btn('关闭', box).click()
  await btn('AI 生成', page.locator('.tools')).click()
  const gen = page.getByRole('dialog', { name: '生成工作流' })
  await expect(gen.getByLabel('节省显存')).toBeChecked()
  const resolution = gen.getByLabel('生成分辨率')
  await expect(resolution).toHaveValue('auto')
  await expect(resolution.locator('option:checked')).toHaveText(/^自动 · (512|768)$/)
  await btn('关闭工作流', gen).click()
})
await session(ctx, async ({ app, page, btn }) => {
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'sky')
  assert.equal(await page.evaluate(() => localStorage.getItem('ImageStride.VisionSampling')), 'off')
  await offlineHub(app)
  const box = await openSettings(page)
  await btn('恢复默认主题色', box).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'scallion')
  await btn('共享库', box).click()
  await expect(source(box, '预设')).toHaveValue('official')
  await expect(source(box, '工作流').locator('option:checked')).toHaveText('工作室')
  await btn('恢复预设默认源', box).click()
  await expect(source(box, '预设')).toHaveValue('cloudflare')
  await expect(source(box, '工作流').locator('option:checked')).toHaveText('工作室')
  await btn('编辑来源「Cloudflare」', box).click()
  await expect(box.getByLabel('统计服务地址', { exact: true })).toHaveValue('')
  await btn('恢复官方统计地址', box).click()
  await btn('保存统计设置', box).click()
  await expect(box.getByText('官方 · 已启用统计')).toHaveCount(1)
  await btn('恢复工作流默认源', box).click()
  await expect(source(box, '工作流')).toHaveValue('cloudflare')
  await expect(btn('编辑来源「工作室」', box)).toBeVisible()
  await btn('高级设置', box).click()
  await expect(btn('节省资源', box)).toHaveAttribute('aria-pressed', 'true')
  await btn('自动', box).click()
  await expect(btn('自动', box)).toHaveAttribute('aria-pressed', 'true')
  await btn('关闭', box).click()
  console.log('6 种主题、红色启动、9 档屏宽、性能模式、共享库来源、本地帮助、许可目录和重启通过')
})
