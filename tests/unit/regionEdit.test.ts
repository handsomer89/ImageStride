import assert from 'node:assert/strict'
import test from 'node:test'
import { initialDraft, updateDraft } from '../../src/features/generation/draft.ts'
import {
  allowsReference,
  chooseMode,
  chooseRegionTask,
  instruction,
  readWorkflow,
  saveWorkflow,
  startWorkflow,
  templateFor,
  type RegionTask,
} from '../../src/engine/generation/workflow.ts'
import { entire, focusBox, maskBounds, soften, type Box } from '../../src/engine/generation/geometry.ts'
import {
  clipPatch,
  matchPatch,
  patchArea,
  patchBounds,
  patchReferenceSize,
  prepareGuide,
  stampLayout,
} from '../../src/engine/generation/patch.ts'
import { emptyMarks, maxMarks, rasterize, updateMarks, type Mark } from '../../src/engine/generation/marks.ts'
import type { Mask } from '../../src/engine/generation/selection.ts'

const fill = (regionTask: RegionTask) => startWorkflow({ mode: 'fill', regionTask })
const matte = (width: number, height: number): Mask => ({
  width,
  height,
  alpha: new Uint8Array(width * height),
})
const bitmap = (width: number, height: number, rgba = [63, 94, 122, 255]) => {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let p = 0; p < data.length; p += 4) data.set(rgba, p)
  return { width, height, data } as ImageData
}

test('创意入口分开提供换物、消除、建筑和道具修复，硬件判定保留指定模板', () => {
  assert.equal(fill('replace').name, '手持物替换')
  assert.equal(fill('remove').name, '擦除杂物')
  assert.equal(fill('restore').name, '建筑修复')
  const prop = startWorkflow({ mode: 'fill', initialTemplate: '道具修复' })
  assert.equal(prop.regionTask, 'restore')
  assert.match(prop.prompt, /道具/)
  assert.equal(startWorkflow({ mode: 'fill', initialTemplate: '墙面修复' }).name, '建筑修复')
  assert.equal(startWorkflow({ mode: 'edit', initialTemplate: '移除飞鸟' }).mode, 'edit')
  const d = initialDraft({ mode: 'fill', regionTask: 'replace', compact: false })
  const ready = updateDraft(d, {
    type: 'ready',
    state: { variant: 'turbo4', plan: { resolution: 512, compact: true } },
  })
  assert.deepEqual(ready.workflow, { ...fill('replace'), variant: 'turbo4', resolution: 512 })
  const bird = startWorkflow({ mode: 'fill', initialTemplate: '移除飞鸟' })
  assert.match(bird.prompt, /飞鸟/)
  assert.equal(bird.regionTask, 'remove')
  const next = chooseRegionTask(ready.workflow, 'restore')
  assert.equal(next.variant, 'turbo4')
  assert.equal(next.resolution, 512)
  assert.equal(next.name, '建筑修复')
  for (const other of ['extend', 'insert', 'edit', 'background', 'draw'] as const) {
    const changed = chooseMode(next, other)
    assert.ok(!Object.hasOwn(changed, 'regionTask'))
    assert.deepEqual(readWorkflow(saveWorkflow(changed)), changed)
  }
})

