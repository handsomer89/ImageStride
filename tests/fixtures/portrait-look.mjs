// Exercise optional processing paths without depending on online presets.
// Pass the recipes through the same ISLOOK codec and file input as the user.
import { serializePreset } from '../../src/core/presetFiles.ts'
import { detail, light } from '../../src/core/presets/lookRecipe.ts'
import { defaultRegion } from '../../src/engine/masks/semantic.ts'

export const rawLook = {
  name: '测试高光保护',
  values: { exposure: 0.45 },
  develop: detail({ recover: true }),
}

const portrait = {
  softExposure: true,
  portrait: {
    slimFace: 10,
    slimBody: 9,
    shoulderLift: 12,
    eyeSize: 8,
    doubleChin: 10,
    skinBalance: 20,
    acne: 34,
    frequency: 16,
    flashReflection: 15,
    browEyeDetail: 12,
  },
  repair: { mode: 'hybrid', protect: true },
  guard: { enabled: true, manual: false, quality: 'semantic', strength: 85 },
  garment: { wrinkles: 28, texture: 14 },
  semantic: [
    { ...defaultRegion, bits: 2, hairTexture: 27, hairGloss: 22 },
    { ...defaultRegion, bits: 4, bodySmooth: 18, bodyEven: 24 },
  ],
  lighting: light('soften', 23),
}
const noise = { recover: true, fbdd: 1, luminance: 17, colorNoise: 24, blotches: 17, brightDetail: 25 }
export const skinLook = {
  ...portrait,
  name: '测试匀肤',
  values: { exposure: 0.26, temp: 10, shadows: 19 },
  develop: detail(noise),
  complexion: { strength: 38, texture: 62 },
}
export const noiseLook = {
  ...portrait,
  name: '测试降噪',
  values: { exposure: 0.4, temp: -18, highlights: -23 },
  develop: detail({ ...noise, neural: 46, model: 'drunet' }),
}

export async function openImport(book) {
  await book.getByRole('button', { name: '导入', exact: true }).click()
  return book.page().getByRole('dialog', { name: '导入预设', exact: true })
}

export async function importFiles(book, files) {
  const dialog = await openImport(book)
  await dialog.getByLabel('选择 XMP 或 ISLOOK 预设').setInputFiles(files)
  await dialog.waitFor({ state: 'detached' })
}

export function importLooks(book, ...presets) {
  return importFiles(
    book,
    presets.map((preset) => ({
      name: preset.name + '.islook',
      mimeType: 'application/json',
      buffer: Buffer.from(serializePreset(preset)),
    })),
  )
}

export async function saveCurrentPreset(book) {
  await book.getByRole('button', { name: '导出', exact: true }).click()
  await book.getByRole('button', { name: '保存当前效果为预设', exact: true }).click()
}
