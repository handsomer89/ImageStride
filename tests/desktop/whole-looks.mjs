// node tests/desktop/whole-looks.mjs [path/to/ImageStride.exe]
// Only the bundled practice portrait in a fresh offline catalog is eligible.
import assert from 'node:assert/strict'
import { expect, offlineHub, session, workspace } from './session.mjs'
import { differences, report } from './effect-report.mjs'
import { importLooks, noiseLook, skinLook } from '../fixtures/portrait-look.mjs'

// These filenames are the shared report's three image slots, not algorithm names.
const styles = [
  { name: '合照自然精修', slot: 'classic', light: 'fill' },
  { name: noiseLook.name, fixture: noiseLook, slot: 'neural', light: 'soften', drunet: true },
  { name: skinLook.name, fixture: skinLook, slot: 'hybrid', light: 'soften', smooth: true },
]
const ctx = await workspace('whole-looks', ['face', 'pose-heavy', 'segment', 'abpn', 'smooth', 'drunet'])
const digestPng = (png) => png.data.reduce((s, v) => (Math.imul(31, s) + v) | 0, 3)

// Read through the same persisted catalog API as a fresh launch. Keep image
// payloads and points out of diagnostics and the portable report.
function savedState(page) {
  return page.evaluate(async () => {
    const library = await window.imageStride.load()
    const project = library?.projects.find((p) => p.id === library.active)
    const photo = project?.photos.find((p) => p.id === project.current)
    if (project?.id !== 'demo' || photo?.sample !== -1 || photo.name !== 'IMG_3023.JPG' || photo.raw)
      throw Error('整套预设报告仅允许使用内置练习片 IMG_3023.JPG')
    const { values, develop, portrait, repair, complexion, semantic, garment, guard, lighting } = photo.edit
    const assets = new Map(library.editAssetsV1)
    // Starter previews also occupy the asset table before any photo is edited.
    const thumbnails = new Set(library.presets.flatMap((p) => p.preview ? [p.preview.before, p.preview.after] : []))
    const saved = (map) => !!(map?.w && map?.h && assets.get(map.payload)?.length)
    return {
      exposure: values.exposure,
      noise: develop,
      faces: portrait?.landmarks.faces.length ?? 0,
      poses: portrait?.landmarks.bodies.length ?? 0,
      portrait: portrait?.values,
      repair: repair?.mode,
      repaired: repair?.patches.filter((patch) => saved(patch.map)).length ?? 0,
      smooth: !!(complexion?.strength && complexion.patches.some((patch) => saved(patch.map))),
      hair: !!semantic?.layers.some((l) => l.enabled && l.bits === 2 && l.hairTexture && l.hairGloss),
      bodySkin: !!semantic?.layers.some((l) => l.enabled && l.bits === 4 && l.bodySmooth && l.bodyEven),
      wrinkles: garment?.wrinkles,
      texture: garment?.texture,
      sharedMap: saved(garment?.map) && garment.map.payload === semantic?.map.payload,
      protected: !!(guard?.enabled && guard.strength && saved(guard.matte)),
      light: lighting?.enabled && lighting.strength ? lighting.lights[0]?.kind : undefined,
      assets: [...assets.keys()].filter((id) => !thumbnails.has(id)).length,
    }
  })
}

