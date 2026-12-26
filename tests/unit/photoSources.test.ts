import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PhotoSources } from '../../src/app/photoSources.ts'
const a = { width: 4, height: 5 }
test('同图预览、悬停和套用共用一次解码，失败后可重试', async () => {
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
