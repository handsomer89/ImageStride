import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const { validVersion } = createRequire(import.meta.url)('../desktop/update-manifest.cjs')

// The checked-in manual also opens directly over file://, without a build.
// Stamp only the shipped copy. No fetch, package metadata or inline script
// is needed when the user opens a chapter offline.
export function helpIndex(version, root = process.cwd()) {
  if (!validVersion(version)) throw Error('帮助文档需要三段数字版本号')
  const source = readFileSync(join(root, 'public/help/index.html'), 'utf8')
  const marker = '<span id="help-version" hidden></span>'
  if (source.split(marker).length !== 2) throw Error('离线帮助的版本位置缺失或重复')
  return source.replace(marker, '<span id="help-version">' + version + '</span>')
}
