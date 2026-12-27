import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PhotoSources } from '../../src/app/photoSources.ts'
const a = { width: 4, height: 5 }
test('连续选 RAW 时跳过已离开的照片，已有缓存不排队，失败后继续下一张', async () => {
  const cache = new PhotoSources<typeof a>(320)
  const seen: string[] = []
  const load = (name: string) => async () => { seen.push(name); return a }
  await cache.get('warm', load('warm'))
  const gate = Promise.withResolvers<typeof a>()
  const first = cache.focus('a', () => gate.promise, () => true)
  const skipped = cache.focus('b', load('b'), () => false)
  const last = cache.focus('c', load('c'), () => true)
  assert.equal(await cache.focus('warm', load('again'), () => true), a)
  assert.deepEqual(seen, ['warm'])
  gate.reject(Error('offline'))
  await assert.rejects(first, /offline/)
  assert.equal(await skipped, undefined)
  assert.equal(await last, a)
  assert.deepEqual(seen, ['warm', 'c'])
})
test('同图并发预览和套用共用一次解码，失败后可重试', async () => {
  const c = new PhotoSources<typeof a>(160)
  let reads = 0
  const load = async () => {
    reads++
    return { ...a }
  }
  const [one, two] = await Promise.all([c.get('a0', load), c.get('a0', load)])
  assert.equal(one, two)
  assert.equal(reads, 1)
  await assert.rejects(
    c.get('a1', async () => {
      throw Error('missing')
    }),
  )
  assert.notEqual(await c.get('a1', load), one)
  assert.equal(await c.get('a0', load), one)
  await c.get('other', load)
  assert.equal(await c.get('a0', load), one)
  await c.get('a1', load)
  assert.equal(reads, 4)
})
test('不驻留过大、禁用或超过张数限制的预览', async () => {
  const fresh = async () => ({ ...a })
  for (const amount of [0, 79]) {
    const c = new PhotoSources<typeof a>(amount)
    assert.notEqual(await c.get('a', fresh), await c.get('a', fresh))
  }
  const c = new PhotoSources<typeof a>(80 * 100)
  const first = await c.get('0', fresh)
  for (let i = 1; i <= 32; i++) await c.get(String(i), fresh)
  assert.notEqual(await c.get('0', fresh), first)
})
