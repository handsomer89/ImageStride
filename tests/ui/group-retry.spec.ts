import { expect, test } from '@playwright/test'
import { build } from 'vite'

// Use real panel state, detection queue and per-person edits. Simulate the
// inference bridge and the landmark worker, with no model or photo files.
test('合照本机推理失败可手动重试，已有单人调整时保留原定位直到增强成功', async ({ page }) => {
  const entry = process.cwd().replaceAll('\\', '/') + '/src/group-retry.tsx'
  const result = await build({
    configFile: false, logLevel: 'error',
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    esbuild: { jsx: 'automatic' },
    build: { write: false, target: 'es2022', lib: { entry: 'group-retry', formats: ['iife'], name: 'GroupRetry' } },
    plugins: [{
      name: 'group-retry', enforce: 'pre',
      resolveId(id) {
        if (id.endsWith('group-retry')) return entry
        if (id.endsWith('visionWorker?worker&inline')) return 'virtual:faces'
      },
      load(id) {
        if (id === 'virtual:faces') return `
          export default class {
            terminate() {}
            postMessage({image, plan}) {
              image.close()
              const xs = plan.boxes.length ? plan.boxes : [0.7]
              const faces = xs.map(x => {
                const row = Array.from({length:478}, () => ({x, y:0.5}))
                row[10].y = 0.43
                row[152].y = 0.57
                return row
              })
              this.onmessage({data:{ faces, bodies:[] }})
            }
          }
        `
        if (id !== entry) return
        return `
          import { createRoot } from 'react-dom/client'
          import { useState } from 'react'
          import { blank } from '/src/core/model.ts'
          import { initModels } from '/src/platform/models.ts'
          import PortraitWorkspace from '/src/features/portrait/PortraitWorkspace.tsx'
          const original = document.createElement('canvas')
          function Panel() {
            const [edit, set] = useState(blank)
            const [error, report] = useState('')
            const save = value => {
              window.commits++
              set(value)
            }
            async function generate(title, task) {
              report('')
              try { save(await task(() => {})) } catch(e) { report(e.message) }
            }
            return <>
              <output>{error}</output>
              <PortraitWorkspace original={original} base={edit} edit={edit} gpu={false}
                generate={generate} onChange={save} onRepair={()=>{}} open={()=>{}}/>
            </>
          }
          initModels().then(() => createRoot(document.body).render(<Panel/>))
        `
      },
    }],
  })
  if (!Array.isArray(result)) throw Error('无法构建合照重试用例')
  await page.route('https://studio.test/', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><body></body>',
  }))
  await page.goto('https://studio.test/')
  await page.clock.install()
  await page.evaluate(() => {
    const host = window as any
    host.attempts = host.commits = 0
    host.imageStride = {
      onModelEvent() {},
      modelList: async () => ({
        catalog: [], initial: [],
        states: ['face', 'yunet', 'pose-lite'].map(id => ({ id, state: 'ready' })),
      }),
      async inference() {
        const n = ++host.attempts
        if (n === 2) await new Promise<void>(done => { host.resume = done })
        if (n <= 2 || n === 4) throw Error('studio:inference timeout')
        return { boxes: n === 3 ? [0.3, 0.7] : n === 5 ? [0.3, 0.7, 0.7] : [0.1, 0.3, 0.7] }
      },
    }
    localStorage.setItem('model-strategies', JSON.stringify({ faces: 'group' }))
  })
  const code = result[0].output.find(item => item.type === 'chunk')!.code
  await page.addScriptTag({ content: code })
  const count = () => page.evaluate(() => [(window as any).attempts, (window as any).commits])
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const retry = button('重试合照增强')
  await expect(page.locator('.pt-fallback')).toContainText('本机推理失败')
  await button('人物 1').click()
  await retry.click()
  await expect(retry).toBeDisabled()
  await page.evaluate(() => (window as any).resume())
  await expect(retry).toBeEnabled()
  await page.clock.fastForward(5000)
  expect(await count()).toEqual([2, 0])
  await retry.click()
  await expect(retry).toHaveCount(0)
  await expect(button('人物 2')).toHaveAttribute('aria-pressed', 'true')
  expect(await count()).toEqual([3, 0])

  const field = page.getByLabel('祛油光数值', { exact: true })
  await field.fill('31')
  await field.press('Enter')
  const refresh = button('重新识别')
  await refresh.click()
  await expect(page.locator('output')).toContainText('本机推理失败')
  await refresh.click()
  await expect(page.locator('output')).toContainText('人物对应关系不确定')
  await expect(button('人物 2')).toHaveAttribute('aria-pressed', 'true')
  await expect(field).toHaveValue('31')
  expect(await count()).toEqual([5, 1])
  await refresh.click()
  await expect(button('人物 3')).toBeVisible()
  await expect(button('人物 2')).toHaveAttribute('aria-pressed', 'true')
  await expect(field).toHaveValue('31')
  await button('人物 3').click()
  await expect(field).toHaveValue('0')
  expect(await count()).toEqual([6, 2])
})
