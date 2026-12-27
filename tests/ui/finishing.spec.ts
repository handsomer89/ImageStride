import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { build } from 'vite'
import type { FinishSettings } from '../../src/engine/finishing/settings'

declare global {
  interface Window {
    finishProbe: typeof import('../../src/engine/gpu') &
      typeof import('../../src/engine/finishing/index') &
      typeof import('../../src/engine/lut') & {
        source: ImageData
        live: { current: FinishSettings; preview: FinishSettings | null; changes: number; shortcuts: number }
        close: () => void
      }
  }
}

// 模拟宿主的临时预览通道，记录每次真实编辑。整个入口只在内存构建。
const probe = `
  import { createRoot } from 'react-dom/client'
  import { useState } from 'react'
  import '/src/app/studio.css'
  import '/src/app/windows.css'
  import FinishPanel from '/src/features/finishing/FinishPanel.tsx'
  import { defaultFinish, applyFinish } from '/src/engine/finishing/index.ts'
  export * from '/src/engine/finishing/index.ts'
  export * from '/src/engine/gpu.ts'
  export * from '/src/engine/lut.ts'
  export const source = new ImageData(256, 23)
  let seed = 1234
  for (let i = 0; i < source.data.length; i++)
    source.data[i] = (seed = Math.imul(seed, 1664525) + 1013904223) >>> 24
  const cfg=defaultFinish()
  cfg.post.exposure=0.16
  cfg.grade.shadows.saturation=23
  cfg.levels.rgb.outputBlack=8
  cfg.selective.red.cyan=-8
  cfg.calibration.green.hue=-16
  cfg.strength=63.25
  export const live={current:cfg,preview:null,changes:0,shortcuts:0}
  const root=createRoot(document.getElementById('panel'))
  export function close(){root.unmount()}
  window.addEventListener('keydown',e=>{
    if([' ','Enter','Escape'].includes(e.key))live.shortcuts++
  })
  function Panel(){
    const [value,set]=useState(cfg)
    const [preview,see]=useState(null)
    const image=document.createElement('canvas')
    image.width=source.width
    image.height=source.height
    image.getContext('2d').putImageData(applyFinish(source,preview??value),0,0)
    return <FinishPanel image={image} value={value}
      onPreview={v=>{live.preview=v;see(v)}}
      onChange={v=>{live.changes++;live.current=v;set(v)}}/>
  }
  root.render(<Panel/>)
`
let script: string, style: string
test.beforeAll(async () => {
  const entry = process.cwd().replaceAll('\\', '/') + '/src/finish-probe.tsx'
  const result = await build({
    configFile: false,
    logLevel: 'error',
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    esbuild: { jsx: 'automatic' },
    plugins: [
      {
        name: 'finish-probe',
        resolveId(id) {
          if (id.endsWith('finish-probe')) return entry
        },
        load(id) {
          if (id === entry) return probe
        },
      },
    ],
    build: {
      write: false,
      target: 'es2022',
      lib: { entry: 'finish-probe', formats: ['iife'], name: 'finishProbe' },
    },
  })
  if (!Array.isArray(result)) throw Error('构建测试入口失败')
  const files = result[0].output
  script = files.find((f) => f.type === 'chunk')!.code
  style = files
    .map((f) => (f.type === 'asset' && f.fileName.endsWith('.css') ? String(f.source) : ''))
    .join('\n')
})
test.beforeEach(async ({ page }) => {
  await page.setContent('<div id="panel" class="inspector" style="width:300px;max-height:100vh"></div>')
  await page.addStyleTag({ content: style })
  await page.addScriptTag({ content: script })
  await expect(page.locator('.fin-panel')).toBeVisible()
})
test('后调色 · 按住只旁路所选分组，松开或取消恢复，历史与其他快捷键保持不变', async ({ page }) => {
  const before = await page.evaluate(() => window.finishProbe.live)
  const defaults = await page.evaluate(() => window.finishProbe.defaultFinish())
  const state = () => page.evaluate(() => window.finishProbe.live)
  const labels = {
    post: '光线和颜色',
    levels: '色阶',
    grade: '颜色分级',
    selective: '可选颜色',
    calibration: '校准',
  }
  const control = (key: keyof typeof labels) =>
    page.getByRole('button', { name: '按住查看' + labels[key] + '调整前', exact: true })
  for (const key of Object.keys(labels) as (keyof typeof labels)[]) {
    const button = control(key)
    await button.hover()
    await page.mouse.down()
    try {
      await expect(button).toHaveAttribute('aria-pressed', 'true')
      await page.mouse.move(1200, 4)
      expect(await state()).toEqual({ ...before, preview: { ...before.current, [key]: defaults[key] } })
    } finally {
      await page.mouse.up()
    }
    await expect(button).toHaveAttribute('aria-pressed', 'false')
    expect(await state()).toEqual(before)
  }
  const button = control('post')
  await button.focus()
  for (const key of ['Space', 'Enter']) {
    await page.keyboard.down(key)
    await page.keyboard.down(key)
    await expect(button).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.up(key)
    expect(await state()).toEqual(before)
  }
  for (const end of ['escape', 'blur', 'unmount']) {
    await page.keyboard.down('Space')
    await expect(button).toHaveAttribute('aria-pressed', 'true')
    if (end === 'escape') await page.keyboard.press('Escape')
    if (end === 'blur') await page.evaluate(() => window.dispatchEvent(new Event('blur')))
    if (end === 'unmount') await page.evaluate(() => window.finishProbe.close())
    expect(await state()).toEqual(before)
    await page.keyboard.up('Space')
  }
})
test('后调色 · 实际下载 17/33 阶 Cube 后重新导入，校验非整值强度的颜色', async ({ page }) => {
  const btn = (name: string) => page.getByRole('button', { name, exact: true })
  await btn('导出 LUT').click()
  for (const size of [33, 17]) {
    await btn(size + ' 阶').click()
    const [file] = await Promise.all([page.waitForEvent('download'), btn('导出 .cube').click()])
    expect(file.suggestedFilename()).toBe('ImageStride-Finish-' + size + '.cube')
    const report = await page.evaluate(
      (text) => {
        const { parseCube, applyLut, applyFinish, source, live } = window.finishProbe
        const lut = parseCube(text)
        const actual = applyLut(source, lut)
        const expected = applyFinish(source, live.current)
        let peak = 0,
          sum = 0
        for (let i = 0; i < source.data.length; i++) {
          const delta = Math.abs(actual.data[i] - expected.data[i])
          if ((i % 4 === 3 || !source.data[i | 3]) && delta) throw Error('透明或隐藏颜色改变')
          peak = Math.max(peak, delta)
          sum += delta
        }
        return { size: lut.size, peak, mean: sum / (source.width * source.height * 3) }
      },
      await readFile(await file.path(), 'utf8'),
    )
    console.log('后调色重导入误差', report)
    expect(report.size).toBe(size)
    expect(report.peak).toBeLessThanOrEqual(5)
    expect(report.mean).toBeLessThan(0.5)
  }
  await btn('启用后调色').click()
  await expect(btn('导出 .cube')).toBeDisabled()
  const disabled = btn('按住查看色阶调整前')
  await expect(disabled).toBeDisabled()
  await disabled.hover()
  await page.mouse.down()
  try {
    expect(await page.evaluate(() => window.finishProbe.live.preview)).toBeNull()
  } finally {
    await page.mouse.up()
  }
  await btn('启用后调色').click()
  const amount = page.getByLabel('后调色总强度数值', { exact: true })
  await amount.fill('0')
  await amount.press('Enter')
  await expect(disabled).toBeDisabled()
  await expect(btn('导出 .cube')).toBeDisabled()
})

