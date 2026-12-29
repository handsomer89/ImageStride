import test from 'node:test'
import assert from 'node:assert/strict'
import {
  layerBox,
  sanitizePlacement,
  inspectLayer,
  materialBounds,
  sealPhoto,
  constrainAlpha,
} from '../../src/engine/generation/alpha.ts'
import { blendStrip, cleanMatte } from '../../src/engine/generation/edges.ts'
import {
  defaults,
  hasMask,
  instruction,
  isolatedRegion,
  readWorkflow,
  sampling,
  saveWorkflow,
  templateFor,
  workflows,
} from '../../src/engine/generation/workflow.ts'
import { canComposite, extended } from '../../src/engine/generation/geometry.ts'

function image(width: number, height: number, bytes?: number[]) {
  return {
    width,
    height,
    data: bytes ? new Uint8ClampedArray(bytes) : new Uint8ClampedArray(width * height * 4),
  } as ImageData
}
test('原生透明通道只依赖覆盖率，不按绿色、白色或黑色抠像', () => {
  const data = new Uint8ClampedArray([0, 255, 0, 255, 255, 255, 255, 128, 0, 0, 0, 253, 0, 128, 14, 250])
  constrainAlpha(data, new Uint8Array([255, 128, 249, 0]))
  assert.deepEqual([...data], [0, 255, 0, 255, 255, 255, 255, 128, 0, 0, 0, 249, 0, 0, 0, 0])
  assert.throws(() => constrainAlpha(data, new Uint8Array(3)))
})
test('模型若画错区域或者根本没有透明底，必须得到不同结果', () => {
  const src = new Uint8Array(4 * 128)
  for (let i = 0; i < 96; i++) src[4 * i + 3] = 255
  const a = src.slice()
  assert.equal(inspectLayer(a, src).kind, 'native')
  a.fill(255, 96 * 4, 112 * 4)
  assert.equal(inspectLayer(a, src).kind, 'bounded')
  assert.equal(inspectLayer(a.fill(255), src).kind, 'selection')
  assert.throws(() => inspectLayer(a.fill(0), src), /不匹配/)
})
test('添加物件只裁去透明留白，不把画布上几乎不可见的噪声作为轮廓', () => {
  const frame = image(40, 40)
  frame.data[3] = 2
  for (let y = 10; y < 24; y++) for (let x = 10; x < 20; x++) frame.data[(y * 40 + x) * 4 + 3] = 220
  assert.deepEqual(materialBounds(frame), { x: 8, y: 8, width: 14, height: 18 })
  assert.equal(frame.data[3], 0)
  assert.throws(() => materialBounds(image(10, 10)))
  assert.throws(() => materialBounds(image(10, 10, Array(400).fill(255))))
  const placement = sanitizePlacement({ x: 1.1, y: -0.02, size: 0.25 })
  assert.deepEqual(placement, { x: 1, y: 0, size: 0.25 })
  assert.deepEqual(layerBox({ width: 800, height: 500 }, { width: 640, height: 320 }, placement), {
    x: 700,
    y: -50,
    width: 200,
    height: 100,
  })
})

function frame(width: number, height: number) {
  const { data } = image(width, height)
  function put(x: number, y: number, alpha: number, w = 1, h = 1) {
    for (let v = y; v < y + h; v++)
      for (let u = x; u < x + w; u++) data.set([7, 218, 66, alpha], (v * width + u) * 4)
  }
  return { width, height, data, put }
}

test('透明物件不因画布角落的孤点和边缘噪声而缩小', () => {
  const img = frame(128, 96)
  img.put(40, 32, 210, 20, 18)
  img.put(0, 0, 255)
  img.put(126, 95, 119, 2)
  img.put(105, 12, 23, 6, 6)
  img.put(1, 37, 2)
  assert.deepEqual(materialBounds(img), { x: 38, y: 30, width: 24, height: 22 })
  assert.equal(img.data[(37 * img.width + 1) * 4 + 3], 0)
})

test('斜向连接的细线、微弱投影和绿色材质均保留，边沿不被裁短', () => {
  const img = frame(128, 96)
  img.put(40, 32, 215, 20, 18)
  for (let i = 0; i < 9; i++) img.put(60 + i, 31 - i, 12)
  img.put(43, 52, 21, 30, 3)
  img.put(60, 53, 45)
  const before = img.data.slice()
  assert.deepEqual(materialBounds(img), { x: 38, y: 21, width: 37, height: 36 })
  assert.deepEqual(img.data, before)
})

test('独立小物件在大画布中仍能定位，多个主体都纳入裁剪范围', () => {
  const img = frame(512, 512)
  img.put(240, 255, 255, 3, 3)
  assert.deepEqual(materialBounds(img), { x: 232, y: 247, width: 19, height: 19 })
  img.put(360, 200, 180, 6, 4)
  assert.deepEqual(materialBounds(img), { x: 232, y: 192, width: 142, height: 74 })
})

