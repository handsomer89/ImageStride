import assert from 'node:assert/strict'
import test from 'node:test'
import {
  chooseMode,
  defaults,
  hasMask,
  instruction,
  modes,
  readWorkflow,
  saveWorkflow,
  sampling,
  startWorkflow,
  stepsFor,
  templateFor,
  workflows,
} from '../../src/engine/generation/workflow.ts'
import { diffusionSize, extended, focusBox, layout, soften } from '../../src/engine/generation/geometry.ts'
import { validateRequest } from '../../desktop/generation/request.cjs'

test('内置生成工作流往返保持参数，每种模式只显示实际需要的节点', () => {
  assert.equal(new Set(workflows.map((t) => t.name)).size, workflows.length)
  assert.deepEqual(new Set(workflows.map((t) => t.mode)), new Set(Object.keys(modes)))
  for (const row of workflows) {
    const w = readWorkflow('\ufeff' + saveWorkflow(row))
    assert.deepEqual(w, row)
    assert.ok(stepsFor(w).includes('model'))
    assert.equal(stepsFor(w).includes('source'), w.mode !== 'draw')
    assert.equal(stepsFor(w).includes('region'), hasMask(w) || w.mode === 'extend' || w.mode === 'insert')
    assert.deepEqual(sampling(w), { steps: 8, cfg: 1 })
    const guided = instruction(w, true)
    if (w.mode === 'draw') assert.equal(guided, w.prompt)
    else if (w.mode === 'background' || w.mode === 'insert')
      assert.deepEqual(guided.match(/<image\d+>/g), ['<image1>'])
    else assert.match(guided, /<image1>.*<image2>/)
    assert.ok(instruction({ ...w, prompt: '景'.repeat(1800) }, true).length <= 2600)
  }
  const standard = chooseMode({ ...defaults, variant: 'standard', steps: 23, cfg: 3.6 }, 'fill')
  assert.equal(standard.region, 'brush')
  assert.deepEqual(sampling(standard), { steps: 23, cfg: 3.6 })
  assert.equal(chooseMode(standard, 'background').region, 'background')
  assert.throws(() => instruction({ ...defaults, prompt: '   ' }, false))
})

test('文生图忠实传递场景与风格，横竖画幅由尺寸设置决定', () => {
  const prompt = '木刻画风，多色套印。\n一列火车沿河岸穿过。'
  for (const aspect of ['16:9', '9:16', '1:1'] as const) {
    const w = { ...templateFor('draw'), aspect, prompt }
    assert.equal(instruction(w, false), prompt)
    const { width, height } = layout({ width: 1, height: 1 }, w).inference
    assert.equal(Math.sign(width - height), aspect === '16:9' ? 1 : aspect === '9:16' ? -1 : 0)
  }
})

test('指令修图保护未要求调整的人物和构图，局部替换不强加照片风格和手持物', () => {
  const prompt = '将画面中的树改成水墨笔触。'
  const edit = instruction({ ...defaults, prompt }, false)
  assert.ok(edit.startsWith(prompt))
  assert.match(edit, /未要求改变.*主体特征.*构图/)
  assert.doesNotMatch(edit, /<image|背景不变|写实/)
  const partial = instruction({ ...defaults, region: 'brush', prompt }, true)
  assert.match(partial, /<image1>.*<image2>.*仅修改手动画笔区域/)
  assert.doesNotMatch(partial, /背景不变/)
  const fill = instruction({ ...templateFor('fill'), regionTask: 'replace', prompt }, false)
  assert.ok(fill.includes(prompt))
  assert.match(fill, /<image1>.*<image2>.*白色位置.*只在白区/)
  assert.doesNotMatch(fill, /<image3>|写实照片/)
})

test('草地种花不引入手臂，握持约束只来自实际指令', () => {
  const held = startWorkflow({ mode: 'fill', regionTask: 'replace' })
  const flowers = templateFor('fill')
  const anatomy = /手|臂|人物|人像|身份|五官|握姿|姿态|hand|finger|person/i
  for (const reference of [false, true]) {
    const explicit = instruction(held, reference)
    assert.match(explicit, /手指.*握姿/)
    // Editing the request retains the old template name. It must not cause
    // the previous subject to appear in the new conditioning.
    for (const w of [flowers, { ...held, prompt: '草地里长出几朵小白花。' }]) {
      const text = instruction(w, reference)
      assert.ok(text.includes(w.prompt))
      assert.match(text, /只在白区放入描述的内容.*原构图/s)
      assert.doesNotMatch(text, anatomy)
      assert.equal(text.includes('<image3>'), reference)
    }
  }
  for (const mode of ['edit', 'insert', 'extend', 'draw'] as const) {
    const w = { ...templateFor(mode), prompt: '白色山茶花。' }
    assert.doesNotMatch(instruction(w, false), anatomy)
  }
  assert.match(instruction({ ...defaults, region: 'person', prompt: '改善肤色' }, false), /人物身份/)
})