test('分享只保存任务和指令，不带选区、参考图或路径，旧 fill 无任务字段可读', () => {
  const { regionTask: _, ...old } = fill('remove')
  assert.deepEqual(readWorkflow(saveWorkflow(old)), old)
  for (const action of ['replace', 'remove', 'restore'] as const) {
    const w = { ...fill(action), name: '个人局部方案' }
    assert.deepEqual(readWorkflow(saveWorkflow(w)), w)
    const plain = instruction(w, false)
    assert.match(plain, /<image1>.*<image2>/)
    assert.doesNotMatch(plain, /<image3>|画面中部/)
    const reference = instruction(w, true)
    assert.equal(allowsReference(w), action !== 'remove')
    assert.equal(reference.includes('<image3>'), action !== 'remove')
    assert.ok(instruction({ ...w, prompt: '物'.repeat(1800) }, true).length < 2600)
    if (action === 'restore') assert.match(reference, /修复材质/)
    if (action === 'replace') assert.match(reference, /手指/)
  }
  for (const invalid of [
    { ...old, regionTask: 'toString' },
    { ...old, regionTask: [] },
    { ...old, regionTask: '__proto__' },
    { ...old, regionTask: null },
    { ...old, reference: 'C:/path' },
    { ...old, mask: [] },
    { ...templateFor('draw'), regionTask: 'remove' },
    { ...templateFor('insert'), regionTask: 'replace', placement: { x: 0.2, y: 0.3, size: 0.1 } },
  ])
    assert.throws(() =>
      readWorkflow(JSON.stringify({ format: 'ImageStride Workflow', version: 1, workflow: invalid })),
    )
})

test('第三帧小图按长宽比缩放，普通和紧凑两档都不越过进程像素上限', () => {
  for (let i = 1; i < 4000; i++) {
    const ref = { width: i, height: 270 }
    const first = patchReferenceSize(ref, false)
    const second = patchReferenceSize(ref, true)
    for (const { width, height } of [first, second]) {
      assert.equal((width % 32) + (height % 32), 0)
      assert.ok(width >= 128 && height >= 128 && width <= 2048 && height <= 2048)
      assert.ok(width * height <= 300000)
    }
    assert.ok(second.width * second.height <= first.width * first.height)
  }
})

test('固定选区的取景不漏四角，移除小物件用更紧的取景，换物保留更大环境', () => {
  const mask = matte(607, 911)
  const { width: w, height: h, alpha } = mask
  for (const [x, y] of [
    [0, 0],
    [w - 1, h - 1],
    [0, h - 1],
    [w - 1, 0],
    [413, 214],
  ]) {
    alpha.fill(0)
    alpha[y * w + x] = 255
    const crops = (['remove', 'restore', 'replace'] as const).map((task) => focusBox(alpha, mask, task))
    assert.ok(crops[0].h < crops[1].h && crops[1].h < crops[2].h)
    for (const box of crops) {
      assert.ok(
        box.x <= x / w &&
          box.y <= y / h &&
          box.x + box.w >= (x + 1) / w - 1e-9 &&
          box.y + box.h >= (y + 1) / h - 1e-9,
      )
      const actual = patchBounds(box, { width: 4013, height: 6089 })
      assert.ok(actual.left + actual.width <= 4013 && actual.top + actual.height <= 6089)
    }
  }
  assert.deepEqual(patchBounds(entire, { width: 57, height: 31 }), { left: 0, top: 0, width: 57, height: 31 })
})

const outline = (x: number, y: number, r: number, b: number): Mark => ({
  mode: 'lasso',
  points: [
    [x, y],
    [r, y],
    [r, b],
    [x, b],
  ].map(([x, y]) => ({ x, y, r: 0 })),
})
test('圈选按像素中心填充，擦除、排除皮肤和后续手绘按顺序生效，原始蒙版只读', () => {
  const source = matte(50, 40)
  const full = rasterize(source, [outline(0, 0, 1, 1)])
  assert.ok(full.alpha.every((n) => n === 255))
  assert.ok(source.alpha.every((n) => n === 0))
  const a = outline(0.1, 0.25, 0.9, 0.75)
  const b: Mark = { mode: 'remove', points: [{ x: 0.5, y: 0.5, r: 0.1 }] }
  const skin = new Uint8Array(source.alpha.length)
  skin[14 * 50 + 11] = 250
  skin[14 * 50 + 12] = 60
  const marks: Mark[] = [a, b, { mode: 'protect', skin }]
  const early = rasterize(source, [a])
  assert.deepEqual(maskBounds(early.alpha, source), { x: 5, y: 10, r: 45, b: 30 })
  assert.equal(early.alpha.filter((n) => n).length, 800)
  const hole = rasterize(source, [a, b], { base: source, marks: [a], result: early })
  assert.deepEqual(hole, rasterize(source, [a, b]))
  assert.equal(hole.alpha[20 * 50 + 25], 0)
  assert.equal(early.alpha[20 * 50 + 25], 255)
  const protectedMask = rasterize(source, marks)
  assert.equal(protectedMask.alpha[14 * 50 + 11], 0)
  assert.equal(protectedMask.alpha[14 * 50 + 12], 128)
  const fixed = rasterize(source, [...marks, { mode: 'add', points: [{ x: 0.23, y: 0.3625, r: 0.05 }] }])
  assert.equal(fixed.alpha[14 * 50 + 11], 255)
  assert.equal(protectedMask.alpha[14 * 50 + 11], 0)
  assert.throws(() => rasterize(source, [{ mode: 'protect', skin: new Uint8Array(2) }]), /尺寸/)
})

