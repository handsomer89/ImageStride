import test from 'node:test'
import assert from 'node:assert/strict'
import {
  defaultTheme,
  themes,
  readTheme,
  saveTheme,
  resolveTheme,
  themeKey,
} from '../../src/features/appearance/theme.ts'

test('外观只接受预设标识，旧值、无效内容和不可用的存储都回到葱绿', () => {
  assert.equal(defaultTheme.label, '葱绿')
  assert.equal(new Set(themes.map(({ id }) => id)).size, themes.length)
  assert.equal(new Set(themes.map(({ color }) => color)).size, themes.length)
  for (const entry of themes) {
    assert.equal(resolveTheme(entry.id), entry)
    assert.match(entry.color, /^#[0-9a-f]{6}$/i)
  }
  for (const input of [
    null,
    undefined,
    false,
    '',
    {},
    '__proto__',
    'url(file:///tmp/a)',
    'red',
    'sky;display:none',
  ]) {
    assert.equal(resolveTheme(input), defaultTheme)
  }
  function denied(): never {
    throw Error('storage disabled')
  }
  const unavailable = { getItem: denied, setItem: denied, removeItem: denied }
  assert.equal(readTheme(unavailable), defaultTheme)
  assert.equal(saveTheme('sky', unavailable), false)
  assert.equal(saveTheme(defaultTheme.id, unavailable), false)
})

test('切换主题仅存本机颜色标识，复位不删除其他偏好', () => {
  const store = new Map([['compute', 'gpu']])
  const local = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value)
    },
    removeItem: (key: string) => {
      store.delete(key)
    },
  }
  for (const theme of themes) {
    assert.ok(saveTheme(theme.id, local))
    assert.equal(readTheme(local), theme)
    if (theme !== defaultTheme) assert.equal(store.get(themeKey), theme.id)
    assert.equal(store.get('compute'), 'gpu')
  }
  assert.ok(saveTheme(defaultTheme.id, local))
  assert.deepEqual([...store], [['compute', 'gpu']])
})