test('扩图指明留白方向，保护已拍画面，不强制重设风格', () => {
  const prompt = '用水粉笔触延续花园。'
  for (const side of ['all', 'left', 'right', 'top', 'bottom'] as const) {
    const name = { all: '四周', left: '左侧', right: '右侧', top: '上方', bottom: '下方' }[side]
    const w = { ...templateFor('extend'), side, prompt }
    const text = instruction(w, false)
    assert.ok(text.includes(name + '新增的留白区域'))
    assert.ok(text.includes(prompt))
    assert.match(text, /保留已有区域内的全部内容.*构图.*不透明/)
    assert.doesNotMatch(text, /<image|写实/)
    assert.deepEqual(instruction(w, true).match(/<image\d+>/g), ['<image1>', '<image2>'])
  }
})

test('工作流只收白名单参数，不能夹带节点、外部地址字段或本机路径', () => {
  const data = JSON.parse(saveWorkflow(defaults))
  for (const patch of [
    { name: '../photo' },
    { name: '\0' },
    { name: '  ' },
    { mode: '__proto__' },
    { mode: 'injected' },
    { mode: 'draw', region: 'clothing' },
    { mode: 'background', region: 'all' },
    { variant: 'flux' },
    { prompt: '\t ' },
    { seed: 4294967296 },
    { cfg: 0 },
    { steps: 50 },
    { negative: 'x'.repeat(701) },
    { resolution: 721 },
    { resolution: '768' },
    { blend: -1 },
    { feather: 49 },
    { random: 'true' },
    { runtime: 'C:/app/python.exe' },
    { model: 'https://example.invalid' },
    { frames: [] },
    { nodes: [1] },
  ]) {
    const workflow = { ...defaults, ...patch }
    assert.throws(() => readWorkflow(JSON.stringify({ ...data, workflow })))
  }
  for (const patch of [{ version: 2 }, { format: 'ComfyUI' }, { node: 'custom' }, { workflow: null }])
    assert.throws(() => readWorkflow(JSON.stringify({ ...data, ...patch })))
  assert.throws(() => readWorkflow(' '.repeat(24577)), /超出/)
})

test('画布原型上的宽高和序列化的尺寸在所有工作流里一致', () => {
  class DOMLikeCanvas {
    get width() {
      return 1536
    }
    get height() {
      return 1024
    }
  }
  const source = new DOMLikeCanvas()
  const snapshot = { width: 1536, height: 1024 }
  for (const w of workflows) assert.deepEqual(layout(source, w), layout(snapshot, w))
  assert.deepEqual(layout(source, { ...defaults, resolution: 768 }).inference, { width: 928, height: 640 })
  assert.throws(() => layout({ width: 100, height: 1500 }, defaults))
  assert.deepEqual(layout(source, { ...templateFor('draw'), resolution: 512, aspect: '1:1' }).inference, {
    width: 512,
    height: 512,
  })
})

test('常用和极端画幅均满足本地采样器步长、边长和像素限制', () => {
  for (const resolution of [512, 768, 1024, 1280])
    for (let i = 1; i <= 1200; i++) {
      const { width, height } = diffusionSize(i / 100, resolution)
      assert.equal((width % 32) + (height % 32), 0)
      assert.ok(Math.max(width, height) <= 2048 && Math.min(width, height) >= 128)
      assert.ok(width * height <= 1700000)
    }
  for (const aspect of [NaN, 0, Infinity, -1]) assert.throws(() => diffusionSize(aspect, 768))
})

test('扩图保留原片矩形和奇数边长位置，避免对中心重采样', () => {
  const source = { width: 101, height: 53 }
  assert.deepEqual(extended(source, { side: 'all', extend: 25 }), { width: 126, height: 66, x: 13, y: 7 })
  assert.deepEqual(extended(source, { side: 'top', extend: 100 }), { width: 101, height: 106, x: 0, y: 53 })
  assert.deepEqual(extended(source, { side: 'left', extend: 100 }), { width: 202, height: 53, x: 101, y: 0 })
  assert.deepEqual(extended(source, { side: 'bottom', extend: 100 }), { width: 101, height: 106, x: 0, y: 0 })
  assert.deepEqual(extended(source, { side: 'right', extend: 100 }), { width: 202, height: 53, x: 0, y: 0 })
})

