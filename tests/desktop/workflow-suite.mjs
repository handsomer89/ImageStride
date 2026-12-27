// Run in series so unrelated GPU jobs never contend for the same VRAM.
import { existsSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const root = fileURLToPath(new URL('../../', import.meta.url))
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const exe = process.argv[3]
  ? resolve(process.argv[3])
  : join(root, 'release', version, 'win-unpacked', 'ImageStride.exe')
const common = [
  'agreement',
  'settings',
  'home',
  'shortcuts',
  'crop',
  'library-workflow',
  'library-flags',
  'copy-name',
  'photo-info',
  'relocate',
  'healing',
  'finishing',
  'exposure',
  'harmonize',
  'face-boxes',
  'portrait-finish',
  'portrait-recovery',
  'rail-dots',
  'guard-default',
  'workspace',
  'workspace-editing',
  'inspector-window',
  'film-favorites',
  'batch-favorites',
  'ai-gallery',
  'develop-sections',
  'preset-library',
  'preset-paste',
  'preset-preview',
  'preset-effects',
  'preset-contents',
  'preset-groups',
  'preset-crop',
  'whole-looks',
  'raw-profiles',
  'raw-comparison',
  'garment',
  'garment-object',
  'creative-tools',
  'generation-source',
  'region-object',
  'region-edit',
  'alpha',
  'registered-layers',
  'master-layers',
  'background-original',
  'pixel-inspection',
  'generation-hd',
  'export-presets',
  'export-look',
  'export-proof',
  'export-jpeg',
  'export-task',
  'generation',
]
const cuda = ['generation', 'generation-variants', 'generation-layers', 'region-edit']
if (process.env.IMAGESTRIDE_TEST_QWEN_INT4) cuda.push('generation-precision')
if (process.env.IMAGESTRIDE_TEST_QWEN_INT4 && process.env.IMAGESTRIDE_TEST_ECONOMY === '1')
  cuda.push('generation-economy')
const mode = process.argv[2]
if (!['studio', 'cuda'].includes(mode) || !existsSync(exe)) throw Error('请先构建对应版本的 Windows 桌面版。')
const tests = mode === 'cuda' ? cuda : common
const env = { ...process.env, IMAGESTRIDE_TEST_GENERATION: mode === 'cuda' ? '1' : '0' }
const engines = mode === 'cuda' ? await (await import('./generation-fixture.mjs')).suiteEngine() : undefined
if (engines) env.IMAGESTRIDE_TEST_ENGINE_POOL = engines.name
const failures = []
for (const test of tests) {
  console.log('\n▶', test)
  const result = spawnSync(
    process.execPath,
    [
      join(root, 'tests', 'desktop', test + '.mjs'),
      exe,
      ...(test === 'export-task' ? ['--with-preview'] : []),
      ...(test === 'region-object' ? ['missing', 'ready', 'templates'] : []),
    ],
    { cwd: root, env, stdio: 'inherit', windowsHide: true },
  )
  if (result.error) throw result.error
  if (result.status !== 0) failures.push(test)
}
await engines?.close()
console.log(
  '已通过',
  tests.length - failures.length,
  '/',
  tests.length,
  failures.length ? '失败项目 ' + failures.join('、') : '',
)
if (failures.length) process.exitCode = 1
