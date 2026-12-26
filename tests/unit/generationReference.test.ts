import assert from 'node:assert/strict'
import test from 'node:test'
import { createReferenceReader, type Reference } from '../../src/features/generation/reference.ts'

const file = (name: string) => new File(['fixture'], name, { type: 'image/jpeg' })
function fixture() {
  const accepted: Reference[] = []
  const closed: string[] = []
  const warnings: string[] = []
  const loading: boolean[] = []
  const pending = new Map<string, PromiseWithResolvers<ImageBitmap>>()
  const reader = createReferenceReader({
    canvas: (width, height) =>
      ({
        width,
        height,
        getContext: () => ({ drawImage() {} }),
      }) as unknown as HTMLCanvasElement,
    accept: (ref) => accepted.push(ref),
    loading: (busy) => loading.push(busy),
    warn: (s) => {
      if (s) warnings.push(s)
    },
    decode: async ({ name }) => {
      const task = Promise.withResolvers<ImageBitmap>()
      pending.set(name, task)
      return task.promise
    },
  })
  function finish(name: string, width = 3600, height = 2400) {
    pending.get(name)!.resolve({ width, height, close: () => closed.push(name) } as unknown as ImageBitmap)
  }
  return { reader, accepted, closed, warnings, loading, pending, finish }
}

test('取消读取、切换模式或恢复候选时，迟到的参考图不回填也不影响下一次读取', async () => {
  const { reader, accepted, closed, warnings, loading, finish } = fixture()
  const old = reader.load(file('A'))
  assert.equal(reader.busy, true)
  reader.cancel()
  assert.equal(reader.busy, false)
  const fresh = reader.load(file('B'))
  finish('A')
  await old
  assert.equal(reader.busy, true)
  assert.deepEqual(accepted, [])
  finish('B')
  await fresh
  assert.deepEqual(
    accepted.map(({ name, image }) => [name, image.width, image.height]),
    [['B', 1200, 800]],
  )
  assert.deepEqual(closed, ['A', 'B'])
  assert.deepEqual(warnings, [])
  assert.deepEqual(loading, [true, false, true, false])
  assert.equal(reader.busy, false)
})

test('连续改选只接收最后一张，旧任务的报错不覆盖成功结果', async () => {
  const { reader, accepted, warnings, pending, finish } = fixture()
  const old = reader.load(file('A'))
  const fresh = reader.load(file('B'))
  finish('B')
  await fresh
  pending.get('A')!.reject(Error('旧解码失败'))
  await old
  assert.deepEqual(warnings, [])
  assert.deepEqual(
    accepted.map(({ name }) => name),
    ['B'],
  )
  assert.equal(reader.busy, false)
})

test('无效文件、过窄图像与解码失败都解除等待，能够再次选择', async () => {
  const { reader, accepted, closed, warnings, loading, pending, finish } = fixture()
  await reader.load(new File([], 'empty.jpg', { type: 'image/jpeg' }))
  assert.equal(pending.size, 0)
  const thin = reader.load(file('thin'))
  finish('thin', 800, 15)
  await thin
  const broken = reader.load(file('broken'))
  pending.get('broken')!.reject(Error('读取失败'))
  await broken
  assert.equal(warnings.length, 3)
  assert.deepEqual(loading, [true, false, true, false, true, false])
  assert.deepEqual(closed, ['thin'])
  assert.deepEqual(accepted, [])
  assert.equal(reader.busy, false)
})

test('解码没有回应时恢复操作，超时后的位图仍会立即释放', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { reader, accepted, closed, warnings, finish } = fixture()
  const task = reader.load(file('slow'))
  t.mock.timers.tick(30000)
  assert.equal(reader.busy, false)
  assert.match(warnings[0], /超时/)
  const fresh = reader.load(file('new'))
  finish('new')
  await fresh
  finish('slow')
  await task
  assert.deepEqual(closed, ['new', 'slow'])
  assert.deepEqual(
    accepted.map(({ name }) => name),
    ['new'],
  )
  assert.equal(reader.busy, false)
})