test('局部重绘取邻域上下文，四角的选区不越界且不被裁掉', () => {
  const width = 701,
    height = 482,
    size = { width, height }
  const alpha = new Uint8Array(width * height)
  assert.throws(() => focusBox(alpha, size), /涂抹/)
  assert.throws(() => focusBox(alpha.subarray(1), size), /尺寸/)
  for (const [x, y] of [
    [0, 0],
    [700, 481],
    [700, 0],
    [0, 481],
    [308, 300],
  ]) {
    alpha.fill(0)
    alpha[y * width + x] = 255
    const box = focusBox(alpha, size)
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.w <= 1 + 1e-9 && box.y + box.h <= 1 + 1e-9)
    assert.ok(box.x <= x / width && box.x + box.w >= (x + 1) / width - 1e-9)
    assert.ok(box.y <= y / height && box.y + box.h >= (y + 1) / height - 1e-9)
    assert.ok(box.w < 0.5 && box.h < 0.5 && box.w * width >= 128)
  }
})

test('内羽化不污染未选像素，最细画笔仍然可见，原选区不被修改', () => {
  const img = new Uint8Array(25 * 25)
  for (let i = 0; i < 25; i++) img[25 * i + 5] = 255
  img[110] = 77
  const before = img.slice()
  for (const radius of [0, 1, 5, 38, 128]) {
    const alpha = soften(img, 25, 25, radius)
    assert.ok(alpha.every((n, i) => n <= img[i] && (!img[i] || n > 0)))
    assert.deepEqual(img, before)
  }
  assert.deepEqual(soften(img.fill(255), 25, 25, 5), img)
  assert.throws(() => soften(img, 2, 25, 5))
})

test('主进程只接收严格尺寸与采样限制的像素，自动丢弃额外字段', () => {
  const frame = { width: 128, height: 256, rgba: new Uint8Array(128 * 256 * 4) }
  const message = {
    id: 'job-00001',
    provider: 'qwen-image-2.1',
    variant: 'turbo',
    width: 128,
    height: 256,
    frames: [frame],
    prompt: '  调整灯光  ',
    negative: '',
    steps: 8,
    cfg: 1,
    seed: 0,
    compact: true,
  }
  const { plan, frames } = validateRequest({
    ...message,
    path: 'fake',
    weights: {},
    frames: [{ ...frame, url: 'remove' }],
  })
  assert.equal(plan.prompt, '调整灯光')
  assert.ok(!('path' in plan) && !('weights' in plan) && !('url' in frames[0]))
  const guide = { ...frame, rgba: frame.rgba.slice().fill(255) }
  assert.equal(validateRequest({ ...message, frames: [frame, guide, frame] }).frames.length, 3)
  const ref = { width: 640, height: 512, rgba: new Uint8Array(640 * 512 * 4) }
  const swapped = { ...guide, width: 256, height: 128 }
  assert.throws(() => validateRequest({ ...message, frames: [frame, guide, ref] }), /尺寸/)
  assert.throws(() => validateRequest({ ...message, frames: [frame, swapped, frame] }), /尺寸/)
  assert.throws(() => validateRequest({ ...message, frames: [frame, guide, frame, frame] }), /过多/)
  guide.rgba[1] = 72
  assert.throws(() => validateRequest({ ...message, frames: [frame, guide, frame] }), /黑白选区/)
  assert.deepEqual(
    validateRequest({ ...message, variant: 'standard', steps: 25, cfg: 3, frames: [] }).frames,
    [],
  )
  for (const patch of [
    { provider: 'remote' },
    { id: 'id' },
    { variant: 'unknown' },
    { variant: undefined },
    { width: 127 },
    { height: 2050 },
    { width: 2048, height: 2048 },
    { compact: 1 },
    { prompt: '\x01abc' },
    { prompt: '  ' },
    { negative: 'x'.repeat(701) },
    { steps: 17 },
    { cfg: 2 },
    { seed: 1.3 },
    { seed: -1 },
    { frames: [frame, frame, frame] },
    { frames: [{ ...frame, rgba: new Uint8Array(15) }] },
    { frames: [{ ...frame, rgba: 'file' }] },
    { frames: [{ ...frame, height: 128, width: 256 }] },
  ])
    assert.throws(() => validateRequest({ ...message, ...patch }))
})
