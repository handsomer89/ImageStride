import { createHash } from 'node:crypto'
import { readFile, realpath, mkdir, copyFile, access } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { definition } from '../../desktop/models/manifest.cjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
export async function prime(profile, ids) {
  const cache = process.env.IMAGESTRIDE_TEST_MODELS || join(root, '.local', 'models')
  const dest = join(profile, 'models')
  await mkdir(dest, { recursive: true })
  assert.ok(
    relative(await realpath(root), await realpath(dest)).startsWith(
      '.local' + (process.platform === 'win32' ? '\\' : '/'),
    ),
  )
  for (const id of ids) {
    const model = definition(id)
    const src = join(cache, model.file)
    await access(src).catch(() => {
      throw Error('缺少离线测试模型，请先执行 npm run models -- ' + ids.join(' '))
    })
    assert.equal(
      createHash('sha256')
        .update(await readFile(src))
        .digest('hex'),
      model.sha256,
    )
    await copyFile(src, join(dest, model.file))
  }
}