test('选区画笔能撤销和重做，续画清空重做分支，恢复候选不会污染其它选区', () => {
  const first = outline(0.1, 0.3, 0.6, 0.8)
  const second = outline(0.7, 0.3, 0.9, 0.7)
  const once = updateMarks(emptyMarks, { type: 'draw', mark: first })
  const both = updateMarks(once, { type: 'draw', mark: second })
  const rewind = updateMarks(both, { type: 'undo' })
  assert.deepEqual(rewind.marks, once.marks)
  assert.deepEqual(updateMarks(rewind, { type: 'redo' }), both)
  const next = updateMarks(rewind, { type: 'draw', mark: first })
  assert.equal(next.future.length, 0)
  assert.deepEqual(updateMarks(next, { type: 'reset', marks: once.marks }), once)
  assert.deepEqual(updateMarks(both, { type: 'reset' }), emptyMarks)
  assert.deepEqual(both.marks, [first, second])
  const max = { marks: Array.from({ length: maxMarks }, () => first), future: [] }
  assert.equal(updateMarks(max, { type: 'draw', mark: first }), max)
})

test('模型收到不含彩色叠加的二值范围图，细小但仍可见的笔画保留', () => {
  const bytes = Uint8Array.of(0, 1, 2, 3, 23, 2, 0, 255, 24, 0, 1, 11, 255, 0, 0, 20)
  prepareGuide(bytes)
  assert.deepEqual([...bytes], [0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255, 255, 255, 255, 255, 255])
  assert.throws(() => prepareGuide(Uint8Array.of(12, 12, 12, 255)), /太小/)
})

test('原始比例补片登记到当前裁剪，4500 万像素图层仅缩小预览，母版逐像素对齐', () => {
  const mask = matte(500, 300)
  const small = rasterize(mask, [outline(0.2, 0.3, 0.5, 0.7)])
  const frame = { width: 3000, height: 1800 }
  const info = stampLayout(small, frame)
  assert.equal(info.width, 904)
  assert.equal(info.height, 724)
  assert.equal(info.reduced, false)
  assert.deepEqual(patchArea(null, info.area), info.area)
  const crop = { x: 0.1, y: 0.2, w: 0.5, h: 0.33 }
  const area = patchArea(crop, info.area)
  assert.equal(area.x, 0.1 + 0.5 * info.area.x)
  assert.equal(area.y, 0.2 + 0.33 * info.area.y)
  for (const size of [
    { width: 8192, height: 4096 },
    { width: 1640, height: 16000 },
    { width: 6000, height: 4000 },
    { width: 6040, height: 4032 },
    { width: 8256, height: 5504 },
  ]) {
    const full = rasterize(mask, [outline(0, 0, 1, 1)])
    const native = stampLayout(full, size)
    assert.equal(native.reduced, false)
    assert.deepEqual([native.width, native.height], [size.width, size.height])
    const stamp = stampLayout(full, size, true)
    assert.ok(stamp.reduced)
    assert.ok(stamp.width <= 2048 && stamp.height <= 2048 && stamp.width * stamp.height <= 2560000)
    assert.deepEqual(stamp.area, entire)
  }
  const giant = stampLayout(rasterize(mask, [outline(0, 0, 1, 1)]), { width: 13000, height: 9000 })
  assert.ok(giant.reduced && giant.width * giant.height <= 64000000)
})

