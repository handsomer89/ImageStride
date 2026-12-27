import { expect, test, type Locator, type Page } from '@playwright/test'
import { PNG } from 'pngjs'
import { build } from 'vite'

// Use a single shared canvas as both frames. Rendering the visible text layer
// into the editor buffer by mistake would also change the "before" thumbnail.
async function mount(page: Page) {
  const file = process.cwd().replaceAll('\\', '/') + '/src/preview-fixture.tsx'
  const built = await build({
    configFile: false,
    logLevel: 'error',
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    esbuild: { jsx: 'automatic' },
    build: {
      write: false,
      target: 'es2022',
      lib: { entry: 'preview-fixture', formats: ['iife'], name: 'PreviewFixture' },
    },
    plugins: [
      {
        name: 'preview-fixture',
        resolveId(id) {
          if (id.endsWith('preview-fixture')) return file
        },
        load(id) {
          if (id !== file) return
          return `
            import { createRoot } from 'react-dom/client'
            import { useState } from 'react'
            import '/src/app/studio.css'
            import '/src/features/editor/viewer.css'
            import '/src/features/editor/canvas/crop.css'
            import '/src/features/presets/lookBook.css'
            import LookRows from '/src/features/presets/LookRows'
            import PreviewExport from '/src/features/presets/PreviewExport'
            const image = document.createElement('canvas')
            image.width = 900
            image.height = 600
            const ctx = image.getContext('2d')
            const gradient = ctx.createLinearGradient(0, 0, 900, 600)
            gradient.addColorStop(0, '#217776')
            gradient.addColorStop(1, '#c79981')
            ctx.fillStyle = gradient
            ctx.fillRect(0, 0, 900, 600)
            const photo = { name: 'PRIVATE_SAMPLE.png', edit: { crop: null, layers: [{
              kind: 'text', visible: true, text: 'Layer', opacity: 1, font: 'Arial', color: '#fff',
              blend: 'source-over', x: 0.5, y: 0.5, rotation: 0, size: 0.15
            }] } }
            const original = image.toDataURL()
            const initial = Object.freeze({name: '试色', values:{temp: 12}})
            function App(){
              const [preset, update] = useState(initial)
              const [open, show] = useState(false)
              const [change, apply] = useState(false)
              const [requests, remove] = useState([])
              const entries = [
                {id:'test', kind:'color', preset},
                {id:'mine', index:0, kind:'color', preset:{...preset, name:'我的长名称预设人像提亮与肤色修正'}}
              ]
              return <div className="lb-book" style={{width:224}}>
                <div className="lb-scroll">
                  <LookRows entries={entries} group="测试" count={1} favorites={['mine']}
                    choose={() => apply(true)} remove={(item) => remove([...requests, item.id])} />
                </div>
                <span id="requests" hidden>{requests.join(',')}</span>
                <button onClick={() => show(true)}>打开导出</button>
                <button onClick={() => show('pack')}>设置包内预览</button>
                <output hidden>{JSON.stringify({preset, change, original: image.toDataURL() === original})}</output>
                {open && <PreviewExport preset={preset} frames={{before:image, after:image}}
                  photo={open === 'pack' ? {...photo, edit:{...photo.edit,crop:{x:0.2,y:0.25,w:0.6,h:0.5}}} : photo}
                  confirmLabel={open === 'pack' ? '完成' : undefined}
                  save={(next) => {update(Object.freeze(next)); show(false)}} close={() => show(false)} />}
              </div>
            }
            createRoot(document.body).render(<App />)
          `
        },
      },
    ],
  })
  if (!Array.isArray(built)) throw Error('未能构建预设预览')
  await page.setContent('<!doctype html><html lang="zh-CN"><body></body></html>')
  for (const part of built[0].output)
    if (part.type === 'asset' && part.fileName.endsWith('.css'))
      await page.addStyleTag({ content: String(part.source) })
  await page.addScriptTag({ content: built[0].output.find((p) => p.type === 'chunk')!.code })
}

async function drag(page: Page, target: Locator, dx: number, dy: number) {
  const bounds = (await target.boundingBox())!
  const x = bounds.x + bounds.width / 2
  const y = bounds.y + bounds.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y + dy, { steps: 4 })
  await page.mouse.up()
}

