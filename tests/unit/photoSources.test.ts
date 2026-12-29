import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PhotoSources, sourceBytes } from '../../src/app/photoSources.ts'
import { blank } from '../../src/core/model.ts'
import { denoiseKey, developDefaults } from '../../src/engine/develop/settings.ts'
const a = { width: 4, height: 5 }
const pixels = (value: number) => ({ ...a, data: new Uint8ClampedArray(80).fill(value) } as ImageData)

test('普通 JPEG 与 RAW 切回时复用相同参数的 AI 输入，调色不影响命中，变更模型或解码不串图', async () => {
  const cache = new PhotoSources<typeof a>(400)
  const load = async () => ({ ...a })
  const photo = { ...blank(), develop: { ...developDefaults, neural: 65 } }
  const pass = denoiseKey(photo, true)
  const first = await cache.focus('jpeg', load, () => true)
  const clean = pixels(96)
  cache.rememberNoise('jpeg', first!, pass, clean)
  const second = await cache.focus('raw:2', load, () => true)
  const alternate = pixels(150)
  cache.rememberNoise('raw:2', second!, pass, alternate)
  assert.equal(cache.bytes, 320)
  assert.equal(await cache.focus('jpeg', load, () => true), first)
  const graded = { ...photo, values: { ...photo.values, exposure: 1.11, contrast: 3 } }
  assert.equal(cache.denoised('jpeg', first!, denoiseKey(graded, true)), clean)
  assert.equal(cache.denoised('raw:2', second!, pass), alternate)
  assert.equal(cache.denoised('raw:1', second!, pass), undefined)
  assert.equal(cache.denoised('jpeg', second!, pass), undefined)
  assert.equal(cache.denoised('jpeg', first!, denoiseKey(photo, false)), undefined)
  assert.equal(cache.denoised('jpeg', first!, pass + ':other-adapter'), undefined)
  for (const change of [{ neural: 52 }, { model: 'drunet' as const }]) {
    const next = denoiseKey({ develop: { ...photo.develop, ...change } }, true)
    assert.equal(cache.denoised('jpeg', first!, next), undefined)
    cache.rememberNoise('jpeg', first!, next, pixels(80))
    assert.equal(cache.bytes, 320)
    assert.equal(cache.denoised('jpeg', first!, pass), undefined)
  }
  const redo = denoiseKey({ develop: { ...photo.develop, model: 'drunet' } }, true)
  const prior = cache.denoised('jpeg', first!, redo)
  assert.ok(prior)
  cache.rememberNoise('jpeg', first!, '')
  assert.equal(cache.denoised('jpeg', first!, ''), undefined)
  assert.equal(cache.denoised('jpeg', first!, redo), prior)
  assert.equal(cache.bytes, 320)
})

test('降噪结果按整个缓冲计费，压力先释放结果，过期任务不能回填重载或已离开的工作图', async () => {
  const cache = new PhotoSources<typeof a>(320)
  const load = async () => ({ ...a })
  const select = (key: string) => cache.focus(key, load, () => true)
  const first = (await select('a'))!
  const clean = pixels(1)
  cache.rememberNoise('a', first, 'model', clean)
  const second = (await select('b'))!
  cache.rememberNoise('b', second, 'model', pixels(2))
  cache.rememberNoise('a', first, 'late', pixels(3))
  await cache.preload('unused', 80, () => assert.fail('预取不应挤掉刚看过的降噪结果'))
  assert.equal(cache.denoised('a', first, 'model'), clean)
  cache.resize(160, 4)
  assert.equal(cache.bytes, 160)
  assert.equal(cache.peek('a'), first)
  assert.equal(cache.peek('b'), second)
  assert.equal(cache.denoised('a', first, 'model'), undefined)
  assert.equal(cache.denoised('b', second, 'model'), undefined)
  cache.clear()
  cache.resize(320, 4)
  const replacement = (await select('a'))!
  cache.rememberNoise('a', first, 'model', clean)
  cache.rememberNoise('a', replacement, 'model', { ...clean, width: 3 })
  assert.equal(cache.bytes, 80)
  const padded = { ...clean, data: new Uint8ClampedArray(128).subarray(0, 80) }
  cache.rememberNoise('a', replacement, 'model', padded)
  assert.equal(cache.bytes, 208)
  cache.resize(320, 1)
  assert.equal(cache.bytes, 80)
  assert.equal(cache.denoised('a', replacement, 'model'), undefined)
})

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

