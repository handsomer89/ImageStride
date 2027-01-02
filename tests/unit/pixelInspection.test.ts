import assert from 'node:assert/strict'
import test from 'node:test'
import { clearFrame, InspectionQueue } from '../../src/features/editor/inspectionQueue.ts'
import { covers, coversRegion, detailPlacement, originalWindow, patchFor, visiblePixels } from '../../src/features/editor/pixelWindow.ts'
import { detailRegion } from '../../src/features/editor/previewQuality.ts'

const full = { x: 0, y: 0, w: 1, h: 1 }
const closeTo = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-7, a + ' != ' + b)

test('100% maps one physical monitor pixel to one cropped image pixel even with fractional Windows scaling', () => {
  for (const [width, height] of [
    [6040, 4032],
    [8256, 5504],
    [201, 131],
  ]) {
    for (const dpr of [1, 1.25, 1.5, 1.75, 2, 2.25]) {
      const pane = { w: 997, h: 623 }
      const frame = {
        x: (pane.w - width / dpr) / 2,
        y: (pane.h - height / dpr) / 2,
        w: width / dpr,
        h: height / dpr,
      }
      const r = visiblePixels(frame, pane, dpr)
      assert.equal(r.imageWidth, width)
      assert.equal(r.imageHeight, height)
      assert.equal(r.w, Math.min(width, Math.round(pane.w * dpr)))
      assert.equal(r.h, Math.min(height, Math.round(pane.h * dpr)))
      assert.ok(Math.abs(r.x + r.w / 2 - width / 2) <= 1)
      assert.ok(Math.abs(r.y + r.h / 2 - height / 2) <= 1)
      const native = originalWindow(r, full, width, height, 0, false)
      assert.equal(native.sample, 1)
      closeTo(native.transform[4], -r.x)
      closeTo(native.transform[5], -r.y)
    }
  }
})

test('native original patches follow all 8 rotations and mirror combinations through off-centre crops', () => {
  const width = 8256,
    height = 5504
  const crop = { x: 0.0951, y: 0.10172, w: 0.72422, h: 0.69114 }
  for (const rotation of [0, 1, 2, 3])
    for (const mirror of [false, true]) {
      const imageWidth = Math.round((rotation % 2 ? height : width) * crop.w)
      const imageHeight = Math.round((rotation % 2 ? width : height) * crop.h)
      const view = { x: 128, y: 556, w: 1322, h: 872, imageWidth, imageHeight }
      const target = originalWindow(view, crop, width, height, rotation, mirror)
      const [a, b, c, d, e, f] = target.transform
      const { region } = target
      for (const px of [0.5, 80.5, 1222.5, view.w - 0.5]) {
        for (const py of [0.5, 117.5, 730.5, view.h - 0.5]) {
          // Independent inverse of image-space mirror then quarter turn.
          const u = crop.x + ((view.x + px) / imageWidth) * crop.w
          const v = crop.y + ((view.y + py) / imageHeight) * crop.h
          const mx = mirror ? 1 - u : u
          const [nx, ny] = [
            [mx, v],
            [v, 1 - mx],
            [1 - mx, 1 - v],
            [1 - v, mx],
          ][rotation]
          const x = nx * width,
            y = ny * height
          assert.ok(x >= region.x && x < region.x + region.w && y >= region.y && y < region.y + region.h)
          closeTo(a * x + c * y + e, px)
          closeTo(b * x + d * y + f, py)
        }
      }
      const patch = patchFor(target, width, height)
      assert.ok(covers(patch, target))
      assert.ok(
        covers(patch, originalWindow({ ...view, x: view.x + 45 }, crop, width, height, rotation, mirror)),
      )
      assert.ok(
        !covers(patch, originalWindow({ ...view, x: view.x + 450 }, crop, width, height, rotation, mirror)),
      )
      assert.equal(patch.sample, 1)
      assert.ok(patch.resizeWidth * patch.resizeHeight < 2_000_000)
    }
})

