import { expect, test } from '@playwright/test'
import { build } from 'vite'

// Exercise the real viewer, guard hook, editing controls and mask pipeline.
// Only the model bridge and the MediaPipe worker are simulated.
test('液化保护在同图重试后回退到智能选区，再次分离失败时保留手调和冻结区', async ({ page }) => {
  const entry = process.cwd().replaceAll('\\', '/') + '/src/guard-retry.tsx'
  const bundle = await build({
    configFile: false, logLevel: 'error',
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    esbuild: { jsx: 'automatic' },
    build: { write: false, target: 'es2022', lib: { entry: 'guard-retry', formats: ['iife'], name: 'GuardRetry' } },
    plugins: [{
      name: 'guard-retry', enforce: 'pre',
      resolveId(id) {
        if (id.endsWith('guard-retry')) return entry
        if (id.endsWith('visionWorker?worker&inline')) return 'virtual:guard-segment'
      },
      load(id) {
        if (id === 'virtual:guard-segment') return `
          export default class {
            terminate() {}
            postMessage({image}) {
              const {width, height} = image
              image.close()
              window.calls.push('segment')
              if (window.calls.length === 2) return this.onmessage({data:{error:'识别超时'}})
              const data = new Uint8Array(width * height * 2)
              for (let i = 0; i < width * height; i++) data[i] = i % width < width/2 ? 1 : 6
              data.fill(255, width * height)
              this.onmessage({data:{width, height, data}})
            }
          }
        `
        if (id !== entry) return
        return `
          import { createRoot } from 'react-dom/client'
          import { useState } from 'react'
          import { blank } from '/src/core/model.ts'
          import { initModels } from '/src/platform/models.ts'
          import { paintGuard } from '/src/engine/guard/mask.ts'
          import { useAutoGuard } from '/src/features/guard/useAutoGuard.ts'
          import GuardPanel from '/src/features/guard/GuardPanel.tsx'
          import Viewer from '/src/features/editor/Viewer.tsx'
          const original = document.createElement('canvas')
          const width = original.width = 160, height = original.height = 96
          const ctx = original.getContext('2d')
          ctx.fillRect(0, 0, width, height)
          ctx.fillStyle = '#ccc'
          ctx.fillRect(width / 2, 0, width / 2, height)
          function Panel() {
            const [base, save] = useState(blank)
            const [draft, setDraft] = useState(null)
            const [brush, setBrush] = useState(null)
            const [overlay, onOverlay] = useState(false)
            const [notice, say] = useState('')
            function onChange(next, title) {
              if (!title) return setDraft(next)
              window.saved = next
              save(next)
              setDraft(null)
            }
            async function generate(title, task) {
              try { onChange(await task(() => {}), title) }
              catch(error) { say(error.message); setDraft(null) }
            }
            const controls = {base, edit:draft ?? base, brush, setBrush, overlay, onOverlay,
              original, gpu:false, generate, onChange, open:() => window.installs++}
            const auto = useAutoGuard(controls, say)
            return <>
              <output>{notice}</output>
              <div style={{width:520,height:380}}>
                <Viewer width={width} height={height} mode="single" tool={brush ? 'hand' : 'liquify'}
                  filename="guard.png" crop={null} revision={0} original={original} edited={original}
                  onWarp={(path, done) => auto.apply({...base, warps:[...base.warps, ...path]}, done ? '手动液化' : undefined)}
                  onPaint={brush && ((points, done) => onChange({...base, guard:paintGuard(base.guard,
                    {points,mode:brush.mode}, brush.layer==='freeze')}, done ? '画笔' : undefined))} />
              </div>
              <GuardPanel {...controls} auto={auto} liquify={!brush} compare={false} />
            </>
          }
          initModels().then(() => createRoot(document.body).render(<Panel/>))
        `
      },
    }],
  })
  if (!Array.isArray(bundle)) throw Error('无法加载液化背景修复测试入口')
  const url = 'https://imagestride.invalid/'
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('request', r => { if (r.url() !== url) errors.push(r.url()) })
  await page.route(url, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }))
  await page.goto(url)
  await page.evaluate(() => {
    const host = window as any
    host.calls = []
    host.installs = 0
    host.imageStride = {
      onModelEvent() {},
      modelList: async () => ({ catalog: [], initial: [], plans: [],
        states: ['matte', 'segment'].map(id => ({ id, state: 'ready' })) }),
      modelInstall() { host.installs++ },
      async inference({ task, width, height }: { task: string; width: number; height: number }) {
        host.calls.push(task)
        if (host.calls.length === 1) await new Promise<void>(done => { host.resume = done })
        if (host.calls.length < 6) throw Error("Error invoking remote method 'studio:inference': Error: 推理超时")
        const mask = new Uint8ClampedArray(width * height)
        for (let i = 0; i < mask.length; i++) if (i % width >= width / 2) mask[i] = 255
        return { mask }
      },
    }
  })
  for (const part of bundle[0].output) {
    if (part.type === 'asset' && part.fileName.endsWith('.css')) await page.addStyleTag({ content: String(part.source) })
    if (part.type === 'chunk' && part.isEntry) await page.addScriptTag({ content: part.code })
  }
  const panel = page.locator('.guard-panel')
  const button = (name: string) => panel.getByRole('button', { name, exact: true })
  const state = () => page.evaluate(() => (window as any).saved)
  const calls = () => page.evaluate(() => (window as any).calls)
  const canvas = page.locator('.isv-photo')
  await expect(panel).toHaveAttribute('data-state', 'auto')
  await expect(canvas).toBeVisible()
  const box = (await canvas.boundingBox())!
  await page.mouse.move(box.x + 80, box.y + 80)
  await page.mouse.down()
  await page.mouse.move(box.x + 150, box.y + 100, { steps: 6 })
  await page.mouse.up()
  await expect(panel).toHaveAttribute('data-state', 'pending')
  expect(await calls()).toEqual(['matte'])
  await page.evaluate(() => (window as any).resume())
  await expect(panel).toHaveAttribute('data-state', 'failed')
  const warped = await state()
  expect(warped.warps.length).toBeGreaterThan(0)
  expect(warped.guard).toBeUndefined()

  await button('重试').click()
  await expect(panel).toHaveAttribute('data-state', 'ready')
  await expect(page.locator('body > output')).toContainText('已用智能选区保护背景')
  expect(await calls()).toEqual(['matte', 'segment', 'matte', 'segment'])
  await button('液化背景修复').click()
  await expect(panel.locator('.guard-label').first()).toContainText('智能选区')
  const strength = panel.getByLabel('保护力度数值')
  await strength.fill('63')
  await strength.press('Enter')
  await button('冻结').click()
  await canvas.click({ position: { x: 50, y: 50 } })
  await expect(button('清除冻结区域')).toBeEnabled()
  const adjusted = await state()
  expect(adjusted.guard).toMatchObject({ strength: 63, quality: 'semantic' })
  expect(adjusted.guard.freeze.payload).toBeTruthy()
  expect(adjusted.warps).toEqual(warped.warps)

  await button('重新分离人物').click()
  await expect(panel).toContainText('已保留原人物选区和冻结区域')
  await expect(panel).toContainText('推理超时')
  await expect(page.locator('body')).not.toContainText('studio:inference')
  expect(await state()).toEqual(adjusted)
  await button('重新分离人物').click()
  await expect(panel.locator('.guard-label').first()).toContainText('精细抠图')
  await expect(panel).not.toContainText('重新分离失败')
  expect((await state()).guard).toMatchObject({ strength: 63, quality: 'matte', freeze: adjusted.guard.freeze })
  expect(await calls()).toEqual(['matte', 'segment', 'matte', 'segment', 'matte', 'matte'])
  expect(await page.evaluate(() => (window as any).installs)).toBe(0)
  expect(errors).toEqual([])
})
