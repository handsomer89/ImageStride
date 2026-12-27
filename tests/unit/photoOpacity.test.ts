import assert from 'node:assert/strict'
import test from 'node:test'
import { sealPhoto } from '../../src/engine/generation/alpha.ts'
import { templateFor } from '../../src/engine/generation/workflow.ts'

test('只校正实色画面中的近不透明噪声，保留颜色、真实透明度及透明素材', () => {
  const photo = Uint8ClampedArray.of(10, 120, 48, 255, 31, 71, 52, 245, 1, 4, 7, 255)
  const original = Uint8Array.from(photo, (v, i) => (i % 4 === 3 ? 255 : v))
  for (const mode of ['extend', 'edit', 'fill', 'draw'] as const) {
    const data = photo.slice()
    sealPhoto(data, templateFor(mode), mode === 'draw' ? undefined : original)
    assert.deepEqual([...data], [...original])
  }
  for (const row of [
    templateFor('insert'),
    { ...templateFor('edit'), region: 'sky' as const },
    { ...templateFor('draw'), prompt: '水彩，透明背景' },
    { ...templateFor('draw'), prompt: 'Transparent layer' },
  ]) {
    const data = photo.slice()
    sealPhoto(data, row)
    assert.deepEqual(data, photo)
  }
  const translucent = photo.slice()
  translucent[3] = 90
  const copy = translucent.slice()
  sealPhoto(copy, templateFor('draw'))
  assert.deepEqual(copy, translucent)
  const edit = photo.slice()
  sealPhoto(edit, templateFor('edit'), new Uint8Array(translucent))
  assert.deepEqual(edit, photo)
})
