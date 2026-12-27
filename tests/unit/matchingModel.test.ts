import test from 'node:test'
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { PNG } from 'pngjs'
import { identify } from '../../desktop/ai/matching/index.cjs'
import { alignFive, alignedPixels } from '../../src/engine/matching/alignment.ts'
import { compareFace, descriptor } from '../../src/engine/matching/descriptor.ts'
import { assess } from '../../src/engine/matching/rank.ts'

// Fixed five-point positions from YuNet on bundled AI-generated images.
// Keep the model check independent of a face detector, WebGL, and the network.
const path = process.env.IMAGESTRIDE_SFACE_TEST_MODEL
if (path)
  test('真实 SFace 双向对齐校验 · 明暗、相近构图与不确定候选', async () => {
    const bytes = readFileSync(path)
    assert.equal(
      createHash('sha256').update(bytes).digest('hex'),
      '0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79',
    )
    process.env.ORT_DISABLE_TELEMETRY = '1'
    const ort = await import('onnxruntime-node')
    const session = await ort.InferenceSession.create(bytes, {
      executionProviders: [process.env.IMAGESTRIDE_SFACE_TEST_DML === '1' ? 'dml' : 'cpu'],
      executionMode: 'sequential',
      enableMemPattern: false,
      intraOpNumThreads: 4,
      logSeverityLevel: 3,
    })
    const extract = async (rgba: Uint8ClampedArray) =>
      (
        await identify({
          session,
          rgba,
          width: 112,
          height: 112,
          tensor: (buf: Float32Array, w: number, h: number) => new ort.Tensor('float32', buf, [1, 3, h, w]),
        })
      ).embedding
    const load = (file: string) => {
      const { data, width, height } = PNG.sync.read(
        readFileSync(new URL('../../src/assets/' + file + '.png', import.meta.url)),
      )
      return { width, height, data: new Uint8ClampedArray(data) }
    }
    const fit = (xy: number[][]) => alignFive(xy.map(([x, y]) => ({ x, y })))!
    const source = load('summer'),
      series = load('series')
    const s = fit([
      [839.747, 359.585],
      [992.144, 331.259],
      [954.01, 437.104],
      [877.343, 511.375],
      [1008.761, 488.443],
    ])
    const side = fit([
      [209.244, 430.344],
      [268.057, 417.974],
      [255.618, 456.952],
      [229.584, 486.616],
      [275.39, 476.805],
    ])
    const bright = fit([
      [1575.344, 402.627],
      [1674.055, 385.944],
      [1647.466, 449.121],
      [1599.32, 499.674],
      [1685.845, 484.262],
    ])
    const portrait = fit([
      [1124.752, 703.093],
      [1183.409, 692.852],
      [1171.766, 740.197],
      [1137.558, 763.739],
      [1187.372, 755.415],
    ])
    const signal = new AbortController().signal
    const ref = await descriptor(source, s, extract, signal)
    try {
      const shade = source.data.map((v, i) => (i % 4 === 3 ? v : v * 0.48))
      assert.ok((await compareFace(ref, { ...source, data: shade }, s, extract, signal)) > 0.92)
      const candidates = []
      for (const [index, geometry] of [side, bright, portrait].entries()) {
        const score = await compareFace(ref, series, geometry, extract, signal)
        assert.ok(Math.abs(score - [0.494, 0.834, 0.809][index]) < 0.015)
        candidates.push({ score, area: { x: 0.5, y: 0.5, size: 0.3 }, index, avatar: '' })
      }
      assert.equal(assess([candidates[0]]).verdict, 'review')
      assert.equal(assess([candidates[1]]).verdict, 'likely')
      assert.equal(assess(candidates).verdict, 'review')
      const dark = alignedPixels({ ...source, data: shade }, s)
      assert.equal(dark.length, 4 * 112 * 112)
    } finally {
      ref.fill(0)
      await session.release()
    }
  })
