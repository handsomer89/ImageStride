// Only opt-in CUDA test profiles enter here. A serial suite borrows a single
// freshly installed engine, never an installation from the user's computer.
import assert from 'node:assert/strict'
import { constants, copyFile, lstat, mkdir, mkdtemp, realpath, rename } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { packs } from '../../desktop/generation/engine-catalog.cjs'
import { directory, discardInstallation, inventory } from '../../desktop/generation/runtime.cjs'
import { registry } from '../../desktop/models/locations.cjs'

const local = fileURLToPath(new URL('../../.local', import.meta.url))
const cuda = packs[0]
const exists = (path) =>
  lstat(path).then(
    () => true,
    (error) => {
      if (error.code === 'ENOENT') return false
      throw error
    },
  )

export async function suiteEngine() {
  await mkdir(local, { recursive: true })
  await directory(local)
  const pool = await mkdtemp(join(local, 'generation-suite-'))
  const id = await directory(pool)
  return {
    name: basename(pool),
    async close() {
      assert.equal(await directory(pool), id)
      const home = join(pool, 'engines')
      const item = await inventory(home, cuda)
      if (item.runtime) await discardInstallation(home, cuda, item.owner)
    },
  }
}

export async function generationFixture(profile, executable, poolName) {
  assert.equal(dirname(dirname(profile)), local)
  assert.equal(basename(profile), 'profile')
  assert.ok((await lstat(join(profile, '.imagestride-test'))).isFile())
  const id = await directory(profile)
  const source =
    process.env.IMAGESTRIDE_TEST_ENGINE_ARCHIVE ||
    (executable && join(dirname(executable), 'resources', 'generation', cuda.file))
  const models = process.env.IMAGESTRIDE_QWEN_TEST_MODELS
  if (!source || !isAbsolute(source) || !models || !isAbsolute(models))
    throw Error(
      '真实生成验收须提供 IMAGESTRIDE_TEST_ENGINE_ARCHIVE 和 IMAGESTRIDE_QWEN_TEST_MODELS 绝对路径。',
    )
  assert.equal((await lstat(source)).size, cuda.bytes, '请提供固定版本的官方 NVIDIA 引擎包')
  const library = await realpath(models)
  assert.ok((await lstat(library)).isDirectory())
  const target = join(profile, 'engines')
  const settings = join(profile, 'generation.json')
  let pool, poolId
  if (poolName) {
    assert.match(poolName, /^generation-suite-[a-zA-Z0-9]{6}$/)
    pool = join(local, poolName)
    poolId = await directory(pool)
    const cache = join(pool, 'engines')
    if (await exists(cache)) {
      assert.ok((await inventory(cache, cuda)).runtime)
      assert.equal(await exists(target), false)
      await rename(cache, target)
      if (!(await exists(settings)))
        await copyFile(join(pool, 'initial.json'), settings, constants.COPYFILE_EXCL)
    }
  }
  // Only the disposable profile stores a preference. Its existing weights
  // have no ImageStride ownership receipts and must remain read-only.
  const locations = registry(profile)
  if (locations.fresh)
    locations.save({ paths: { ...locations.paths, diffusion: locations.target('diffusion', library) } })
  return {
    async prepare(page, choose) {
      const manage = (action) =>
        page.evaluate((next) => window.imageStride.generation.models(next, 'nvidia'), action)
      let status = await manage('status')
      if (!status.runtime) {
        await choose([resolve(source)])
        status = await manage('importEngine')
      }
      const engine = status.engine.options.find((item) => item.device === 'nvidia')
      assert.ok(status.runtime?.device === 'nvidia' && engine.checked && engine.int8, engine.reason)
      assert.equal((await page.evaluate(() => window.imageStride.modelLocations())).diffusion, library)
      assert.ok(status.files.some((file) => file.origin === 'external'))
      if (pool && !(await exists(join(pool, 'initial.json'))))
        await copyFile(settings, join(pool, 'initial.json'), constants.COPYFILE_EXCL)
    },
    async release() {
      if (!pool) return
      assert.equal(await directory(profile), id)
      assert.equal(await directory(pool), poolId)
      if (!(await inventory(target, cuda)).runtime) return
      const cache = join(pool, 'engines')
      assert.equal(await exists(cache), false)
      await rename(target, cache)
    },
  }
}
