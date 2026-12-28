import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { checkedAssets } from '../../scripts/ci-assets.cjs'
import pkg from '../../package.json' with { type: 'json' }

for (const [id, suffixes, sums] of [
  ['win-x64', ['setup.exe', 'portable.zip'], 'SHA256SUMS.txt'],
  ['linux-x64', ['.AppImage'], 'SHA256SUMS-linux-x64.txt'],
  ['mac-arm64', ['.dmg'], 'SHA256SUMS-mac-arm64.txt'],
] as const) {
  test(id + ' uploads only verified test packages and the matching checksum file', async t => {
    const dir = await mkdtemp(join(tmpdir(), 'imagestride-ci-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const names = suffixes.map(ext => `ImageStride-${pkg.version}-${id}${ext.startsWith('.') ? '' : '-'}${ext}`)
    const checksum = join(dir, sums)
    let lines = ''
    for (const name of names) {
      await writeFile(join(dir, name), name)
      lines += createHash('sha256').update(name).digest('hex') + '  ' + name + '\r\n'
    }
    await writeFile(checksum, lines)
    await writeFile(join(dir, 'unrelated.zip'), 'unexpected')
    assert.deepEqual(await checkedAssets(id, dir), [...names, sums])
    await writeFile(checksum, lines + 'unexpected\n')
    await assert.rejects(checkedAssets(id, dir), /checksum mismatch/)
    await writeFile(checksum, lines)
    const last = join(dir, names.at(-1)!)
    await writeFile(last, 'altered')
    await assert.rejects(checkedAssets(id, dir), /checksum mismatch/)
    await rm(last)
    await assert.rejects(checkedAssets(id, dir), { code: 'ENOENT' })
  })
}
