import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { compileFunction } from 'node:vm'
import ts from 'typescript'
import { blank, type Edit } from '../../src/core/model.ts'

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

test('快速拖动只复制一次输入、合并中间请求，切换时终止工作并关闭迟到的位图', () => {
  const requests: { input?: ImageData; edit: Edit }[] = []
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
  const imports = { default: Worker, rasters: { retain(size: number) {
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
})

test('独立拖动线程总是从同一未调色输入开始，普通导出不可隐式借用它', async () => {
  const results: { image?: number; error?: string }[] = []
  const self = {
    onmessage: undefined as unknown as (event: { data: object }) => Promise<void>,
    postMessage(data: object) { results.push(data) },
  }
  class OffscreenCanvas {
    value = 0
    getContext() { return { putImageData: (image: ImageData) => { this.value = image.data[0] } } }
    transferToImageBitmap() { return this.value }
  }
  const imports = {
    regionReader() {}, setHardware() {},
    renderPixels(image: ImageData, target: Edit) {
      const output = structuredClone(image)
      output.data[0] += target.values.contrast
      return output
    },
  }
  load('engine/exportWorker.ts', imports, { self, OffscreenCanvas })
  await self.onmessage({ data: { draft: true, input, edit: edit(5) } })
  await self.onmessage({ data: { draft: true, edit: edit(8) } })
  await self.onmessage({ data: { preview: true, edit: edit(8) } })
  assert.equal(results[0].image, 12)
  assert.equal(results[1].image, 15)
  assert.equal(typeof results[2].error, 'string')
})