function sample(width: number, height: number, seed: number) {
  const png = new PNG({ width, height })
  for (let i = 0; i < png.data.length; i += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    png.data.writeUInt32LE(seed, i)
    png.data[i + 3] = 255
  }
  return { name: 'PRIVATE_' + seed + '.png', mimeType: 'image/png', buffer: PNG.sync.write(png) }
}

test('预设预览 · 浏览不改图，同步取景，保留、替换或移除分享缩略图', async ({ page }) => {
  const failures: string[] = []
  page.on('pageerror', (error) => failures.push(error.message))
  await mount(page)
  const btn = (name: string) => page.getByRole('button', { name, exact: true })
  const hint = page.getByRole('tooltip')
  const state = async () => JSON.parse((await page.locator('output').textContent())!)
  const dialog = page.getByRole('dialog')
  const images = dialog.locator('.lb-preview-pair img')
  const before = () => images.last().getAttribute('src')
  const open = () => btn('打开导出').click()
  const save = btn('保存 ISLOOK')
  const trash = btn('删除预设「我的长名称预设人像提亮与肤色修正」')
  await expect(btn('删除预设「试色」')).toHaveCount(0)
  await expect(trash).toBeVisible()
  await trash.hover()
  const personal = page.locator('.lb-cell').filter({ has: trash })
  const overlap = await personal.locator('button').evaluateAll((buttons) => {
    const rects = buttons.map((button) => button.getBoundingClientRect())
    return rects.some((rect, i) => i > 0 && rect.left < rects[i - 1].right - 0.5)
  })
  expect(overlap).toBe(false)
  await trash.click()
  await trash.press('Space')
  await expect(page.locator('#requests')).toHaveText('mine,mine')
  expect((await state()).change).toBe(false)
  await btn('试色').hover()
  await expect(hint).toContainText('无预览图')
  await open()
  await expect(hint).toHaveCount(0)
  await expect(btn('不带预览')).toHaveAttribute('aria-pressed', 'true')
  await btn('当前照片').click()
  await expect(images).toHaveCount(2)
  await expect(dialog).toContainText('640 × 427 px')
  expect((await before())?.startsWith('data:image/webp;base64,')).toBe(true)
  expect(await before()).not.toBe(await images.first().getAttribute('src'))
  const slider = dialog.getByRole('slider', { name: '前后对比' })
  await slider.press('ArrowRight')
  await expect(slider).toHaveValue('51')
  await drag(page, slider, -90, 0)
  expect(Number(await slider.inputValue())).toBeLessThan(40)
  await slider.dblclick()
  await expect(slider).toHaveValue('50')
  await btn('截取局部').click()
  const box = dialog.locator('.isv-selection')
  await expect(box).toBeVisible()
  await expect(dialog).toContainText('576 × 384 px')
  const first = await before()
  await dialog.getByLabel('裁剪画布').press('Alt+Shift+ArrowRight')
  await expect(dialog).toContainText('586 × 384 px')
  await dialog.getByLabel('裁剪画布').press('r')
  await expect.poll(async () => (await before()) === first).toBe(true)
  await drag(page, box, -32, 14)
  await expect(save).toBeEnabled()
  await expect.poll(async () => (await before()) !== first).toBe(true)
  const moved = await before()
  await drag(page, box.locator('[data-edge=se]'), -48, -24)
  await expect(save).toBeEnabled()
  await expect.poll(async () => (await before()) !== moved).toBe(true)
  await btn('重置选框').click()
  await expect.poll(async () => (await before()) === first).toBe(true)
  await page.setViewportSize({ width: 840, height: 490 })
  await expect(save).toBeInViewport()
  await save.click()
  const saved = await state()
  expect(saved).toMatchObject({ change: false, original: true, preset: { preview: { before: first } } })
  expect(JSON.stringify(saved)).not.toContain('PRIVATE_')
  await open()
  await expect(btn('保留预览')).toHaveAttribute('aria-pressed', 'true')
  await save.click()
  expect(await state()).toEqual(saved)
  await btn('测试').press('Tab')
  await expect(btn('试色')).toBeFocused()
  await expect(hint.locator('img')).toHaveCount(2)
  await expect(hint.getByRole('slider')).toHaveCount(0)
  expect(await state()).toEqual(saved)

  await btn('设置包内预览').click()
  await btn('当前照片').click()
  await expect(dialog).toContainText('540 × 300 px')
  await expect(btn('完成')).toBeEnabled()
  await btn('取消').click()
  expect(await state()).toEqual(saved)

  await open()
  await btn('本地图片').click()
  await dialog.getByLabel('处理前图片').setInputFiles(sample(660, 660, 1))
  const after = dialog.getByLabel('处理后图片')
  await after.setInputFiles(sample(80, 48, 3))
  await expect(dialog.getByRole('alert')).toContainText('宽高比')
  await expect(save).toBeDisabled()
  await after.setInputFiles(sample(660, 660, 2))
  await expect(images).toHaveCount(2)
  for (const image of await images.all()) {
    const [w, h] = await image.evaluate(async (el: HTMLImageElement) => {
      await el.decode()
      return [el.naturalWidth, el.naturalHeight]
    })
    expect(w).toBe(h)
    expect(w).toBeLessThanOrEqual(640)
  }
  await save.click()
  const picked = await state()
  const urls = Object.values<string>(picked.preset.preview)
  for (const value of urls) {
    expect(value.startsWith('data:image/webp;base64,')).toBe(true)
    const bytes = Buffer.from(value.split(',')[1], 'base64')
    expect(bytes.toString('ascii', 8, 16)).toBe('WEBPVP8 ')
    expect(bytes.readUInt32LE(4)).toBe(bytes.length - 8)
    const size = bytes.readUInt32LE(16)
    expect(20 + size + (size & 1)).toBe(bytes.length)
  }
  const bytes = urls.reduce((sum, value) => sum + Buffer.from(value.split(',')[1], 'base64').length, 0)
  expect(bytes).toBeLessThanOrEqual(192 * 1024)
  expect(JSON.stringify(picked)).not.toContain('PRIVATE_')
  await open()
  await btn('不带预览').click()
  await save.click()
  expect(await state()).toEqual({
    preset: { name: '试色', values: { temp: 12 }, keywords: picked.preset.keywords },
    change: false,
    original: true,
  })
  expect(failures).toEqual([])
})