function checkLook(state, style) {
  const { name, drunet, smooth, light } = style
  assert.ok(state.exposure > 0 && state.noise?.luminance > 0 && state.noise.colorNoise > 0, name)
  // The two RAW recipes must also work on a JPEG without requesting a RAW decode.
  assert.equal(state.noise.recover, undefined)
  assert.equal(state.noise.profile, undefined)
  assert.equal(state.noise.fbdd, 0)
  assert.equal(state.noise.neural > 0, !!drunet, name)
  if (drunet) assert.equal(state.noise.model, 'drunet')
  assert.equal(state.faces, 1, name + ' 应定位到练习片的人脸')
  assert.ok(state.portrait.skinBalance > 0 && state.portrait.acne > 0 && state.portrait.frequency > 0, name)
  assert.equal(state.smooth, !!smooth, name + ' 的 AI 匀肤结果与预设不符')
  assert.ok(state.wrinkles > 0 && state.texture > 0 && state.sharedMap, name + ' 未保存衣物与智能选区')
  assert.ok(state.hair, name + ' 未保存发丝调整')
  assert.equal(state.light, light, name)
  if (!style.fixture) {
    assert.equal(state.exposure, 0.18)
    assert.equal(state.repaired, 0)
    assert.equal(state.repair ?? 'classic', 'classic')
    assert.ok(!state.portrait.slimFace && !state.portrait.shoulderLift && !state.protected, name)
  } else {
    assert.ok(state.poses > 0 && state.portrait.shoulderLift > 0, name + ' 未应用肩部调整')
    assert.ok(state.portrait.slimFace > 0 && state.portrait.eyeSize > 0, name + ' 未应用脸型和五官')
    assert.equal(state.repair, 'hybrid', name)
    assert.equal(state.repaired, 1, name + ' 未保存 AI 修补数据')
    assert.ok(state.protected, name + ' 未保存液化保护')
    assert.ok(state.noise.blotches > 0 && state.bodySkin, name + ' 未保存减少彩斑或身体柔肤')
    assert.ok(
      state.noise.brightDetail > 0 && state.portrait.doubleChin > 0,
      name + ' 未保存亮部细节或颌下调整',
    )
    assert.ok(
      state.portrait.flashReflection > 0 && state.portrait.browEyeDetail > 0,
      name + ' 未保存眼部调整',
    )
  }
}

let last
await session(ctx, async ({ app, page, panel, btn, digest, work, savePng }) => {
  await offlineHub(app)
  const saved = page.getByText('已保存到本机', { exact: true })
  await expect(saved).toBeVisible()
  const initial = await savedState(page)
  assert.equal(initial.assets, 0)
  const source = await savePng(work, 'original')
  assert.deepEqual([source.width, source.height], [1536, 1024])
  const before = digestPng(source)
  await expect.poll(digest).toBe(before)
  const variants = []

  for (const style of styles) {
    await panel('预设')
    const book = page.locator('.lb-book')
    if (style.fixture) await importLooks(book, style.fixture)
    const tile = btn(style.name, book)
    await tile.click()
    await expect(tile).toHaveAttribute('aria-pressed', 'true', { timeout: 120000 })
    await expect(book.locator('.lb-dependency')).toHaveCount(0)
    // Leave the panel and inspect the committed values in the saved project.
    await btn('关闭预设', book).click()
    await expect(book).toHaveCount(0)
    await expect.poll(async () => (await savedState(page)).exposure).toBeGreaterThan(0)
    await expect(saved).toBeVisible()
    const state = await savedState(page)
    checkLook(state, style)
    await expect.poll(digest).not.toBe(before)

    const image = await savePng(work, style.slot)
    await expect.poll(digest, { message: style.name + ' 的画布和原尺寸 PNG 应一致' }).toBe(digestPng(image))
    for (const other of [source, ...variants]) {
      const { changedPixels, absoluteRGB } = differences(other, image)
      const area = source.width * source.height
      assert.ok(changedPixels > area * 0.1 && absoluteRGB > area, style.name + ' 未产生独立的像素变化')
    }
    variants.push(image)
    last = { state, pixels: digestPng(image) }
    await page.keyboard.press('Control+z')
    await expect.poll(digest, { message: style.name + ' 应可整套撤销' }).toBe(before)
    await expect.poll(() => savedState(page)).toEqual(initial)
  }

  // Restore one complete edit, including assets reclaimed by the undo above.
  await page.keyboard.press('Control+y')
  await expect.poll(() => savedState(page)).toEqual(last.state)
  await expect.poll(digest).toBe(last.pixels)
  await expect(saved).toBeVisible()
  await report(
    work,
    source,
    variants,
    styles.map((s) => s.name),
    '在内置 JPEG 上分别应用合照自然精修、DRUNet 降噪测试配方和 AI 匀肤测试配方，强度均为 100%。放大看眼周、发丝、肩线和白衣。',
    { x: 0.59, y: 0.4 },
  )
})

await session(ctx, async ({ page, digest }) => {
  await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
  assert.deepEqual(await savedState(page), last.state)
  await expect.poll(digest).toBe(last.pixels)
  console.log('三套人像预设单击、独立导出、撤销、重做与重开核对通过')
})
