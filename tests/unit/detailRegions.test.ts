import assert from 'node:assert/strict'
import test from 'node:test'
import { detailStrength } from '../../src/engine/masks/detail.ts'
import { pack } from '../../src/engine/masks/raster.ts'
import { upscale } from '../../desktop/ai/detail/index.cjs'
import { validRequest } from '../../desktop/ai/client.cjs'

const map = pack(6, 1, 2, Uint8Array.of(1, 6, 12, 18, 24, 30, 255, 255, 255, 128, 255, 255))
const regions = { face: 40, body: 70, background: 0 }
test('分区超清混合两种最高置信度，头发、身体、衣物、配饰共用强度', () => {
  const result = detailStrength(map, regions)
  assert.deepEqual([...result.data], [0, 70, 70, 20, 70, 70])
  const request = {
    width: 1,
    height: 1,
    task: 'detail',
    gpu: true,
    strength: 65,
    strengthMap: result,
    rgba: new Uint8Array(4),
  }
  assert.ok(validRequest(request))
  assert.ok(!validRequest({ ...request, task: 'faces' }))
  for (const strengthMap of [
    null,
    {},
    { ...result, width: 0 },
    { ...result, data: Uint8Array.of(0, 101, 0, 0, 0, 0) },
    { ...result, area: { x: 0.7, y: 0, w: 0.4, h: 1 } },
    { ...result, area: { x: NaN, y: 0, w: 1, h: 1 } },
  ])
    assert.ok(!validRequest({ ...request, strengthMap }))
})

test('预览强度按整张图的坐标采样，跨分块与整图导出一致', async () => {
  const run = async () => new Float32Array(512 * 512 * 3).fill(0.6)
  const picture = (w: number) => ({ width: w, height: 1, rgba: new Uint8ClampedArray(w * 4).fill(255), run })
  const full = await upscale({ ...picture(128), strengthMap: detailStrength(map, regions) })
  const piece = await upscale({
    ...picture(64),
    strengthMap: detailStrength(map, regions, { x: 0.25, y: 0, w: 0.5, h: 1 }),
  })
  for (let y = 0; y < 2; y++)
    assert.deepEqual(
      piece.rgba.slice(y * 128 * 4, (y + 1) * 128 * 4),
      full.rgba.slice((256 * y + 64) * 4, (256 * y + 192) * 4),
    )
})