test('小预览保持尺寸，WebP 不可用或第二张编码失败时整对回退 JPEG', async ({ page }) => {
  await mount(page)
  const files = [sample(186, 116, 23), sample(186, 116, 77)]
  const dialog = page.getByRole('dialog')
  const btn = (name: string) => page.getByRole('button', { name, exact: true })
  await page.evaluate(() => {
    const original = HTMLCanvasElement.prototype.toDataURL
    HTMLCanvasElement.prototype.toDataURL = function (type, quality) {
      if (type === 'image/webp') {
        const probe = document.body.dataset
        probe.quality = String(quality)
        probe.calls = String(Number(probe.calls) + 1)
        if (probe.mode === 'png') return original.call(this, 'image/png')
        if (probe.mode === 'broken') return 'data:image/webp;base64,AAAA'
        if (probe.mode === 'throw' && probe.calls === '2') throw Error('模拟第二张编码失败')
      }
      return original.call(this, type, quality)
    }
  })
  for (const mode of ['supported', 'png', 'broken', 'throw']) {
    await page.evaluate((mode) => {
      Object.assign(document.body.dataset, { mode, calls: '0', quality: '' })
    }, mode)
    await btn('打开导出').click()
    await btn('本地图片').click()
    await dialog.getByLabel('处理前图片').setInputFiles(files[0])
    await dialog.getByLabel('处理后图片').setInputFiles(files[1])
    const pair = dialog.locator('.lb-preview-pair img')
    await expect(pair).toHaveCount(2)
    const type = mode === 'supported' ? 'image/webp' : 'image/jpeg'
    for (const image of await pair.all()) {
      const info = await image.evaluate(async (el: HTMLImageElement) => {
        await el.decode()
        return [el.src.split(';')[0], el.naturalWidth, el.naturalHeight]
      })
      expect(info).toEqual(['data:' + type, 186, 116])
    }
    expect(await page.locator('body').getAttribute('data-quality')).toBe('0.9')
    if (mode === 'throw') expect(await page.locator('body').getAttribute('data-calls')).toBe('2')
    await btn('取消').click()
  }
})
