// Isolated Electron acceptance tests only. Keep the real renderer, importer
// and validation paths, replacing the main-process transport for this session.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { relative } from 'node:path'
import { parseHubCode, parseHubIndex } from '../../src/core/hub.ts'
import { serializePreset } from '../../src/core/presetFiles.ts'
import { lookGroups } from '../../src/core/presets/catalog.ts'
import { offlineHub, root } from './session.mjs'

export const starterHubEntries = lookGroups.flatMap(({ presets }) =>
  presets.map((preset) => {
    const address = parseHubCode(preset.hubCode)
    assert.equal(address?.kind, 'preset')
    return { id: address.id, version: address.version, preset, category: '共享练习' }
  }),
)

const digest = (text) => createHash('sha256').update(text).digest('hex')

export async function mockPresetHub(app, entries = starterHubEntries) {
  const profile = await app.evaluate(({ app }) => app.getPath('userData'))
  assert.match(relative(root, await realpath(profile)), /^\.local[\\/][^\\/]+[\\/]profile$/)
  await offlineHub(app)
  const rows = entries.map(({ id, version = 1, preset, category = '共享练习' }) => {
    const { preview, ...recipe } = preset
    const body = serializePreset(recipe)
    const image = preview && JSON.stringify(preview)
    const entry = {
      id,
      version,
      category,
      title: preset.name,
      description: '公开练习配方',
      author: 'ImageStride',
      tags: ['练习'],
      sha256: digest(body),
      previewSha256: image && digest(image),
    }
    return { entry, body, image }
  })
  const index = JSON.stringify({
    format: 'ImageStrideHub',
    version: 1,
    kind: 'preset',
    entries: rows.map(({ entry }) => entry),
  })
  assert.equal(parseHubIndex(index, 'preset').length, rows.length)
  await app.evaluate(({ ipcMain }, { rows, index }) => {
    ipcMain.removeHandler('studio:hubRead')
    ipcMain.handle('studio:hubRead', (event, request) => {
      if (event.senderFrame !== event.sender.mainFrame || event.senderFrame.url !== 'stride://editor/index.html')
        throw Error('测试共享库仅允许编辑器主窗口访问')
      const { kind, id, version, preview, digest } = request
      if (!Object.hasOwn(request, 'id') && ['preset', 'workflow', 'model'].includes(kind)) {
        const text = kind === 'preset' ? index : JSON.stringify({ format: 'ImageStrideHub', version: 1, kind, entries: [] })
        return { text, cached: true }
      }
      const row = rows.find(({ entry }) => entry.id === id && entry.version === version)
      if (!row || kind !== 'preset' || typeof preview !== 'boolean')
        throw Error('测试共享库中没有此资源或版本')
      const expected = preview ? row.entry.previewSha256 : row.entry.sha256
      if (!expected || digest !== expected) throw Error('测试共享库摘要不匹配')
      return { text: preview ? row.image : row.body, cached: true }
    })
  }, { rows, index })
}