test('downscaled original does not retain a 45MP comparison buffer or serve it as the native view', () => {
  const w = 8256,
    h = 5504
  const view = { x: 0, y: 0, w: 1320, h: 880, imageWidth: 1320, imageHeight: 880 }
  const small = patchFor(originalWindow(view, full, w, h, 0, false), w, h)
  assert.ok(small.resizeWidth * small.resizeHeight < 1_500_000)
  const native = originalWindow({ ...view, imageWidth: w, imageHeight: h }, full, w, h, 0, false)
  assert.equal(covers(small, native), false)
  const zoomed = visiblePixels({ x: -65000, y: -43300, w: w * 8, h: h * 8 }, { w: 1300, h: 900 }, 1)
  assert.equal(zoomed.x + zoomed.w, zoomed.imageWidth)
  assert.equal(zoomed.y + zoomed.h, zoomed.imageHeight)
  const patch = patchFor(originalWindow(zoomed, full, w, h, 0, false), w, h)
  assert.equal(patch.region.x + patch.region.w, w)
  assert.equal(patch.region.y + patch.region.h, h)
})

test('88% ↔ 131% keeps the same source coordinates without promoting a different grid to ready', () => {
  const size = { width: 3201, height: 2201 }
  const pane = { w: 720, h: 431 }
  const at = (zoom: number, pan = 0) => {
    const w = size.width * zoom, h = size.height * zoom
    return visiblePixels({ x: (pane.w - w) / 2 - pan, y: (pane.h - h) / 2, w, h }, pane, 1)
  }
  const native = detailRegion(at(1), size, 128, true)
  const small = detailRegion(at(.88), size, 128, true)
  assert.ok(coversRegion(native, detailRegion(at(1.31), size, 2, true)))
  assert.ok(coversRegion(small, detailRegion(at(.88, 95), size, 2, true)))
  assert.ok(!coversRegion(small, detailRegion(at(.87), size, 2, true)))
  assert.ok(!coversRegion(native, detailRegion(at(.88), size, 2, true)))
  assert.ok(!coversRegion(small, detailRegion(at(1), size, 2, true)))

  for (const source of [native, small]) {
    const { width, height } = source.grid ?? size
    for (const zoom of [.88, 1.31, .88, 1.31, 1]) {
      const view = at(zoom)
      const { sx, sy, covered } = detailPlacement(view, source, width, height)
      assert.ok(covered)
      // A fixed photograph point lands on the same screen pixel when the
      // window is reused, regardless of any intermediate scale or pan.
      const u = .473, v = .512
      const localX = u * width - source.x, localY = v * height - source.y
      closeTo((source.x + localX) * sx - view.x, u * view.imageWidth - view.x)
      closeTo((source.y + localY) * sy - view.y, v * view.imageHeight - view.y)
    }
    assert.equal(detailPlacement(at(1, 510), source, width, height).covered, false)
  }
})

test('close and switch discard late frames and skip obsolete jobs without concurrent full images', async () => {
  const queue = new InspectionQueue()
  const old = new AbortController(),
    skipped = new AbortController(),
    next = new AbortController()
  const events: string[] = []
  const image = { width: 8256, height: 5504 }
  const started = Promise.withResolvers<void>(),
    ready = Promise.withResolvers<void>()
  const first = queue.run(
    old.signal,
    async () => {
      events.push('read')
      started.resolve()
      await ready.promise
      return image
    },
    (frame) => {
      events.push('release')
      clearFrame(frame)
    },
  )
  await started.promise
  const middle = queue.run(
    skipped.signal,
    async () => {
      events.push('obsolete')
      return image
    },
    clearFrame,
  )
  const last = queue.run(
    next.signal,
    async () => {
      assert.deepEqual(image, { width: 0, height: 0 })
      events.push('next')
      return { width: 6040, height: 4032 }
    },
    clearFrame,
  )
  old.abort()
  skipped.abort()
  ready.resolve()
  await Promise.all([
    assert.rejects(first, { name: 'AbortError' }),
    assert.rejects(middle, { name: 'AbortError' }),
  ])
  assert.deepEqual(await last, { width: 6040, height: 4032 })
  assert.deepEqual(events, ['read', 'release', 'next'])
})

test('a failed decode does not poison the next inspection', async () => {
  const queue = new InspectionQueue()
  const { signal } = new AbortController()
  await assert.rejects(
    queue.run(
      signal,
      async () => {
        throw Error('offline')
      },
      clearFrame,
    ),
    /offline/,
  )
  const frame = { width: 640, height: 480 }
  assert.equal(await queue.run(signal, async () => frame, clearFrame), frame)
  assert.equal(frame.width, 640)
})
