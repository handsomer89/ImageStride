import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { build } from 'vite'
import type { Edit } from '../../src/core/model'

declare global {
  interface Window {
    imageTest: typeof import('../../src/engine/gpu') &
      typeof import('../../src/engine/imaging') &
      typeof import('../../src/engine/develop/noise') &
      typeof import('../../src/engine/develop/settings') &
      typeof import('../../src/engine/finishing/index') &
      typeof import('../../src/engine/mixer') &
      typeof import('../../src/core/model')
  }
}

// 在隔离的空白页直接比较两条渲染路径。测试入口仅在内存中构建，不加入应用包。
test.beforeEach(async ({ page }) => {
  const result = await build({
    configFile: false,
    logLevel: 'error',
    plugins: [
      {
        name: 'gpu-probe',
        resolveId(id) {
          if (id.endsWith('gpu-probe')) return '/src/gpu-probe.ts'
        },
        load(id) {
          if (id === '/src/gpu-probe.ts')
            return `
          export * from '/src/engine/gpu.ts'
          export * from '/src/engine/imaging.ts'
          export * from '/src/engine/develop/noise.ts'
          export * from '/src/engine/develop/settings.ts'
          export * from '/src/engine/finishing/index.ts'
          export * from '/src/engine/mixer.ts'
          export * from '/src/core/model.ts'
        `
        },
      },
    ],
    build: {
      write: false,
      lib: { entry: 'gpu-probe', formats: ['iife'], name: 'imageTest' },
    },
  })
  if (!Array.isArray(result)) throw new Error('测试入口构建失败')
  await page.addScriptTag({ content: result[0].output[0].code })
})

test('硬件 WebGL2 · 对照 CPU 检查预设、人像、颗粒、混色与跨块边界', async ({ page }) => {
  const info = await page.evaluate(() => window.imageTest.gpuInfo())
  console.log('WebGL2:', info.renderer || info.reason)
  if (!info.available && !process.env.IMAGESTRIDE_REQUIRE_GPU) {
    expect(info.reason).toMatch(/设备不支持硬件|无法确认硬件|软件渲染|纹理尺寸不足/)
    test.skip(true, info.reason)
  }
  expect(info.available, info.reason).toBe(true)
  expect(info.frames).toBe(0)
  const sample = await readFile(new URL('../../src/assets/summer.png', import.meta.url))
  const report = await page.evaluate(async (base64) => {
    const { blank, defaults, looks, gpuInfo, gpuProcess, processImage, mixColors } = window.imageTest
    const photo = new Image()
    photo.src = 'data:image/png;base64,' + base64
    await photo.decode()
    const ctx = new OffscreenCanvas(photo.width, photo.height).getContext('2d')!
    ctx.drawImage(photo, 0, 0)
    const raw = ctx.getImageData(0, 0, photo.width, photo.height)
    const unchanged = gpuProcess(raw, blank()) === raw && gpuInfo().frames === 0
    const compare = (source: ImageData, edit: Edit) => {
      const original = source.data.slice()
      const gpu = gpuProcess(source, edit)
      if (!gpu) throw new Error(gpuInfo().reason)
      const base = processImage(source, edit.values, edit.individuals, edit.softExposure)
      const cpu = edit.mixer ? mixColors(base, edit.mixer) : base
      let max = 0,
        total = 0
      for (let i = 0; i < original.length; i++) {
        if (source.data[i] !== original[i]) throw new Error('原始输入被修改')
        const delta = Math.abs(cpu.data[i] - gpu.data[i])
        if (i % 4 === 3 && delta) throw new Error('透明度被修改')
        total += delta
        max = Math.max(max, delta)
      }
      return { max, mean: total / original.length }
    }
    const presets = looks.map((p) =>
      compare(raw, { ...blank(), softExposure: p.softExposure, values: { ...defaults, ...p.values } }),
    )
    const combined: Edit = {
      ...blank(),
      values: {
        exposure: 0.22,
        contrast: 18,
        highlights: -39,
        shadows: 11,
        whites: 31,
        blacks: -9,
        temp: 13,
        tint: -42,
        vibrance: 27,
        saturation: 11,
        vignette: 55,
        sharpness: 28,
        grain: 32,
        smooth: 43,
        even: 52,
        brighten: 20,
      },
      mixer: Array.from({ length: 8 }, (_, i) => ({ hue: 40 - i * 9, sat: 3 * i - 10, lum: i * 6 - 20 })),
      individuals: [
        { x: 0.51, y: 0.47, size: 0.35, smooth: 85, even: 71, brighten: 65 },
        { x: 0.73, y: 0.72, size: 0.5, smooth: 42, even: 36, brighten: 25 },
      ],
    }
    const details = [compare(raw, combined)]
    for (const exposure of [-5, -0.5, 0.01, 0.5, 5])
      details.push(compare(raw, { ...blank(), values: { ...defaults, exposure } }))
    for (const [w, h] of [
      [2057, 2063],
      [1, 2097],
      [4119, 11],
      [1, 1],
    ]) {
      const data = new ImageData(w, h)
      let state = 47
      for (let i = 0; i < data.data.length; i++) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        data.data[i] = state >>> 24
      }
      details.push(compare(data, combined))
    }
    const frames = gpuInfo().frames
    const tooMany = { ...combined, individuals: Array(33).fill(combined.individuals[0]) }
    const refused = gpuProcess(raw, tooMany) === null && gpuInfo().frames === frames
    const recovered = !!gpuProcess(raw, combined) && gpuInfo().frames === frames + 1 && !gpuInfo().reason
    return { unchanged, presets, details, frames, refused, recovered }
  }, sample.toString('base64'))
  expect(report.unchanged && report.refused && report.recovered).toBe(true)
  expect(report.frames).toBe(report.presets.length + report.details.length)
  for (const { max, mean } of [...report.presets, ...report.details]) {
    expect(max).toBeLessThanOrEqual(6)
    expect(mean).toBeLessThan(0.005)
  }
})

