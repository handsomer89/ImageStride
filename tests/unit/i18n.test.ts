import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { cameraTime, languageOf, locale, translate } from '../../src/i18n/index.ts'

test('语言目录不重复，英文模板只引用原文参数，复数后缀使用有效的数量', () => {
  const dir = new URL('../../src/i18n/en/', import.meta.url)
  const seen = new Map<string, string>()
  const params = (s: string) => Array.from(s.matchAll(/\{(\d+)\}/g), (match) => match[1]).sort()
  for (const file of readdirSync(dir).filter((file) => file.endsWith('.json'))) {
    const source = readFileSync(new URL(file, dir), 'utf8')
    const entries = Object.entries(JSON.parse(source) as Record<string, string>)
    assert.equal(entries.length, source.match(/^  "/gm)?.length, file)
    for (const [key, en] of entries) {
      assert.ok(!seen.has(key), file + ' / ' + seen.get(key) + ' · ' + key)
      seen.set(key, file)
      assert.ok(en.trim().length, key)
      assert.deepEqual(params(en), params(key), key)
      for (const [, index, suffix] of en.matchAll(/\{(\d+):(\w+)\}/g)) {
        assert.ok(params(key).includes(index), key)
        assert.ok(['s', 'es', 'ies'].includes(suffix), key)
      }
    }
  }
})

test('默认简体中文，未知偏好与未翻译文案安全回退，用户内容不会二次插值', () => {
  assert.equal(locale(), 'zh-CN')
  for (const code of [undefined, '', 'en', '__proto__', 'zh-CN']) assert.equal(languageOf(code), 'zh-CN')
  assert.equal(languageOf('en-US'), 'en-US')
  assert.equal(translate('en-US', '未登记内容'), '未登记内容')
  assert.equal(translate('en-US', 'constructor'), 'constructor')
  const title = '设置 $& {0} {1:s} 🖼'
  assert.equal(
    translate('zh-CN', '从「{0}」移出 {1} 张照片？', title, 2),
    '从「' + title + '」移出 2 张照片？',
  )
  assert.equal(
    translate('en-US', '从「{0}」移出 {1} 张照片？', title, 2),
    'Remove 2 photos from “' + title + '”?',
  )
  assert.equal(translate('en-US', '打开项目「{0}」', '设置').includes('设置'), true)
  assert.equal(translate('en-US', '{0} 张', 1), '1 photo')
  assert.equal(translate('en-US', '{0} 张', 0), '0 photos')
  assert.equal(translate('en-US', '创建 {0} 张虚拟副本', 1), 'Create 1 virtual copy')
  assert.equal(translate('en-US', '创建 {0} 张虚拟副本', 12), 'Create 12 virtual copies')
})

test('按英文区域显示拍摄时间并保留相机时钟值，不解析自定义元数据', () => {
  assert.match(cameraTime('2026-01-02 21:04:08'), /Jan 2, 2026.*9:04:08\s*PM/)
  assert.equal(cameraTime('2026-02-30 02:45:10'), '2026-02-30 02:45:10')
  assert.equal(cameraTime('拍摄时间'), '拍摄时间')
})
