import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { compileFunction } from 'node:vm'
import ts from 'typescript'
import { blank, type Edit } from '../../src/core/model.ts'
import { sameEdit } from '../../src/core/equality.ts'
import { hasShape, warpBaseKey } from '../../src/engine/portrait/warpBase.ts'
import { guardDefaults } from '../../src/engine/guard/mask.ts'
import { pack } from '../../src/engine/masks/raster.ts'

function load(path: string, imports: object, globals: object) {
  const { outputText } = ts.transpileModule(readFileSync(new URL('../../src/' + path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const api = {}
  compileFunction(outputText, ['require', 'exports'], { contextExtensions: [globals] })(() => imports, api)
  return api
}

const input = { width: 1, height: 1, data: Uint8ClampedArray.of(7, 8, 9, 255) } as ImageData
const edit = (value: number) => {
  const target = blank()
  target.values.contrast = value
  return target
}

function portrait(slimFace: number): Edit {
  return { ...edit(5), portrait: {
    landmarks: { faces: [[{ x: 0.4, y: 0.5 }]], bodies: [] },
    values: { slimFace, frequency: 20 }, people: {}, bodies: {}, manual: ['slimFace'],
  } }
}

test('拖动合并请求，形变复用输入直到前序变化，切换时关闭迟到的位图', () => {
  const requests: { input?: ImageData; edit: Edit; shape: boolean }[] = []
  let reply: (data: object) => void
  let stopped = 0, closed = 0, bytes = 0
  class Worker {
    onmessage!: (event: { data: object }) => void
    postMessage(data: object) {
      requests.push(structuredClone(data) as typeof requests[number])
      reply = result => this.onmessage({ data: result })
    }
    terminate() { stopped++ }
  }
  const imports = { default: Worker, sameEdit, hasShape, warpBaseKey, rasters: { retain(size: number) {
    bytes += size
    return () => { bytes -= size }
  } } }
  const document = { createElement: () => ({ getContext: () => ({ drawImage() {} }) }) }
  const hook = load('app/useDraftRender.ts', imports, { document, window: globalThis }) as
    typeof import('../../src/app/useDraftRender.ts')
  const published: unknown[] = []
  const frame = { image: { width: 1, height: 1, close() { closed++ } } }
  const session = hook.draftSession(input, false, canvas => published.push(canvas))
  for (let i = 0; i < 100; i++) session.render(edit(i))
  assert.equal(requests.length, 1)
  assert.equal(requests[0].input?.data[0], 7)
  assert.equal(bytes, 4)
  reply!(frame)
  assert.equal(published.length, 1)
  assert.equal(requests.length, 2)
  assert.equal(requests[1].input, undefined)
  assert.equal(requests[1].edit.values.contrast, 99)
  session.close()
  reply!(frame)
  session.close()
  assert.equal(stopped, 1)
  assert.equal(closed, 2)
  assert.equal(bytes, 0)
  assert.equal(published.length, 1)
  const retry = hook.draftSession(input, false, canvas => published.push(canvas))
  retry.render(edit(15))
  reply!({ error: 'failed' })
  retry.render(edit(16))
  assert.equal(published.at(-1), null)
  assert.equal(stopped, 2)
  assert.equal(requests.length, 3)
  assert.equal(bytes, 0)

  const guarded = portrait(8)
  guarded.guard = { ...guardDefaults, matte: pack(1, 1, 1, Uint8Array.of(255)) }
  const exposure = portrait(8), skin = portrait(8), moved = portrait(8)
  exposure.values.exposure = 0.5
  skin.portrait!.people[0] = { frequency: 0 }
  moved.portrait!.landmarks.faces[0][0].x = 0.6
  for (const changed of [exposure, skin, moved]) {
    const start = requests.length
    const drag = hook.draftSession(input, false, () => {})
    try {
      for (const step of [portrait(8), guarded, portrait(0), changed]) {
        drag.render(step)
        reply!(frame)
      }
      const sent = requests.slice(start)
      assert.deepEqual(sent.map(r => r.input), [input, undefined, undefined, input])
      assert.deepEqual(sent.map(r => r.shape), [true, true, true, false])
    } finally { drag.close() }
  }
  assert.equal(bytes, 0)
})

test('拖动线程复用形变前的底图，普通调色和导出仍独立渲染', async () => {
  const results: { image?: number | ImageData; error?: string }[] = []
  const self = {
    onmessage: undefined as unknown as (event: { data: object }) => Promise<void>,
    postMessage(data: object) { results.push(data) },
  }
  class OffscreenCanvas {
    value = 0
    getContext() { return { putImageData: (image: ImageData) => { this.value = image.data[0] } } }
    transferToImageBitmap() { return this.value }
  }
  let upstream = 0
  function renderShape(base: ImageData, target: Edit) {
    const output = structuredClone(base)
    output.data[0] += target.portrait?.values.slimFace ?? 0
    return output
  }
  const imports = {
    regionReader() {}, setHardware() {}, renderShape,
    withBackgroundMaster: (_background: unknown, _png: unknown, draw: () => ImageData) => draw(),
    renderPixels(image: ImageData, target: Edit, _overlay: boolean, keep?: (base: ImageData) => void) {
      upstream++
      const base = structuredClone(image)
      base.data[0] += target.values.contrast
      keep?.(base)
      return renderShape(base, target)
    },
  }
  load('engine/exportWorker.ts', imports, { self, OffscreenCanvas })
  await self.onmessage({ data: { draft: true, input, edit: edit(5) } })
  await self.onmessage({ data: { draft: true, edit: edit(8) } })
  await self.onmessage({ data: { preview: true, edit: edit(8) } })
  assert.equal(results[0].image, 12)
  assert.equal(results[1].image, 15)
  assert.equal(typeof results[2].error, 'string')

  upstream = 0
  const draft = { draft: true, shape: true }
  await self.onmessage({ data: { ...draft, input, edit: portrait(8) } })
  for (const value of [12, 0, 8]) await self.onmessage({ data: { ...draft, edit: portrait(value) } })
  assert.deepEqual(results.slice(3).map(r => r.image), [20, 24, 12, 20])
  assert.equal(upstream, 1)
  await self.onmessage({ data: { edit: portrait(8) } })
  assert.equal(results.at(-1)?.error, '未读取图像')
  await self.onmessage({ data: { input, edit: portrait(8) } })
  assert.equal((results.at(-1)?.image as ImageData).data[0], 20)
  assert.equal(upstream, 2)
})