test('无法创建硬件上下文时交给 CPU，不能累计 GPU 成功帧', async ({ page }) => {
  const result = await page.evaluate(() => {
    // 在独立页面模拟浏览器不提供 WebGL 2，无需更改机器的硬件设置。
    Object.defineProperty(OffscreenCanvas.prototype, 'getContext', { value: () => null })
    const { blank, gpuProcess, gpuInfo } = window.imageTest
    const edit = blank()
    edit.values.exposure = 0.2
    return { fallback: gpuProcess(new ImageData(16, 16), edit) === null, ...gpuInfo() }
  })
  expect(result).toMatchObject({ fallback: true, available: false, frames: 0 })
  expect(result.reason).toBeTruthy()
})
test('硬件 WebGL2 · 细节降噪、锐化蒙版、透明像素及相邻分块与 CPU 一致', async ({ page }) => {
  const info = await page.evaluate(() => window.imageTest.gpuInfo())
  test.skip(!info.available && !process.env.IMAGESTRIDE_REQUIRE_GPU, info.reason)
  expect(info.available, info.reason).toBeTruthy()
  const result = await page.evaluate(() => {
    const { gpuDevelop, developCpu, developDefaults, gpuInfo, gpuProcess, blank } = window.imageTest
    let state = 102
    const rnd = () => ((state = Math.imul(1664525, state) + 1013904223) >>> 0) >>> 24
    const stats = []
    for (const [w, h] of [
      [1, 1],
      [1, 2077],
      [2087, 1],
      [4115, 31],
      [43, 2078],
      [638, 115],
    ]) {
      const input = new ImageData(w, h)
      for (let i = 0; i < input.data.length; i++) input.data[i] = rnd()
      const copy = input.data.slice()
      if (gpuDevelop(input, developDefaults) !== input) throw Error('中性设置改变了原图')
      const noise = {
        luminance: 72,
        colorNoise: 91,
        luminanceDetail: 71,
        luminanceContrast: 46,
        colorDetail: 12,
        colorSmoothness: 100,
      }
      const sharp = {
        amount: 130,
        radius: 2.6,
        sharpenDetail: 88,
        masking: 58,
        texture: -23,
        clarity: 45,
        dehaze: 35,
      }
      for (const patch of [
        noise,
        sharp,
        { ...noise, ...sharp },
        { ...noise, ...sharp, masking: 90, edges: true },
      ]) {
        const v = { ...developDefaults, ...patch }
        const edges = 'edges' in v && v.edges === true
        const cpu = developCpu(input, v, edges)
        const gpu = gpuDevelop(input, v, edges)
        if (!gpu) throw Error(gpuInfo().reason)
        let sum = 0,
          peak = 0,
          changed = 0,
          across = 0
        for (let i = 0; i < copy.length; i++) {
          if (copy[i] !== input.data[i]) throw Error('改变了原片')
          if (i % 4 === 3 && gpu.data[i] !== copy[i]) throw Error('改变了透明度')
          const diff = Math.abs(cpu.data[i] - gpu.data[i])
          if (diff > 0) changed++
          sum += diff
          peak = Math.max(diff, peak)
          const x = (i >> 2) % w,
            y = Math.floor((i >> 2) / w)
          if (Math.abs(x - 2048) <= 16 || Math.abs(y - 2048) <= 16) across = Math.max(across, diff)
        }
        stats.push({
          w,
          h,
          edges,
          sharp: v.amount,
          noise: v.luminance,
          sum,
          mean: sum / copy.length,
          peak,
          changed,
          across,
          first: gpu.data[0] + ' vs ' + cpu.data[0],
        })
        const p = blank()
        p.values.exposure = 0.5
        if (!gpuProcess(input, p)) throw Error('后续调色失败')
      }
    }
    return {
      stats: stats.filter((s) => s.peak > 2 || s.mean >= 0.02),
      peak: Math.max(...stats.map((s) => s.peak)),
      across: Math.max(...stats.map((s) => s.across)),
      mean: Math.max(...stats.map((s) => s.mean)),
    }
  })
  console.log('细节像素差', result)
  expect(result.mean).toBeLessThan(0.02)
  expect(result.peak).toBeLessThanOrEqual(5)
  expect(result.across).toBeLessThanOrEqual(5)
})

