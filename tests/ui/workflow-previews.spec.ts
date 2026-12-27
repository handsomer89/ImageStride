import { expect, test } from '@playwright/test'
import { build } from 'vite'

// Use real IndexedDB and IntersectionObserver with tiny, synthetic JPEG pairs.
// The fixture has no desktop bridge, photos, network requests or model jobs.
const fixture = `
  import { useLayoutEffect, useRef, useState } from 'react'
  import { createRoot } from 'react-dom/client'
  import '/src/app/studio.css'
  import '/src/features/generation/workflow.css'
  import { makePreview } from '/src/core/presets/preview'
  import { defaults } from '/src/engine/generation/workflow'
  import { writeLibrary } from '/src/features/generation/workflowLibrary'
  import { savePreviews } from '/src/features/generation/workflowPreviews'
  import WorkflowShelf from '/src/features/generation/WorkflowShelf'

  function Host() {
    const [workflow, select] = useState(defaults)
    const dialog = useRef(null)
    useLayoutEffect(() => { dialog.current.showModal() }, [])
    return <dialog className="gw-dialog" ref={dialog}>
      <div className="gw-title">
        <strong>AI 生成</strong>
        <fieldset>
          <WorkflowShelf value={workflow} noSource={false} onLoad={select}
            onRename={() => {}} warn={text => { if (text) throw Error(text) }} />
        </fieldset>
      </div>
    </dialog>
  }
  async function mount() {
    const canvas = document.createElement('canvas')
    canvas.width = 16
    canvas.height = 12
    const ctx = canvas.getContext('2d')
    function jpeg(color) {
      ctx.fillStyle = color
      ctx.fillRect(0, 0, 16, 12)
      return canvas.toDataURL('image/jpeg')
    }
    const preview = makePreview(jpeg('#fff'), jpeg('#888'))
    if (!preview) throw Error('预览样本无效')
    const items = Array.from({ length: 64 }, (_, i) => ({
      workflow: { ...defaults, name: '本地工作流 ' + i },
      code: 'IS2.W.flow-' + (i === 1 ? 0 : i) + '.1',
      preview: i === 31 ? undefined : preview,
    }))
    localStorage.setItem('imagestride-workflow-1', writeLibrary(items))
    await savePreviews(items)
    const get = IDBObjectStore.prototype.get
    window.previewReads = []
    IDBObjectStore.prototype.get = function (key) {
      if (this.name === 'pairs') window.previewReads.push(key)
      return get.call(this, key)
    }
    createRoot(document.body).render(<Host />)
  }
  void mount()
`

test.use({ viewport: { width: 1024, height: 650 }, launchOptions: { args: ['--disable-gpu'] } })

test('本地工作流 · 按可见区域读取并释放预览，键盘选中和标题复用同一张图', async ({ page }) => {
  const entry = process.cwd().replaceAll('\\', '/') + '/src/workflow-preview-fixture.tsx'
  const built = await build({
    configFile: false,
    logLevel: 'error',
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    esbuild: { jsx: 'automatic' },
    build: {
      write: false,
      target: 'es2022',
      lib: { entry: 'workflow-preview-fixture', formats: ['iife'], name: 'WorkflowPreviewFixture' },
    },
    plugins: [{
      name: 'workflow-preview-fixture',
      resolveId: (id) => id.endsWith('workflow-preview-fixture') ? entry : undefined,
      load: (id) => id === entry ? fixture : undefined,
    }],
  })
  if (!Array.isArray(built)) throw Error('未能构建工作流预览测试入口')
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('https://local.invalid/', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="zh-CN"><body></body></html>' }),
  )
  await page.goto('https://local.invalid/')
  for (const part of built[0].output) {
    if (part.type === 'asset' && part.fileName.endsWith('.css'))
      await page.addStyleTag({ content: String(part.source) })
  }
  await page.addScriptTag({ content: built[0].output.find((p) => p.type === 'chunk')!.code })
  const reads = () => page.evaluate(() => (window as Window & { previewReads: string[] }).previewReads)
  const picker = page.getByRole('button', { name: '选择工作流' })
  const gallery = page.getByRole('dialog', { name: '工作流库' })
  const cards = gallery.locator('.gw-gallery-item')
  const list = gallery.locator('.gw-gallery-list')
  const search = gallery.getByLabel('搜索工作流')
  const visible = () => list.evaluate((root) => {
    const bounds = root.getBoundingClientRect()
    let ready = true, far = 0, visible = 0, mounted = 0
    for (const item of root.querySelectorAll('.gw-gallery-card')) {
      const box = item.getBoundingClientRect()
      const images = Array.from(item.querySelectorAll('img'))
      if (box.bottom > bounds.top && box.top < bounds.bottom) {
        visible++
        ready &&= images.length === 2 && images.every((image) => !!image.naturalWidth)
      }
      if (images.length) {
        mounted++
        if (box.bottom < bounds.top - 62 || box.top > bounds.bottom + 62) far++
      }
    }
    return { ready, far, visible, mounted }
  })

  await expect(picker).toBeVisible()
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
  expect(await reads()).toEqual([])
  await expect(page.locator('img')).toHaveCount(0)
  await picker.click()
  await expect(cards).toHaveCount(64)
  await expect.poll(visible).toMatchObject({ ready: true, far: 0 })
  const first = await visible()
  expect(first.visible).toBeGreaterThan(0)
  expect(first.mounted).toBeLessThanOrEqual(first.visible + 4)
  expect((await reads()).length).toBeLessThan(26)
  expect((await reads()).filter((key) => key === 'IS2.W.flow-0.1')).toHaveLength(1)
  await expect(cards.last().locator('img')).toHaveCount(0)

  await search.press('ArrowDown')
  await cards.first().press('End')
  await expect(cards.last()).toBeFocused()
  await expect.poll(visible).toMatchObject({ ready: true, far: 0 })
  await expect(cards.first().locator('img')).toHaveCount(0)
  await expect(gallery.locator('.gw-gallery-detail img')).toHaveCount(2)
  expect(await reads()).not.toContain('IS2.W.flow-31.1')
  await cards.last().press('Enter')
  await expect(gallery).toHaveCount(0)
  await expect(picker.locator('img')).toHaveCount(2)
  await expect(page.locator('img')).toHaveCount(2)
  await picker.click()
  await expect(cards.last().locator('img')).toHaveCount(2)
  expect((await reads()).filter((key) => key === 'IS2.W.flow-63.1')).toHaveLength(1)
  await search.fill('本地工作流 31')
  await expect(cards).toHaveCount(1)
  await expect.poll(reads).toContain('IS2.W.flow-31.1')
  await expect(cards.first()).toContainText('无预览图')
  await expect(gallery.locator('img')).toHaveCount(0)
  await expect(picker.locator('img')).toHaveCount(2)
  expect(errors).toEqual([])
})
