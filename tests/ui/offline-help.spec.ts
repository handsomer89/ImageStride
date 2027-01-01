import { expect, test } from '@playwright/test'
import { cp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { helpIndex } from '../../scripts/help-version.mjs'

const manual = pathToFileURL('public/help/index.html').href
test.use({ offline: true, colorScheme: 'light' })

test('帮助可通过 file:// 独立打开，链接完整且不会访问外部资源', async ({ page }, testInfo) => {
  const { version } = JSON.parse(await readFile('package.json', 'utf8'))
  const folder = testInfo.outputPath('help')
  await cp('public/help', folder, { recursive: true })
  const index = join(folder, 'index.html')
  await writeFile(index, helpIndex(version))
  const errors: string[] = []
  page.on('request', (request) => {
    if (!request.url().startsWith('file:')) errors.push(request.url())
  })
  page.on('requestfailed', (request) => errors.push(request.url()))
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  await page.goto(pathToFileURL(index).href)
  await expect(page.locator('#quickstart')).toBeVisible()
  await expect(page.locator('#reader')).not.toContainText('后续版本提供')
  await expect(page.locator('#help-version')).toBeVisible()
  await expect(page.locator('#help-version')).toHaveText(version)
  await expect(page.locator('#reader footer')).toContainText('ImageStride ' + version)
  await expect(page.locator('#license')).toContainText('ImageStride ' + version)
  const headers = await page.locator('article > header span').allTextContents()
  expect(headers.length).toBeGreaterThan(0)
  expect(headers.every(text => text.endsWith(version))).toBe(true)
  expect(await page.title()).toContain('ImageStride ' + version)
  await expect(page.locator('#license')).toContainText('CC BY-NC-SA 4.0')
  await expect(page.locator('#requirements')).toContainText('Windows 10')
  const audit = await page.evaluate(() => {
    const ids = Array.from(document.querySelectorAll('[id]'), (el) => el.id)
    const anchors = Array.from(document.links)
    return {
      chapters: Array.from(document.querySelectorAll('article'), (el) => el.id),
      empty: Array.from(document.querySelectorAll('article')).filter((el) => !el.querySelector('h3')).length,
      duplicates: ids.filter((id, i) => ids.indexOf(id) !== i),
      invalid: anchors.filter((a) => !document.getElementById(a.hash.slice(1))).map((a) => a.href),
      missing: Array.from(document.images).filter((image) => !image.naturalWidth).length,
    }
  })
  expect(audit.chapters).toEqual(expect.arrayContaining([
    'quickstart', 'requirements', 'settings', 'projects', 'workspace', 'raw', 'library', 'culling',
    'tools', 'portrait', 'garment', 'models', 'generation', 'workflows', 'presets', 'hub', 'sync',
    'export', 'batch', 'shortcuts', 'troubleshooting', 'diagnostics', 'storage', 'privacy', 'license',
  ]))
  expect(audit.empty).toBe(0)
  expect(audit.duplicates).toEqual([])
  expect(audit.invalid).toEqual([])
  expect(audit.missing).toBe(0)
  await page.getByRole('button', { name: '放大工作区示例图' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.locator('#rail a[href="#requirements"]').click()
  await page.locator('#outline a').last().click()
  const target = page.url()
  await page.reload()
  await expect(page.locator('#requirements')).toBeVisible()
  expect(await page.title()).toContain('ImageStride ' + version)
  expect(page.url()).toBe(target)
  await page.locator('#reader footer a[href="#privacy"]').click()
  await page.goBack()
  await expect(page.locator('#requirements')).toBeVisible()
  await expect(page.locator('#groups [aria-current]')).toHaveAttribute('href', '#requirements')
  expect(errors).toEqual([])
})

test('未构建的源码手册可独立浏览，不冒充某个发行版本', async ({ page }) => {
  await page.goto(manual + '#license')
  await expect(page.locator('#license')).toBeVisible()
  await expect(page.locator('#help-version')).toBeHidden()
  await expect(page.locator('#contents h1')).toHaveText('使用手册')
  expect(await page.title()).toContain('ImageStride 帮助中心')
  await expect(page.locator('#license')).toContainText('ImageStride · 桌面版')
})

test('全文搜索区分快捷键，支持多词、键盘跳转、高亮与清除', async ({ page }) => {
  await page.goto(manual)
  const search = page.getByRole('combobox', { name: '搜索帮助文档' })
  await page.keyboard.press('/')
  await expect(search).toBeFocused()
  await search.fill('AI')
  await expect(page.getByRole('option').first()).not.toContainText('RAW 机型检索')
  await search.fill('Ctrl + S')
  await search.press('Enter')
  await expect(page.locator('article:visible')).toHaveId('shortcuts')
  await expect(page.locator('#shortcuts mark')).toHaveText(['Ctrl+S'])
  await page.keyboard.press('Escape')
  await expect(page.locator('article mark')).toHaveCount(0)
  await search.fill('降噪 亮度')
  await search.press('ArrowDown')
  const label = await page.locator('#matches [aria-selected="true"] strong').textContent()
  await search.press('Enter')
  await expect(page.locator('article:visible h2')).toHaveText(label!)
  await expect(page.locator('article:visible mark').first()).toBeInViewport()
  await search.fill('<img src=x onerror=alert(1)>')
  await expect(page.locator('#count')).toContainText('未找到')
  await expect(page.locator('#results img')).toHaveCount(0)
  await search.press('Escape')
  await expect(page.locator('#results')).toBeHidden()
})

test('故障诊断可从中英文路径离线检索，说明保留范围、清除与自愿反馈', async ({ page }) => {
  await page.goto(manual + '#settings')
  const chapter = page.locator('#diagnostics')
  await page.locator('#settings a[href="#diagnostics"]').click()
  await expect(chapter).toBeVisible()
  await expect(chapter).toContainText('最近最多 100 条脱敏记录')
  await expect(chapter).toContainText('满 15 分钟或重启应用后，详细模式自动关闭')
  await page.locator('#outline a[href="#diagnostics-share"]').click()
  await expect(page.locator('#diagnostics-share')).toBeInViewport()
  for (const name of ['events.jsonl', 'system.txt', 'README.txt', '诊断包自愿提供', '不会自动提交问题或上传文件'])
    await expect(chapter).toContainText(name)
  await chapter.locator('a[href="#privacy"]').click()
  await page.locator('#privacy a[href="#diagnostics"]').click()
  await chapter.locator('a[href="#storage"]').click()
  await page.locator('#storage a[href="#diagnostics-storage"]').click()
  await expect(page.locator('#diagnostics-storage')).toBeInViewport()
  for (const text of ['白名单', '最多暂存 256 条', '4 个文件，每个不超过 1 MiB', '不会删除已导出的 ZIP'])
    await expect(chapter).toContainText(text)
  const search = page.getByRole('combobox', { name: '搜索帮助文档' })
  for (const term of ['设置→高级设置→故障诊断', 'Settings → Advanced settings → Diagnostics', '详细日志 诊断包']) {
    await search.fill(term)
    await expect(page.getByRole('option').first()).toContainText('故障诊断、日志与问题反馈')
    await search.press('Enter')
    await expect(chapter).toBeVisible()
    await expect(chapter.locator('mark').first()).toBeVisible()
    await page.keyboard.press('Escape')
  }
})

test('RAW 自动回退可从全文搜索、目录及导入说明找到', async ({ page }) => {
  await page.goto(manual)
  const search = page.getByRole('combobox')
  await search.fill('原生 多线程 WASM')
  await search.press('Enter')
  await expect(page.locator('article:visible')).toHaveId('raw')
  await expect(page.locator('#raw-decoder')).toBeInViewport()
  await expect(page.locator('#raw')).toContainText('自动回退')
  await expect(page.locator('#raw')).toContainText('WASM 解码器的堆上限为 2 GiB')
  await expect(page.locator('#camera-count')).toContainText('WASM LibRaw')
  await page.locator('#outline a[href="#raw-decoder"]').click()
  await expect(page).toHaveURL(manual + '#raw-decoder')
  await page.locator('#groups a[href="#import"]').click()
  await page.locator('#import a[href="#raw-decoder"]').click()
  await expect(page.locator('#raw-decoder')).toBeInViewport()
})

test('常用模型目录可定位首次确认、按需安装、断点续传和离线导入', async ({ page }) => {
  await page.goto(manual + '#settings')
  const settings = page.locator('#settings')
  await expect(settings).toContainText('从「轻量模型」「精细模型」「暂不下载」中选一项才能继续')
  await expect(settings).toContainText('向导不预选，只记录选择')
  await expect(settings).toContainText('点「下载所选模型」才会联网')
  await expect(settings).toContainText('不会连接模型下载源')
  await page.locator('#settings a[href="#models"]').click()
  const models = page.locator('#models')
  await expect(page.locator('#groups [aria-current]')).toContainText('常用模型')
  await expect(models).toContainText('设置 → 常用模型')
  await page.locator('#outline a[href="#model-plans"]').click()
  await expect(page.locator('#model-plans')).toBeInViewport()
  const plans = models.locator('#model-plans ~ ul').first().locator('li')
  await expect(plans).toHaveCount(2)
  await expect(plans.first()).toContainText(/轻量模型.*6 个文件，约 54\.6 MiB/)
  await expect(plans.last()).toContainText(/精细模型.*8 个文件，约 185\.4 MiB/)
  await expect(models).toContainText('复用同一模型 ID 且通过校验的文件')
  await expect(models).toContainText('已装 Lite 姿态不会替代清单中的 Heavy 姿态')
  await page.locator('#outline a[href="#model-resume"]').click()
  await expect(page.locator('#model-resume')).toBeInViewport()
  for (const name of ['下载所需模型', '暂不下载', '取消下载', '继续下载', '重试下载', '自定义或导入'])
    await expect(models).toContainText(name)
  await expect(models).toContainText('用本机推理记录优化自动选择')
  await expect(models).toContainText('字节范围和总长度')
  await expect(models).toContainText('长度和 SHA-256')
  await page.locator('#outline a[href="#models-2"]').click()
  await expect(page.locator('#models-2')).toBeInViewport()
  await expect(models).toContainText('导入文件夹')
  await expect(models).toContainText('直连全部失败后允许系统代理')
  await models.locator('a[href="#algorithms"]').click()
  await expect(page.locator('#algorithms')).toContainText('升级保留原有自定义选择')
  await expect(page.locator('#algorithms')).toContainText('切换档位也不会覆盖手动算法')
  await expect(page.locator('#algorithms')).toContainText('恢复自动时点「自动」')
})

test('离线检索识别紧凑单位、校验值和设置路径，旧入口不再误导', async ({ page }) => {
  await page.goto(manual)
  const search = page.getByRole('combobox')
  const text = await page.locator('#chapters').textContent()
  expect(text).not.toMatch(/「设置 → (性能|GPU 加速|模型与算法)|「性能」/)
  expect(text).toContain('设置 → 高级设置 → RAW 启动缓存')
  expect(text).toContain('设置 → 高级设置 → GPU 加速 → 内存模式')
  expect(text).toContain('解码后端和版本、返回格式及设置相符')
  expect(text).toContain('9600 万像素的照片也可按可用内存自动校色')
  expect(text).toContain('119.2 和 72.0 MiB')
  expect(text).toContain('按 Tab 聚焦，可查看缺少的模型')
  expect(text).toContain('「算法·模型选择」直接打开同一设置页')
  expect(text).not.toContain('100% 旁的箭头')
  expect(text).not.toMatch(/画质提示|代理预览|高清受限|加载高清…|等到「原尺寸」/)
  expect(text).not.toMatch(/下载推荐模型|按本机内存预选|推荐 · (轻量|标准)/)
  expect(text).toContain('常规 AI 没有随包提供 CUDA')
  expect(text).toContain('检测到软件渲染')
  expect(text).toContain('设置 → 高级设置 → 生成模型资源')
  for (const [query, id, match] of [
    ['54.6MiB 轻量模型', 'models', '轻量模型'],
    ['185.4MiB 精细模型', 'models', '精细模型'],
    ['常用模型 下载所选模型', 'models', '下载所选模型'],
    ['模型中心 离线导入', 'models', '离线导入'],
    ['断点续传 SHA256', 'models', 'SHA-256'],
    ['Settings → Appearance → Language', 'settings', 'Language'],
    ['Settings → AI models', 'models', 'models'],
    ['设置→高级设置→模型与算法→算法选择', 'algorithms', '算法选择'],
    ['设置 → 高级设置 → GPU加速', 'settings', 'GPU'],
    ['设置→常用模型→生成模型', 'engine', '生成模型'],
    ['常规 AI 按实测选择', 'models', '按实测选择'],
  ]) {
    await search.fill(query)
    await expect(page.getByRole('option').first()).toBeVisible()
    await search.press('Enter')
    await expect(page.locator('article:visible')).toHaveId(id)
    await expect(page.locator('article:visible mark').filter({ hasText: match }).first()).toBeVisible()
    await page.keyboard.press('Escape')
  }
})

test('机型查询保留 LibRaw 限制，支持中文品牌、别名和不带标点的型号', async ({ page }) => {
  await page.goto(manual)
  const search = page.getByRole('combobox')
  await search.fill('尼康 Z6III')
  await search.press('Enter')
  await expect(page).toHaveURL(manual + '#raw-cameras')
  await expect(page.locator('#raw-cameras')).toBeInViewport()
  await expect(page.locator('#model-list')).toContainText('HE/HE*')
  const camera = page.getByRole('searchbox', { name: '查询 RAW 相机型号' })
  await camera.fill('富士 XT5')
  await expect(page.locator('#model-list')).toContainText('X-T5')
  await camera.fill('ilce7rm5')
  await expect(page.locator('#model-list')).toContainText('A7R V')
  await camera.fill('NoSuchCameraModel000')
  await expect(page.locator('#camera-count')).toContainText('未找到')
  await camera.clear()
  expect(await page.locator('#model-list li').count()).toBeGreaterThan(1000)
  await expect(page.locator('#formats')).toContainText('ARQ')
})

test('窄屏目录与深色阅读可用，章节不撑宽页面，打印时只保留当前正文', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 600 })
  await page.goto(manual + '#privacy')
  await page.getByRole('button', { name: '切换到深色' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page.getByRole('button', { name: '打开目录' }).click()
  await expect(page.locator('#contents [aria-current]')).toBeInViewport()
  await page.locator('#groups a[href="#license"]').click()
  await expect(page.locator('#contents')).toBeHidden()
  await expect(page.locator('#license')).toBeVisible()
  const invalid = await page.evaluate(() => {
    const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('#groups a'))
    return links.flatMap((link) => {
      link.click()
      const active = document.querySelector('article:not([hidden])')
      if (active?.id !== link.hash.slice(1) || document.documentElement.scrollWidth > innerWidth) return [link.hash]
      return []
    })
  })
  expect(invalid).toEqual([])
  await page.goto(manual + '#export')
  await page.keyboard.press('End')
  await page.getByRole('button', { name: '返回顶部' }).click()
  await expect(page.locator('#export h2')).toBeInViewport()
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0)
  await page.emulateMedia({ media: 'print' })
  await expect(page.locator('article:visible')).toHaveCount(1)
  await expect(page.locator('article:visible')).toHaveId('export')
  await expect(page.locator('.mast')).toBeHidden()
  await expect(page.locator('#contents')).toBeHidden()
  await expect(page.locator('#turn')).toBeHidden()
})