test('硬件 WebGL2 · 后调色、色阶、分级、可选颜色和校准与 CPU 一致', async ({ page }) => {
  const info = await page.evaluate(() => window.imageTest.gpuInfo())
  test.skip(!info.available && !process.env.IMAGESTRIDE_REQUIRE_GPU, info.reason)
  expect(info.available, info.reason).toBeTruthy()
  const result = await page.evaluate(() => {
    const { gpuFinish, applyFinish, defaultFinish, gpuProcess, processImage, gpuInfo, blank, ranges } =
      window.imageTest
    let seed = 10461
    const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 24
    let peak = 0,
      worstMean = 0,
      across = 0,
      samples = 0
    const levels = defaultFinish(),
      grade = defaultFinish(),
      post = defaultFinish(),
      calibration = defaultFinish(),
      inks = defaultFinish()
    levels.levels.rgb = { black: 14, gamma: 1.58, white: 235, outputBlack: 15, outputWhite: 241 }
    levels.levels.red.gamma = 0.7
    levels.levels.green.white = 191
    levels.levels.blue.outputBlack = 16
    grade.grade.shadows = { hue: 210, saturation: 54, luminance: -32 }
    grade.grade.midtones = { hue: 34, saturation: 21, luminance: 17 }
    grade.grade.highlights = { hue: 66, saturation: 86, luminance: 18 }
    grade.grade.global.saturation = 7
    grade.grade.blend = 95
    grade.grade.balance = 32
    for (const k of ranges) {
      inks.selective[k] = {
        cyan: (random() % 200) - 100,
        magenta: (random() % 200) - 100,
        yellow: (random() % 200) - 100,
        black: (random() % 200) - 100,
      }
    }
    calibration.calibration = {
      shadowTint: 21,
      red: { hue: 59, saturation: 36 },
      green: { hue: -48, saturation: 27 },
      blue: { hue: 76, saturation: -64 },
    }
    post.post = {
      exposure: 0.37,
      contrast: 59,
      tint: 12,
      temp: -14,
      shadows: 20,
      highlights: -48,
      blacks: 9,
      whites: 17,
      saturation: 27,
      vibrance: 22,
    }
    const combined = {
      ...levels,
      grade: grade.grade,
      calibration: calibration.calibration,
      selective: inks.selective,
      post: post.post,
      strength: 69,
    }
    const extreme = structuredClone(combined)
    extreme.strength = 100
    extreme.selective.relative = false
    extreme.post.exposure = 3.6
    extreme.levels.rgb.gamma = 0.12
    for (const [w, h] of [
      [1, 1],
      [2074, 1],
      [1, 2083],
      [4121, 17],
      [31, 2089],
      [318, 220],
    ]) {
      const input = new ImageData(w, h)
      for (let i = 0; i < input.data.length; i++) input.data[i] = random()
      const copy = input.data.slice()
      const unedited = defaultFinish()
      if (gpuFinish(input, unedited) !== input) throw Error('中性后调色不应分配输出')
      for (const cfg of [levels, grade, inks, calibration, post, combined, extreme]) {
        const cpu = applyFinish(input, cfg)
        const gpu = gpuFinish(input, cfg)
        if (!gpu) throw Error(gpuInfo().reason || '未在 GPU 处理')
        let sum = 0
        for (let i = 0; i < copy.length; i++) {
          if (copy[i] !== input.data[i]) throw Error('原片发生变化')
          if ((i % 4 === 3 || copy[i | 3] === 0) && copy[i] !== gpu.data[i])
            throw Error('透明度或隐藏颜色发生变化')
          const d = Math.abs(cpu.data[i] - gpu.data[i])
          peak = Math.max(peak, d)
          if (Math.abs(((i >> 2) % w) - 2048) < 2 || Math.abs(Math.floor((i >> 2) / w) - 2048) < 2)
            across = Math.max(across, d)
          sum += d
        }
        samples += copy.length / 4
        worstMean = Math.max(worstMean, sum / copy.length)
      }
      // The lookup texture is reused. A new basic edit must upload its
      // own 16 rows without accidentally reading the previous 18-row LUT.
      const edit = blank()
      edit.values.exposure = -0.33
      const basic = gpuProcess(input, edit)
      const baseline = processImage(input, edit.values, edit.individuals, edit.softExposure)
      if (!basic || baseline.data.some((v, i) => Math.abs(v - basic.data[i]) > 1))
        throw Error('后续基础调色查表错误')
    }
    return { peak, across, worstMean, samples, frames: gpuInfo().frames }
  })
  console.log('后调色像素差', result)
  expect(result.frames).toBe(48)
  expect(result.worstMean).toBeLessThan(0.005)
  expect(result.peak).toBeLessThanOrEqual(2)
  expect(result.across).toBeLessThanOrEqual(1)
  if (process.env.IMAGESTRIDE_BENCH_FINISH === '1') {
    const timings = await page.evaluate(() => {
      const { defaultFinish, gpuFinish, gpuInfo, applyFinish } = window.imageTest
      const cfg = defaultFinish()
      cfg.levels.rgb.gamma = 1.18
      cfg.calibration.blue.hue = -19
      cfg.grade.shadows.saturation = 22
      cfg.grade.highlights.saturation = 17
      cfg.selective.red.cyan = -19
      cfg.post.exposure = 0.2
      cfg.post.contrast = 13
      const rows = []
      for (const [width, height] of [
        [1536, 1024],
        [3072, 2048],
        [6000, 4000],
      ]) {
        const image = new ImageData(width, height)
        let seed = 95
        for (let i = 0; i < image.data.length; i++)
          image.data[i] = i % 4 === 3 ? 255 : (seed = Math.imul(seed, 1664525) + 1013904223) >>> 24
        function run(fn: typeof gpuFinish) {
          const times = []
          let output: ImageData | null = null
          for (let i = 0; i < 4; i++) {
            const start = performance.now()
            output = fn(image, cfg)
            if (!output) throw Error(gpuInfo().reason)
            if (i) times.push(performance.now() - start)
          }
          return { data: output!.data, ms: times.sort((a, b) => a - b)[1] }
        }
        const gpu = run(gpuFinish),
          cpu = run(applyFinish)
        let peak = 0,
          sum = 0
        for (let i = 0; i < gpu.data.length; i++) {
          const delta = Math.abs(cpu.data[i] - gpu.data[i])
          peak = Math.max(peak, delta)
          sum += delta
        }
        rows.push({ width, height, peak, mean: sum / (3 * width * height), cpu: cpu.ms, gpu: gpu.ms })
      }
      return rows
    })
    console.log('后调色独立耗时（毫秒）', timings)
    for (const row of timings) {
      expect(row.peak).toBeLessThanOrEqual(2)
      expect(row.mean).toBeLessThan(0.005)
    }
  }
})
