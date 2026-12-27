import { expect, test } from '@playwright/test'
import { build } from 'vite'

// Mount the real preview with known inputs. Exercising a slider should never
// require a download, a GPU job or a user's source picture.
test('AI 生成 · 分隔线从实际选区开始，支持键盘、拖动和单图切换', async ({ page }) => {
  const file = process.cwd().replaceAll('\\', '/') + '/src/compare-fixture.tsx'
  const built = await build({
    configFile: false,
    logLevel: 'error',
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    esbuild: { jsx: 'automatic' },
    build: {
      write: false,
      target: 'es2022',
      lib: { entry: 'compare-fixture', formats: ['iife'], name: 'Compare' },
    },
    plugins: [
      {
        name: 'compare-fixture',
        resolveId(id) {
          if (id.endsWith('compare-fixture')) return file
        },
        load(id) {
          if (id !== file) return
          return `
          import { createRoot } from 'react-dom/client'
          import { useState } from 'react'
          import '/src/app/studio.css'
          import '/src/features/generation/workflow.css'
          import WorkspaceView from '/src/features/generation/WorkspaceView'
          function sample(withPatch) {
            const canvas=document.createElement('canvas')
            canvas.width=800; canvas.height=400
            const ctx=canvas.getContext('2d')
            ctx.fillStyle='#999'; ctx.fillRect(0,0,800,400)
            if(withPatch){ctx.fillStyle='#eee'; ctx.fillRect(552,120,160,160)}
            return canvas
          }
          const before=sample(false), after=sample(true)
          function App(){
            const [ready,show]=useState(false), [peek,hold]=useState(false)
            return <>
              <button onClick={()=>show(true)}>载入局部结果</button>
              <WorkspaceView before={before} after={ready?after:undefined}
                title="局部结果" diameter={24} onStroke={()=>{}} brush={null}
                splitByDefault={true} focusBox={{x:0.69,y:0.30,w:0.2,h:0.4}} peek={peek} onPeek={hold}/>
            </>
          }
          createRoot(document.body).render(<App />)
        `
        },
      },
    ],
  })
  if (!Array.isArray(built)) throw Error('未能构建局部结果预览')
  const parts = built[0].output
  await page.context().setOffline(true)
  await page.setContent(
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"></head><body></body></html>',
  )
  for (const part of parts)
    if (part.type === 'asset' && part.fileName.endsWith('.css'))
      await page.addStyleTag({ content: String(part.source) })
  await page.addStyleTag({ content: '.gw-stage{ width:850px;height:540px; }' })
  await page.addScriptTag({ content: parts.find((p) => p.type === 'chunk')!.code })
  const btn = (name: string) => page.getByRole('button', { name, exact: true })
  const divider = page.getByRole('slider', { name: '原图和生成结果分隔线' })
  await expect(btn('分割对比')).toBeDisabled()
  await btn('载入局部结果').click()
  const percent = (n: number) => expect(divider).toHaveAttribute('aria-valuenow', String(n))
  await percent(79)
  await divider.press('ArrowRight')
  await percent(80)
  await divider.press('Shift+ArrowLeft')
  await percent(70)
  const frame = (await page.locator('.gw-frame').boundingBox())!
  await divider.hover()
  await page.mouse.down()
  await page.mouse.move(frame.x + frame.width * 0.28, frame.y + frame.height * 0.4, { steps: 5 })
  await page.mouse.up()
  await percent(28)
  await btn('单图预览').click()
  await expect(divider).toHaveCount(0)
  await btn('分割对比').click()
  await percent(28)
  await btn('按住看原片').hover()
  await page.mouse.down()
  await expect(divider).toHaveCount(0)
  await page.mouse.up()
  await percent(28)
  await divider.press('End')
  await percent(99)
  await divider.press('Home')
  await percent(1)
  await btn('定位选区').click()
  await percent(79)
})