test('补片落到奇数尺寸成片，所有蒙版外像素和内部擦除孔保持完全透明，分块不扩散', () => {
  const mask = matte(47, 29)
  const { alpha } = mask
  for (let i = 0; i < alpha.length; i++) alpha[i] = i % 3 === 0 ? 0 : i % 5 === 0 ? 88 : 255
  const orig = alpha.slice()
  for (const feather of [0, 3, 48]) {
    const soft = soften(alpha, 47, 29, feather)
    const w = 311,
      h = 173
    const whole = bitmap(w, h, [81, 170, 211, 188])
    clipPatch(whole, entire, mask, soft)
    for (let y = 0; y < h; y += 19)
      for (let x = 0; x < w; x += 23) {
        const a = Math.min(23, w - x),
          b = Math.min(19, h - y)
        const img = bitmap(a, b, [81, 170, 211, 188])
        const view: Box = { x: x / w, y: y / h, w: a / w, h: b / h }
        clipPatch(img, view, mask, soft)
        for (let j = 0; j < b; j++)
          for (let i = 0; i < a; i++) {
            const p = 4 * (j * a + i),
              q = 4 * ((y + j) * w + x + i)
            const bound =
              alpha[Math.floor(((y + j + 0.5) * 29) / h) * 47 + Math.floor(((x + i + 0.5) * 47) / w)]
            if (!bound) assert.equal(img.data[p] | img.data[p + 1] | img.data[p + 2] | img.data[p + 3], 0)
            assert.ok(img.data[p + 3] <= bound)
            assert.equal(img.data[p + 3], whole.data[q + 3])
          }
      }
  }
  assert.deepEqual(alpha, orig)
  assert.throws(() => clipPatch(bitmap(5, 2), entire, mask, new Uint8Array(4)), /尺寸/)
})

test('局部色差校正只借用邻近可信背景，压低窄接缝，保留新物件中心以及原片', () => {
  const size = { width: 300, height: 200 }
  const base = bitmap(size.width, size.height, [176, 120, 78, 255])
  const before = base.data.slice()
  const patch = bitmap(size.width, size.height, [151, 130, 81, 255])
  const mask = new Uint8Array(base.data.length)
  for (let y = 35; y < 170; y++)
    for (let x = 63; x < 245; x++) {
      const p = (y * size.width + x) * 4
      mask.fill(255, p, p + 4)
    }
  const src = new Uint8Array(base.data.buffer)
  matchPatch(src, patch.data, mask, size, 'restore')
  const at = (x: number, y: number) => (y * size.width + x) * 4
  const edge = at(63, 99)
  assert.ok(patch.data[edge] > 162)
  assert.ok(patch.data[edge + 1] < 128)
  assert.ok(patch.data[edge + 2] < 81)
  assert.equal(patch.data[at(62, 99)], 151)
  assert.equal(patch.data[at(124, 99)], 151)
  assert.deepEqual(base.data, before)
  const isolated = bitmap(size.width, size.height, [16, 30, 42, 255])
  const prior = isolated.data.slice()
  matchPatch(src, isolated.data, mask, size, 'remove')
  assert.deepEqual(isolated.data, prior)
  assert.throws(() => matchPatch(src, new Uint8ClampedArray(src.length), mask, size, 'restore'), /透明/)
  assert.throws(() => matchPatch(src, isolated.data, new Uint8Array(22), size, 'replace'), /尺寸/)
})