test('按像素格式、真实字节和切片所属内存计费，预载与分析不会挤掉当前图', async () => {
  const c = new PhotoSources<typeof a & { pixelFormat?: 'rgba-float16'; data?: Uint16Array }>(240)
  const load = async () => ({ ...a })
  const current = await c.focus('main', load, () => true)
  await c.get('16', async () => ({ ...a, pixelFormat: 'rgba-float16' }))
  assert.equal(c.bytes, 240)
  const view = new Uint16Array(128).subarray(0, 20)
  const large = async () => ({ ...a, data: view })
  assert.notEqual(await c.get('view', large), await c.get('view', large))
  let reads = 0
  await c.preload('large', 161, async () => { reads++; return load() })
  assert.equal(reads, 0)
  await c.preload('small', 80, load)
  assert.equal(c.bytes, 160)
  assert.equal(await c.get('main', load), current)
  c.trim()
  assert.equal(c.bytes, 80)
  c.clear()
  assert.equal(c.bytes, 0)
})

test('可取消的单张邻片预载在选中时转为前台，缓存未命中时再读，失效任务不回填', async () => {
  const c = new PhotoSources<typeof a>(320)
  const gate = Promise.withResolvers<typeof a>()
  let reads = 0
  const load = async () => { reads++; return { ...a } }
  const first = c.preload('next', 80, () => gate.promise)
  await c.preload('other', 80, load)
  const opening = c.focus('next', load, () => true)
  c.cancelPreload()
  gate.resolve(a)
  await first
  assert.equal(await opening, a)
  assert.equal(reads, 0)
  const failed = c.preload('raw', 80, async () => { throw Error('cache miss') })
  await c.focus('raw', load, () => true)
  await failed
  assert.equal(reads, 1)
  const slow = Promise.withResolvers<typeof a>()
  let signal: AbortSignal | undefined
  const ignored = c.preload('stale', 80, async (controller) => {
    signal = controller.signal
    return slow.promise
  })
  await Promise.resolve()
  c.cancelPreload()
  assert.ok(signal?.aborted)
  slow.resolve(a)
  await ignored
  assert.notEqual(await c.get('stale', load), a)
  assert.equal(reads, 2)
})

test('先淘汰未打开的预读，缩小预算时仍可直接回切刚看过的两张', async () => {
  const cache = new PhotoSources<typeof a>(320, 4)
  const load = async () => ({ ...a })
  const focus = (key: string) => cache.focus(key, load, () => true)
  const old = await focus('old')
  const first = await focus('first')
  await cache.preload('unused', 80, load)
  const second = await focus('second')
  await cache.preload('next', 80, load)
  assert.equal(cache.peek('unused'), undefined)
  assert.equal(cache.peek('old'), old)
  assert.ok(cache.peek('next'))
  cache.resize(160, 2)
  assert.equal(cache.bytes, 160)
  assert.equal(cache.peek('first'), first)
  assert.equal(cache.peek('second'), second)
  await cache.preload('next', 80, () => assert.fail('不应为预读挤掉上一张'))
  for (let i = 0; i < 5; i++) {
    assert.equal(await focus('first'), first)
    assert.equal(await focus('second'), second)
  }
  cache.resize(320, 4)
  await cache.preload('next', 80, load)
  assert.ok(cache.peek('next'))
})

test('扩大缓存只保留主动看的照片和当前相邻候选，跳跃浏览不堆积预读副本', async () => {
  const cache = new PhotoSources<typeof a>(1024 ** 3, 64)
  const load = async () => ({ ...a })
  for (let i = 0; i < 10; i++) {
    const current = String(i * 4)
    const neighbors = [String(i * 4 - 1), String(i * 4 + 1)]
    await cache.focus(current, load, () => true)
    cache.retainNeighbors(neighbors)
    for (const id of neighbors) await cache.preload(id, 80, load)
    assert.equal(cache.bytes, (i + 3) * 80)
  }
  const near = cache.peek('37')
  assert.ok(near)
  assert.equal(await cache.focus('37', load, () => true), near)
  cache.retainNeighbors([])
  assert.equal(cache.bytes, 11 * 80)
  assert.equal(cache.peek('37'), near)
  assert.ok(cache.peek('36'))
})

test('内存压力取消进行中的预取，迟到结果和其他变体不覆盖当前图', async () => {
  const cache = new PhotoSources<typeof a>(320)
  const current = await cache.focus('main', async () => a, () => true)
  const gate = Promise.withResolvers<typeof a>()
  const background = cache.preload('other', 80, () => gate.promise)
  await Promise.resolve()
  cache.resize(80, 1)
  gate.resolve({ ...a })
  assert.equal(await background, false)
  await cache.get('variant', async () => ({ ...a }))
  assert.equal(cache.bytes, 80)
  assert.equal(cache.peek('main'), current)
  assert.equal(cache.peek('variant'), undefined)
  cache.select('linear')
  cache.resize(80, 1)
  assert.equal(cache.bytes, 0)
  cache.resize(320, 4)
  await cache.get('linear', async () => a)
  cache.resize(0, 0)
  assert.equal(cache.bytes, 0)
})

