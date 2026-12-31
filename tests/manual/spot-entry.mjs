// npm run build && node tests/manual/spot-entry.mjs dist/index.html /tmp/spot
// Use the same Chromium, host, and viewport for both builds. Each case has a fresh profile.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { createServer } from 'node:http'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync, crc32 } from 'node:zlib'
import { createHash } from 'node:crypto'

const [, , html = 'dist/index.html', out = join(tmpdir(), 'ImageStride-spots')] = process.argv
const build = readFileSync(html)
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const points = Array.from({ length: 21 }, (_, i) => [(i % 7 - 3) * 110, (Math.floor(i / 7) - 1) * 110])
const summary = values => {
  const sorted = [...values].sort((x, y) => x - y)
  const q = p => +sorted[Math.ceil(sorted.length * p) - 1].toFixed(2)
  return { n: sorted.length, p50: q(0.5), p95: q(0.95), max: q(1) }
}

// Make an RGB PNG without a second full-frame copy of RGBA pixels. Repeated texture,
// known dark centres, and a quiet background keep all four workloads comparable.
function fixture(w, h) {
  function chunk(id, data) {
    const bytes = Buffer.alloc(data.length + 12)
    bytes.writeUInt32BE(data.length)
    bytes.write(id, 4)
    data.copy(bytes, 8)
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4)
    return bytes
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(w)
  header.writeUInt32BE(h, 4)
  header.set([8, 2], 8)
  const stride = w * 3 + 1
  const bytes = Buffer.alloc(stride * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = ((((x % 64) * 37 ^ (y % 64) * 83) * 71) % 39) - 19
      const i = stride * y + 1 + 3 * x
      bytes[i] = 191 + v
      bytes[i + 1] = 144 + v
      bytes[i + 2] = 126 + v
    }
  }
  for (const [dx, dy] of points)
    for (let y = -6; y <= 6; y++)
      for (let x = -6; x <= 6; x++) {
        if (x * x + y * y > 36) continue
        const offset = stride * (y + h / 2 + dy) + 1 + 3 * (x + w / 2 + dx)
        bytes.fill(38, offset, offset + 3)
      }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(bytes, { level: 1 })), chunk('IEND', Buffer.alloc(0)),
  ])
}

// Sum RSS for the browser's own Chromium processes. Shared pages may count twice.
// On non-Linux hosts only the JS heap sample is reported.
async function memory(session, page) {
  const { processInfo } = await session.send('SystemInfo.getProcessInfo')
  let rss = 0
  for (const { id } of processInfo) {
    try { rss += +readFileSync('/proc/' + id + '/status', 'utf8').match(/VmRSS:\s+(\d+)/)[1] }
    catch { /* Short-lived utility process or no procfs. */ }
  }
  const heap = await page.evaluate(() => performance.memory?.usedJSHeapSize)
  return { rssMiB: rss ? Math.round(rss / 1024) : null, heapMiB: heap ? Math.round(heap / 1048576) : null }
}