test('不将近透明的底色当作贯穿整张画布的投影，且换行处没有错误连接', () => {
  const img = frame(80, 70)
  img.put(0, 0, 11, img.width, img.height)
  img.put(72, 30, 255, 8, 6)
  img.put(0, 32, 255)
  assert.deepEqual(materialBounds(img), { x: 70, y: 28, width: 10, height: 10 })
})

test('仅散点、实色整图、无数据和非法尺寸都不能冒充透明素材', () => {
  const img = frame(64, 64)
  for (let y = 0; y < img.height; y += 4) for (let x = 0; x < img.width; x += 4) img.put(x, y, 210)
  assert.throws(() => materialBounds(img), /独立的透明物件/)
  img.data.fill(255)
  assert.throws(() => materialBounds(img), /独立的透明物件/)
  img.data.fill(0)
  assert.throws(() => materialBounds(img), /独立的透明物件/)
  assert.throws(() => materialBounds({ ...img, width: 65 }), /尺寸/)
})

test('只校正实色画面中的近不透明噪声，保留颜色、真实透明度及透明素材', () => {
  const photo = Uint8ClampedArray.of(10, 120, 48, 255, 31, 71, 52, 245, 1, 4, 7, 255)
  const original = Uint8Array.from(photo, (v, i) => (i % 4 === 3 ? 255 : v))
  for (const mode of ['extend', 'edit', 'fill', 'draw'] as const) {
    const data = photo.slice()
    sealPhoto(data, templateFor(mode), mode === 'draw' ? undefined : original)
    assert.deepEqual([...data], [...original])
  }
  for (const row of [
    templateFor('insert'),
    { ...templateFor('edit'), region: 'sky' as const },
    { ...templateFor('draw'), prompt: '水彩，透明背景' },
    { ...templateFor('draw'), prompt: 'Transparent layer' },
  ]) {
    const data = photo.slice()
    sealPhoto(data, row)
    assert.deepEqual(data, photo)
  }
  const translucent = photo.slice()
  translucent[3] = 90
  const copy = translucent.slice()
  sealPhoto(copy, templateFor('draw'))
  assert.deepEqual(copy, translucent)
  const edit = photo.slice()
  sealPhoto(edit, templateFor('edit'), new Uint8Array(translucent))
  assert.deepEqual(edit, photo)
})