test('重读期间旧请求不会清掉同键的新任务，也不会回填上个项目的数据', async () => {
  const c = new PhotoSources<typeof a>(160)
  const old = Promise.withResolvers<typeof a>()
  const active = c.get('a', () => old.promise)
  c.clear()
  const revised = Promise.withResolvers<typeof a>()
  const newer = c.get('a', () => revised.promise)
  old.resolve(a)
  await active
  assert.equal(c.bytes, 0)
  const duplicate = c.get('a', () => assert.fail('重复读取'))
  revised.resolve({ ...a })
  assert.equal(await duplicate, await newer)
  assert.equal(c.bytes, 80)
})

test('500 张模拟 RAW 快切只启动首尾两次，稳定浏览按字节与张数双限回收', async () => {
  for (const [edge, budget, limit] of [[2048, 48, 3], [3072, 112, 4]]) {
    const frame = { width: edge, height: Math.round(edge * 2 / 3) }
    const c = new PhotoSources<typeof frame>(budget * 1024 ** 2, limit)
    const gate = Promise.withResolvers<typeof frame>()
    let reads = 0
    let selected = 0
    const load = async () => { reads++; return { ...frame } }
    const open = (id: number) => c.focus(String(id), load, () => id === selected)
    const first = c.focus('0', () => { reads++; return gate.promise }, () => selected === 0)
    await new Promise((resolve) => setImmediate(resolve))
    const jobs = Array.from({ length: 499 }, (_, i) => open(selected = i + 1))
    gate.resolve(frame)
    await first
    const values = await Promise.all(jobs)
    assert.equal(values.filter(Boolean).length, 1)
    assert.equal(reads, 2)
    assert.equal(await open(499), values.at(-1))
    for (let i = 0; i < 500; i++) await open(selected = i)
    assert.equal(c.bytes, frame.width * frame.height * 4 * limit)
    c.clear()
    assert.equal(c.bytes, 0)
  }
})

test('高精度 RGB 与 RGBA 按通道宽度计，未知格式和异常尺寸不缓存', () => {
  assert.equal(sourceBytes({ ...a, pixelFormat: 'rgb-uint16' }), 120)
  assert.equal(sourceBytes({ ...a, pixelFormat: 'rgb-float16' }), 120)
  assert.equal(sourceBytes({ ...a, pixelFormat: 'rgb-float32' }), 240)
  assert.equal(sourceBytes({ ...a, pixelFormat: 'rgba-float32' }), 320)
  assert.equal(sourceBytes({ ...a, pixelFormat: 'rgba-unorm16', byteLength: 190 }), 190)
  assert.equal(sourceBytes({ ...a, pixelFormat: 'unknown' as never }), Infinity)
  assert.equal(sourceBytes({ ...a, width: 0.5 }), Infinity)
  assert.equal(sourceBytes({ ...a, width: NaN }), Infinity)
})

test('预载转前台又快速切走，原缓存未命中时不补做旧图的全量 RAW 解码', async () => {
  const c = new PhotoSources<typeof a>(320)
  const gate = Promise.withResolvers<typeof a>()
  const first = c.preload('a', 80, async () => gate.promise)
  await Promise.resolve()
  const pending = c.focus('a', () => assert.fail('过时重试'), () => true)
  const latest = c.focus('z', async () => a, () => true)
  gate.resolve(a)
  assert.equal(await first, false)
  assert.equal(await pending, undefined)
  assert.equal(await latest, a)
})

test('RAW 快切中止独占的读取，套用或对比已借用时保持原任务', async () => {
  const cache = new PhotoSources<typeof a>(320)
  const ready = Promise.withResolvers<AbortSignal>()
  const first = cache.focus('first', signal => new Promise((_, reject) => {
    ready.resolve(signal!)
    signal!.addEventListener('abort', () => reject(signal!.reason))
  }), () => true, true)
  const signal = await ready.promise
  const second = cache.focus('second', async () => a, () => true, true)
  assert.ok(signal.aborted)
  assert.equal(await first, undefined)
  assert.equal(await second, a)
  const gate = Promise.withResolvers<typeof a>()
  const shared = Promise.withResolvers<AbortSignal>()
  const third = cache.focus('third', signal => {
    shared.resolve(signal!)
    return gate.promise
  }, () => true, true)
  const protectedSignal = await shared.promise
  const explicit = cache.get('third', async () => assert.fail('should share'))
  cache.select('fourth')
  assert.ok(!protectedSignal.aborted)
  gate.resolve(a)
  assert.equal(await third, await explicit)
})
