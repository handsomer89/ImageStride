import { expect, test, type Page } from '@playwright/test'
import type { Edit } from '../../src/core/model'
import { lightingPreset } from '../../src/engine/lighting/settings'
import { localDefaults } from '../../src/engine/localAdjust'
import { pack } from '../../src/engine/masks/raster'
import { defaultRegion, localRetouchKeys, localRetouchLabels } from '../../src/engine/masks/semantic'
import { buildReactFixture, type ReactFixture } from './react-fixture'

type Settings = Pick<Edit, 'local' | 'semantic' | 'lighting'>
declare global {
  interface Window {
    areaProbe: {
      mount: (initial: Settings) => void
      state: { initial: Settings; saved: Settings; commits: number }
    }
  }
}

let bundle: ReactFixture
test.beforeAll(async () => {
  bundle = await buildReactFixture('area-slider-probe', 'areaProbe', `
    import { createRoot } from 'react-dom/client'
    import { flushSync } from 'react-dom'
    import { useState } from 'react'
    import '/src/app/studio.css'
    import LocalPanel from '/src/features/editor/LocalPanel.tsx'
    import SemanticPanel from '/src/features/masks/SemanticPanel.tsx'
    import LightingPanel from '/src/features/lighting/LightingPanel.tsx'
    const root = createRoot(document.getElementById('panel'))
    const original = document.createElement('canvas')
    export const state = {}
    let revision = 0
    export function mount(initial) {
      Object.assign(state, { initial, saved: initial, commits: 0 })
      flushSync(() => root.render(<Panel key={++revision} />))
    }
    function Panel() {
      const [edit, setEdit] = useState(state.saved)
      const [overlay, onOverlay] = useState(false)
      const [brush, setBrush] = useState(null)
      const base = state.saved
      function onChange(next, commit) {
        if (commit) {
          state.saved = next
          state.commits++
        }
        setEdit(next)
      }
      if (edit.local) return <LocalPanel base={base.local} value={edit.local} overlay={overlay}
        onOverlay={onOverlay} onChange={(local, commit) => onChange({ local }, commit)} />
      if (edit.semantic) return <SemanticPanel {...{base, edit, original, onChange, overlay, onOverlay, brush, setBrush}} />
      return <LightingPanel {...{base, edit, original, onChange}} />
    }
  `)
})
test.beforeEach(async ({ page }) => {
  await page.setContent('<div id="panel" class="inspector" style="width:850px;max-height:100vh"></div>')
  await page.addStyleTag({ content: bundle.style })
  await page.addScriptTag({ content: bundle.script })
})

const mount = (page: Page, settings: Settings) => page.evaluate(v => window.areaProbe.mount(v), settings)
const state = (page: Page) => page.evaluate(() => window.areaProbe.state)
const slider = (page: Page, name: string) => page.getByRole('slider', { name, exact: true })

async function drag(page: Page, name: string, positions: number[], preview: (n: number) => Promise<void>) {
  const control = slider(page, name)
  await control.hover()
  const box = (await control.boundingBox())!
  await page.mouse.down()
  try {
    for (const n of positions) {
      await page.mouse.move(box.x + box.width * n / 100, box.y + box.height / 2)
      await expect(control).toHaveValue(String(n))
      await preview(n)
    }
  } finally {
    await page.mouse.up()
  }
}

test('亮度范围越过另一端再回拨，预览和松手提交均还原原选区', async ({ page }) => {
  const local = { ...localDefaults, kind: 'luminance' as const, exposure: 1 }
  await mount(page, { local })
  for (const [index, name, edge, start] of [[0, '亮度下限', 100, local.low], [1, '亮度上限', 0, local.high]] as const) {
    await drag(page, name, [edge, start], async n => {
      await expect(slider(page, '亮度下限')).toHaveValue(String(n === edge ? edge : local.low))
      await expect(slider(page, '亮度上限')).toHaveValue(String(n === edge ? edge : local.high))
      expect((await state(page)).commits).toBe(index)
    })
    expect(await state(page)).toMatchObject({ saved: { local }, commits: index + 1 })
  }
})

for (const key of localRetouchKeys) {
  const name = localRetouchLabels[key]
  test('联选头发和身体后，' + name + '拖回零可松手提交并再次调节', async ({ page }) => {
    const map = pack(2, 1, 2, Uint8Array.of(6, 12, 255, 255))
    const hair = key.startsWith('hair')
    const layer = { ...defaultRegion, bits: hair ? 2 : 4, [key]: 40 }
    await mount(page, { semantic: { map, layers: [layer] } })
    await page.getByRole('button', { name: '联动选择' }).click()
    await page.getByRole('button', { name: hair ? '身体皮肤' : '头发', exact: true }).click()
    const saved = async () => (await state(page)).saved.semantic!.layers[0]
    await drag(page, name, [0], async () => {
      expect(await saved()).toEqual({ ...layer, bits: 6 })
    })
    expect(await saved()).toEqual({ ...layer, bits: 6, [key]: 0 })
    await slider(page, name).press('ArrowRight')
    expect((await saved())[key]).toBe(1)
  })
}

for (const kind of ['fill', 'flash'] as const) {
  test((kind === 'fill' ? '补光' : '闪光灯') + '沿用旧灯阴影基准，重载回拨和重置不累积偏移', async ({ page }) => {
    const lighting = lightingPreset(kind)
    const light = lighting.lights[0]
    delete light.shadowBase
    light.shadows = 78
    await mount(page, { lighting })
    await drag(page, '阴影强度', [0, 32], async () => {
      expect((await state(page)).saved.lighting).toEqual(lighting)
    })
    const first = await state(page)
    expect(first.initial.lighting).toEqual(lighting)
    expect(first.saved.lighting!.lights[0]).toEqual({ ...light, shadows: 32, shadowBase: 78 })
    await mount(page, first.saved)
    await slider(page, '阴影强度').press('End')
    expect((await state(page)).saved.lighting!.lights[0].shadows).toBe(100)
    const numeric = page.getByRole('textbox', { name: '阴影强度数值' })
    for (const n of [32, 78]) {
      await numeric.fill(String(n))
      await numeric.press('Enter')
      expect((await state(page)).saved.lighting).toEqual({
        ...lighting, lights: [{ ...light, shadows: n, shadowBase: 78 }],
      })
    }
    await page.getByRole('button', { name: '重置当前灯光' }).click()
    expect((await state(page)).saved.lighting).toEqual(lightingPreset(kind))
  })
}