test('照片工作流保存位置、保留 INT4 采样表，非法坐标不会写入', () => {
  const w = {
    ...templateFor('insert'),
    variant: 'turbo4' as const,
    placement: { x: 0.2, y: 0.5, size: 0.35 },
  }
  assert.deepEqual(readWorkflow(saveWorkflow(w)), w)
  assert.deepEqual(sampling(w), { steps: 8, cfg: 1 })
  assert.throws(() => saveWorkflow({ ...w, placement: { x: 0.5, y: -1, size: 0.2 } }))
  assert.throws(() => saveWorkflow({ ...w, placement: { ...w.placement, path: 'remote' } } as typeof w))
  assert.throws(() => saveWorkflow({ ...defaults, placement: w.placement }))
  for (const region of ['clothing', 'sky', 'background'] as const) {
    const flow = { ...defaults, region }
    assert.ok(isolatedRegion(flow))
    assert.match(instruction(flow, false), /alpha channel/)
  }
  assert.ok(!isolatedRegion(templateFor('fill')))
  assert.doesNotMatch(instruction(templateFor('draw'), false), /alpha channel/)
})
test('添加物件保留指定数量、透明边缘和唯一外观参考，天空编辑允许修改云层', () => {
  const w = { ...templateFor('insert'), prompt: '两枝并排的郁金香，一枝粉色一枝白色。' }
  const plain = instruction(w, false)
  assert.ok(plain.includes(w.prompt))
  assert.match(plain, /指定数量.*透明空间.*alpha channel/)
  assert.doesNotMatch(plain, /一个独立|<image/)
  assert.deepEqual(instruction(w, true).match(/<image\d+>/g), ['<image1>'])
  const sky = instruction({ ...defaults, region: 'sky', prompt: '去除一朵乌云' }, false)
  assert.match(sky, /sky layer.*去除一朵乌云.*alpha channel/)
  assert.doesNotMatch(sky, /Change the colors/)
})
test('更换背景只生成整幅空景，选区留给本地合成，原有编辑模式保持透明图层', () => {
  const backgrounds = workflows.filter((w) => w.mode === 'background')
  assert.deepEqual(backgrounds.map((w) => w.name), ['影棚布景'])
  const imported = readWorkflow(saveWorkflow({
    ...templateFor('background'),
    name: '户外婚礼',
    prompt: '自然光下的户外婚礼草坪，近处草地开阔，远处的白色花拱与两排浅色空椅轻微虚化。',
  }))
  for (const w of [...backgrounds, imported]) {
    assert.ok(hasMask(w))
    assert.equal(isolatedRegion(w), false)
    assert.doesNotMatch(w.prompt, /保留.*人物|替换背景|背景替换/)
    const plain = instruction(w, false)
    assert.ok(plain.startsWith(w.prompt))
    assert.match(plain, /无人空景.*整个画幅.*四边/)
    assert.doesNotMatch(plain, /<image|alpha|rgba|transparen|透明|发丝|原照片/i)
    assert.equal(plain, instruction(w, false, false))
    const withRef = instruction(w, true)
    assert.deepEqual(withRef.match(/<image\d+>/g), ['<image1>'])
    assert.doesNotMatch(withRef, /alpha|rgba|transparen|透明|原照片/i)
  }
  const edit = { ...defaults, region: 'background' as const, prompt: '修补墙面裂痕' }
  assert.equal(isolatedRegion(edit), true)
  assert.match(instruction(edit, true), /<image1>.*<image2>.*修补墙面裂痕.*alpha channel/)
})
test('旧背景工作流只在发送时去掉人物保护后缀，保留用户指定的场景和光线', () => {
  const legacy = {
    ...templateFor('background'),
    prompt: '把背景替换为山顶观景台，薄雾和清晨的逆光。保留前景人物和发丝。',
  }
  const restored = readWorkflow(saveWorkflow(legacy))
  const text = instruction(restored, false)
  assert.ok(text.startsWith('山顶观景台，薄雾和清晨的逆光。'))
  assert.doesNotMatch(text, /灰米色|影棚|保留前景|发丝|<image|alpha|rgba|透明/i)
  assert.deepEqual(restored, legacy)
  const lawn = { ...legacy, prompt: '将背景替换为暖阳下的草坪。保留近处人物及轮廓，没有额外人物。' }
  assert.ok(instruction(lawn, false).startsWith('暖阳下的草坪。'))
  assert.doesNotMatch(instruction(lawn, false), /山顶|近处人物|额外人物/)
  const custom = { ...legacy, prompt: '雨后庭院，保留前景花枝和透明玻璃的倒影。' }
  assert.ok(instruction(custom, false).startsWith(custom.prompt))
  const stale = { ...legacy, prompt: '<image2>林中小径' }
  assert.doesNotMatch(instruction(stale, false), /<image/)
  assert.deepEqual(instruction(stale, true).match(/<image\d+>/g), ['<image1>'])
  assert.throws(() => instruction({ ...legacy, prompt: '保留前景人物和发丝。' }, false), /背景场景/)
  assert.ok(instruction({ ...legacy, prompt: '景'.repeat(1800) }, true).length <= 2600)
})
test('只校正背景半透明边缘，保留原片和不透明区域', () => {
  const src = image(3, 1, [50, 50, 50, 255, 85, 130, 85, 255, 120, 210, 120, 255])
  const old = src.data.slice()
  const dst = image(3, 1, [80, 81, 82, 255, 100, 100, 100, 255, 120, 120, 120, 255])
  cleanMatte(src, dst, new Uint8Array([0, 128, 255]))
  assert.deepEqual(src.data, old)
  assert.deepEqual([...dst.data.slice(0, 4)], [80, 81, 82, 255])
  assert.deepEqual([...dst.data.slice(8)], [120, 120, 120, 255])
  assert.ok(dst.data[5] < dst.data[4])
})
test('透明天空小幅缩边时借用邻近霞光，保留细发明暗和手动擦掉的区域', () => {
  const src = image(4, 1, [32, 40, 37, 255, 95, 120, 144, 255, 153, 186, 227, 255, 155, 185, 225, 255])
  const dst = image(4, 1, [0, 0, 0, 0, 0, 0, 0, 0, 150, 114, 108, 43, 245, 181, 179, 255])
  const alpha = new Uint8Array([0, 125, 200, 255])
  const fallback = image(4, 1, [...dst.data])
  cleanMatte(src, dst, alpha, true)
  constrainAlpha(dst.data, alpha)
  assert.deepEqual([...dst.data.slice(0, 4)], [0, 0, 0, 0])
  assert.deepEqual([...dst.data.slice(4, 8)], [185, 116, 98, 125])
  assert.equal(dst.data[11], 200)
  assert.deepEqual([...dst.data.slice(12)], [245, 181, 179, 255])
  cleanMatte(src, fallback, alpha)
  assert.equal(fallback.data[7], 0)
  const isolated = image(4, 1)
  cleanMatte(src, isolated, alpha, true)
  assert.ok(!isolated.data.some(Boolean))
})

test('扩图各方向只修正边界外侧，保留幅面中心和远端内容', () => {
  for (const vertical of [false, true])
    for (const leading of [false, true]) {
      const area = image(
        vertical ? 11 : 1,
        vertical ? 1 : 11,
        Array.from({ length: 44 }, (_, i) => (i % 4 === 3 ? 255 : 80)),
      )
      blendStrip(area, image(1, 1, [110, 110, 110, 255]), vertical, leading)
      assert.equal(area.data[(leading ? 10 : 0) * 4], 80)
      assert.equal(area.data[(leading ? 9 : 1) * 4], 110)
      assert.ok(area.data[(leading ? 0 : 10) * 4] < 84)
    }
  assert.ok(canComposite(extended({ width: 6000, height: 4000 }, { extend: 25, side: 'all' })))
  assert.ok(!canComposite(extended({ width: 6000, height: 4000 }, { extend: 100, side: 'all' })))
  assert.ok(!canComposite({ width: 16385, height: 100 }))
})