test('后调色 · 四轮满饱和、极窄色阶、校准、可选颜色及 +5 EV 时跨块保持连续', async ({ page }) => {
  const info = await page.evaluate(() => window.finishProbe.gpuInfo())
  test.skip(!info.available && !process.env.IMAGESTRIDE_REQUIRE_GPU, info.reason)
  expect(info.available, info.reason).toBeTruthy()
  const numbers = await page.evaluate(() => {
    const {
      defaultFinish,
      gpuFinish,
      gpuInfo,
      applyFinish,
      ranges,
      zones,
      primaries,
      channels,
      validFinish,
    } = window.finishProbe
    // 固定种子。前两段穷举 R=B、B=0 的颜色平面，再加入随机 RGBA。
    // sample=77 的参数与暗部像素 (21,4,21) 曾触发色轮量化差。
    let seed = 1342651
    const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
    const sign = () => (random() > 0.5 ? 1 : -1)
    const v = () => Math.round(100 * random() * sign())
    const image = new ImageData(2051, 93)
    for (let i = 0; i < image.data.length; i += 4) {
      const idx = i / 4
      image.data.set(
        idx < 65536
          ? [idx % 256, idx >> 8, idx % 256, 255]
          : idx < 131072
            ? [(idx >> 8) % 256, idx % 256, 0, 255]
            : [random() * 255, random() * 255, random() * 255, random() * 255],
        i,
      )
    }
    let peak = 0,
      mean = 0
    for (let sample = 0; sample < 112; sample++) {
      const cfg = defaultFinish()
      const block = Math.floor(sample / 16)
      if (block === 0 || block === 5 || block === 6)
        for (const key of channels)
          cfg.levels[key] = {
            black: 0,
            white: random() < 0.25 ? 1 : 255,
            gamma: random() > 0.55 ? 0.1 : 9.99,
            outputBlack: Math.round(255 * random()),
            outputWhite: Math.round(255 * random()),
          }
      if (block === 1 || block >= 4)
        for (const name of zones)
          cfg.grade[name] = { hue: Math.floor(random() * 360), saturation: 100, luminance: 100 * sign() }
      if (block === 2 || block === 4 || block === 5)
        for (const name of primaries) cfg.calibration[name] = { hue: v(), saturation: 100 * sign() }
      if (block === 3 || block === 4 || block === 5) {
        for (const name of ranges) cfg.selective[name] = { cyan: v(), magenta: v(), yellow: v(), black: v() }
        cfg.selective.relative = random() > 0.5
      }
      if (sample % 2) {
        cfg.grade.balance = 100 * sign()
        cfg.grade.blend = 100
        cfg.post.exposure = 5
        cfg.post.contrast = 100
        cfg.post.shadows = 100
        cfg.post.saturation = 100
        cfg.post.vibrance = 100
      }
      cfg.strength = sample % 3 ? 100 : 43.27
      if (!validFinish(cfg)) throw Error('后调色参数无效，样本编号 ' + sample)
      const gpu = gpuFinish(image, cfg),
        cpu = applyFinish(image, cfg)
      if (!gpu) throw Error(gpuInfo().reason)

      let sum = 0
      for (let i = 0; i < image.data.length; i++) {
        const delta = Math.abs(gpu.data[i] - cpu.data[i])
        if ((i % 4 === 3 || !image.data[i | 3]) && image.data[i] !== gpu.data[i])
          throw Error('透明或隐藏颜色改变')
        if (delta > 1)
          throw Error('样本 ' + sample + ' 第 ' + (i >> 2) + ' 像素的通道 ' + (i % 4) + ' 相差 ' + delta)
        peak = Math.max(peak, delta)
        sum += delta
      }
      mean = Math.max(mean, sum / (image.width * image.height * 3))
    }
    return { peak, mean }
  })
  console.log('后调色极端参数误差', numbers)
  expect(numbers.peak).toBeLessThanOrEqual(1)
  expect(numbers.mean).toBeLessThan(0.005)
})
