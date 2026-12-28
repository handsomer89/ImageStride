import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { shellFiles } from '../../desktop/shell-files.cjs'
import { installPreference } from '../../desktop/models/selection.cjs'
import { shortcut } from '../../src/i18n/index.ts'

test('Finder / Linux shell files accept absolute paths and local URLs without URL metadata', () => {
  const file = join(tmpdir(), 'A B #1.照片.DNG')
  const url = pathToFileURL(file).href
  assert.deepEqual(shellFiles([file, url, url+'?token=abc', url+'#xx', 'file://server/photo.png',
    'https://example.org/a.jpg', 'file:///a%2fb.jpg', './relative.png', '--dir='+file, null, '\0']), [file])
  assert.deepEqual(shellFiles([url]), [file])
})

test('macOS shortcuts are formatted only on UI labels', () => {
  assert.equal(shortcut('Ctrl+Shift+L',true), '⌘+Shift+L')
  assert.equal(shortcut('Ctrl+Shift+L',false), 'Ctrl+Shift+L')
})

for (const kind of ['dmg','appimage']) {
  test(kind + ' has a one-time neutral choice, never a Windows installer selection', async t => {
    const dir = await mkdtemp(join(tmpdir(), '首启-'))
    t.after(() => rm(dir, {recursive:true,force:true}))
    await writeFile(join(dir,'model-selection.ini'), '[models]\nbatch=1234567890123456\nchoice=standard')
    assert.deepEqual(installPreference(dir, dir, kind), {mode:'choose',ids:[]})
    assert.equal(installPreference(join(dir, 'another-mount'), dir, kind), undefined)
    if (process.platform !== 'win32')
      assert.equal((await stat(join(dir,'model-selection-seen.txt'))).mode & 0o077,0)
  })
}
