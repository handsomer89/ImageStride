import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

test('安装器自定义中英文文字一一对应，共用动态参数和 NSIS 已选语言', async () => {
  const source = await readFile(new URL('../../desktop/installer/models.nsh', import.meta.url), 'utf8')
  const directory = await readFile(new URL('../../desktop/installer/directory.nsh', import.meta.url), 'utf8')
  const labels = /!insertmacro ISLabel (\w+) "([^"]+)" "([^"]+)"/g
  const names = new Set<string>()
  const args = (text: string) => [...text.matchAll(/\$\d/g)].map((match) => match[0]).sort()
  for (const [, name, zh, en] of source.matchAll(labels)) {
    assert.ok(!names.has(name), name)
    names.add(name)
    assert.match(zh, /\p{Script=Han}/u, name)
    assert.doesNotMatch(en, /\p{Script=Han}/u, name)
    assert.deepEqual(args(en), args(zh), name)
  }
  const controls = source.replace(labels, '') + directory
  const used = new Set([...controls.matchAll(/\$\(IS_(\w+)\)/g)].map((match) => match[1]))
  assert.deepEqual(used, names)
  assert.doesNotMatch(controls, /\p{Script=Han}/u)
  assert.doesNotMatch(controls, /StrCpy\s+\$LANGUAGE/)
  assert.match(source, /LangString IS_\$\{Key\} 2052 "\$\{Chinese\}"/)
  assert.match(source, /LangString IS_\$\{Key\} 1033 "\$\{English\}"/)
})
