import { constants, copyFile, access } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { definition, manifest } from '../../desktop/models/manifest.cjs'
import { digest, fixtureCleanup } from './fixture-cleanup.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const { prepare, watchFixture } = fixtureCleanup(manifest)
export { watchFixture }

export async function prime(profile, ids) {
  const cache = process.env.IMAGESTRIDE_TEST_MODELS || join(root, '.local', 'models')
  const dest = prepare(profile, cache)
  for (const id of new Set(ids)) {
    const model = definition(id)
    const src = join(cache, model.file)
    await access(src).catch(() => {
      throw Error('缺少离线测试模型，请先执行 npm run models -- ' + ids.join(' '))
    })
    assert.equal(await digest(src), model.sha256)
    // Request a private copy-on-write clone where available. Otherwise Node
    // copies the bytes. Never share a writable inode or replace another file.
    await copyFile(src, join(dest, model.file), constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
  }
}