async function run(browser, source, w, h, width) {
  const page = await browser.newPage({ viewport: { width, height: width * 9 / 16 }, locale: 'zh-CN' })
  const session = await browser.newBrowserCDPSession()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.goto('http://127.0.0.1:' + server.address().port)
  const canvas = page.locator('.isv-photo canvas').first()
  await canvas.waitFor()
  const name = 'texture-' + w + '.png'
  await page.locator('input[type=file][accept*="image/avif"]').first().setInputFiles(source)
  const ready = async () => {
    await page.locator('.fs-item[data-current=true] .fs-photo[aria-label="' + name + '"]').waitFor()
    await page.keyboard.press('j')
    await page.getByText('100%', { exact: true }).first().click()
    await page.waitForFunction(w => document.querySelector('.isv-photo canvas')?.getBoundingClientRect().width === w, w)
    await page.waitForTimeout(600)
  }
  await ready()
  const box = await canvas.boundingBox()
  const size = await canvas.evaluate(c => [c.width, c.height])
  const at = ([dx, dy]) => [box.x + w / 2 + dx, box.y + h / 2 + dy]
  // Read only the spot being tested and detect an actual dark → light change.
  // rAF sees the updated backing store, not the physical display's scan-out.
  const result = { chromium: browser.version(), build: digest(build), input: [w, h], viewport: page.viewportSize(), size }
  const samples = [await memory(session, page)]
  const timings = [], handlers = []
  for (const delta of points) {
    await canvas.evaluate((c, [dx, dy]) => {
      const x = Math.floor(c.width * (0.5 + dx / c.getBoundingClientRect().width))
      const y = Math.floor(c.height * (0.5 + dy / c.getBoundingClientRect().height))
      const ctx = c.getContext('2d')
      const sample = () => ctx.getImageData(x, y, 1, 1).data[0]
      if (sample() > 104) throw Error('Spot absent before click at ' + [x, y, sample()])
      window.handlerMs = window.spotMs = undefined
      document.addEventListener('pointerdown', () => {
        const start = performance.now()
        // Event dispatch through React, including any synchronous work before bubbling.
        document.addEventListener('pointerdown', () => {
          window.handlerMs = performance.now() - start
        }, { once: true })
        const tick = () => {
          if (sample() > 142) window.spotMs = performance.now() - start
          else requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      }, { once: true, capture: true })
    }, delta)
    await page.mouse.click(...at(delta))
    await page.waitForFunction(() => window.spotMs !== undefined, null, { timeout: 8000 })
    const [elapsed, handler] = await page.evaluate(() => [window.spotMs, window.handlerMs])
    assert.ok(Number.isFinite(handler))
    timings.push(elapsed)
    handlers.push(handler)
    samples.push(await memory(session, page))
  }
  result.click = { firstMs: timings[0], warmMs: summary(timings.slice(1)), timings }
  result.dispatch = { firstMs: handlers[0], warmMs: summary(handlers.slice(1)), handlers }
  console.log('click', w, width, result.click, 'dispatch', result.dispatch.warmMs)
  const hash = () => canvas.evaluate(c => {
    const data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
    // Compare a hash of the complete preview, not just the centres of the repaired areas.
    let h = 0
    for (const v of data) h = Math.imul(31, h) + v | 0
    return h
  })
  const check = await hash()
  for (const [key, light] of [['Control+z', false], ['Control+y', true]]) {
    for (let i = 0; i < 3; i++) await page.keyboard.press(key)
    await page.waitForFunction(({ last, light }) => {
      const c = document.querySelector('.isv-photo canvas')
      const { width, height } = c.getBoundingClientRect()
      return last.every(([dx, dy]) => {
        const v = c.getContext('2d').getImageData(c.width * (0.5 + dx / width), c.height * (0.5 + dy / height), 1, 1).data[0]
        return light ? v > 142 : v < 104
      })
    }, { last: points.slice(-3), light })
  }
  assert.equal(await hash(), check)
  result.redo = true
  await page.getByText('已保存到本机', { exact: true }).first().waitFor()
  const stored = () => page.evaluate(async name => {
    const get = req => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error) })
    const db = await get(indexedDB.open('ImageStride-local'))
    const lib = await get(db.transaction('assets').objectStore('assets').get('library-v1'))
    db.close()
    return lib.projects.find(p => p.id === lib.active).photos.find(p => p.name === name).edit.spots
  }, name)
  result.spots = await stored()
  assert.equal(result.spots.length, points.length)
  // Older builds have no source field. Here all isolated test spots have viable donors.
  if (result.spots.some(s => 'source' in s)) {
    for (const { x, y, r, source } of result.spots) {
      assert.ok(source && source.x >= 0 && source.x <= 1 && source.y >= 0 && source.y <= 1)
      assert.ok(Math.hypot((x - source.x) * w, (y - source.y) * h) >= 2 * r * w)
    }
  }
  await page.reload()
  await ready()
  assert.deepEqual(await stored(), result.spots)
  assert.equal(await hash(), check)
  result.reopen = true
  // Drag the actual temperature slider after loading the repaired photo.
  const balance = page.getByRole('button', { name: '白平衡', exact: true })
  if (await balance.getAttribute('aria-expanded') === 'false') await balance.click()
  const slider = page.getByRole('slider', { name: '色温', exact: true })
  const rect = await slider.boundingBox()
  const move = x => page.mouse.move(rect.x + x * rect.width, rect.y + rect.height / 2)
  await move(0.5)
  await page.mouse.down()
  await page.evaluate(() => {
    window.intervals = []
    window.updates = []
    const sample = () => {
      const c = document.querySelector('.isv-photo canvas')
      return c.getContext('2d').getImageData(c.width >> 1, c.height >> 1, 1, 1).data[0]
    }
    let red = sample()
    let start
    document.addEventListener('pointermove', () => { start = performance.now() }, { once: true, capture: true })
    let prev = performance.now()
    const loop = () => {
      const now = performance.now()
      const next = sample()
      if (start && Math.abs(next - red) > 1) {
        red = next
        window.updates.push(now - start)
      }
      window.intervals.push(now - prev)
      prev = now
      window.raf = requestAnimationFrame(loop)
    }
    window.raf = requestAnimationFrame(loop)
  })
  for (let i = 1; i <= 40; i++) await move(0.5 + i / 110)
  await page.mouse.up()
  result.dragFrameMs = summary(await page.evaluate(() => { cancelAnimationFrame(window.raf); return window.intervals }))
  result.dragUpdatesMs = await page.evaluate(() => window.updates)
  assert.ok(result.dragUpdatesMs.length > 0, 'no visible temperature changes during drag')
  assert.ok(Number(await slider.inputValue()) > 20)
  await page.waitForTimeout(1000)
  assert.notEqual(await hash(), check)
  samples.push(await memory(session, page))
  result.memory = samples
  assert.deepEqual(errors, [])
  return result
}

mkdirSync(out, { recursive: true })
const server = createServer((req, res) => {
  if (req.url !== '/') return res.writeHead(404).end()
  res.setHeader('Content-Type', 'text/html')
  res.end(build)
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
try {
  for (const [w, h] of [[6000, 4000], [8192, 5504]]) {
    const source = join(out, 'texture-' + w + '.png')
    writeFileSync(source, fixture(w, h))
    for (const width of [1920, 3840]) {
      const key = w + '-' + width
      if (process.env.CASE && ![key, String(width)].includes(process.env.CASE)) continue
      const browser = await chromium.launch({ executablePath: process.env.IMAGESTRIDE_TEST_CHROMIUM })
      try {
        const result = await run(browser, source, w, h, width)
        writeFileSync(join(out, key + '.json'), JSON.stringify(result, null, 2))
        console.log(key, 'OK', result.dragFrameMs, result.memory.at(-1))
      } finally { await browser.close() }
    }
  }
} finally { server.close() }