test('离线搜索可找到自动高清限制、实际像素、图库缓存与旧 RAW 清理步骤', async ({ page }) => {
  await page.goto(manual)
  const search = page.getByRole('combobox', { name: '搜索帮助文档' })
  for (const [term, id, content] of [
    ['自动高清与实际像素', 'tools', '自动从原片补足细节'],
    ['原尺寸区域就绪', 'tools', '批量导入期间也能查看当前照片的高清细节'],
    ['大图库与预览缓存', 'library', '340 像素'],
    ['工作图还在且匹配', 'library', '若完整底片已释放'],
    ['清除本机保留的旧 RAW 缓存', 'raw', '默认关闭'],
  ]) {
    await search.fill(term)
    await search.press('Enter')
    await expect(page.locator('article:visible')).toHaveId(id)
    await expect(page.locator('#' + id)).toContainText(content)
    await page.keyboard.press('Escape')
  }
  await expect(page.locator('#reader')).not.toContainText('默认开启的 RAW 启动缓存')
})

test('多平台首启、设备、更新和迁移可在离线手册检索', async ({ page }) => {
  await page.goto(manual)
  const search = page.getByRole('combobox', { name: '搜索帮助文档' })
  for (const term of ['AppImage', 'CoreML', 'cuDNN', 'MPS', 'XDG_CONFIG_HOME', 'Command']) {
    await search.fill(term)
    await expect(page.getByRole('option').first()).toBeVisible()
    await search.press('Enter')
    await expect(page.locator('article:visible mark').first()).toBeVisible()
    await search.press('Escape')
  }
})
