// Real production preview Workers, isolated inputs and matched canvas pixels.
// Optional arguments: --quick for the small regression, --adopt for
// first-frame budget already available (4K ordinary 0/32-history check).
import { chromium } from '@playwright/test'
import { build } from 'vite'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
const entry = fileURLToPath(new URL('../fixtures/liquify-preview.ts', import.meta.url))
const bundle = await build({
  configFile: false, logLevel: 'error', define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: { write: false, target: 'es2022', lib: { entry, formats: ['iife'], name: 'liquifyTest' } },
})
const browser = await chromium.launch({ executablePath: process.env.IMAGESTRIDE_TEST_CHROMIUM })
try {
  const page = await browser.newPage()
  await page.setContent('<html><body></body></html>')
  await page.addScriptTag({ content: bundle[0].output.find(p => p.type === 'chunk' && p.isEntry).code })
  const quick = process.argv.includes('--quick')
  const cases = process.argv.includes('--adopt') ? [[3840, 2160, 0, 8, 12, true], [3840, 2160, 32, 8, 12, true]] :
    quick ? [[769, 517, 5, 8, 5], [769, 517, 5, 16, 5]] :
    [8, 16].flatMap(depth => [[1920, 1080], [3840,2160]].flatMap(([w,h]) =>
      [0, 8, 32, 96].map(old => [w,h,old,depth,8])))
  for (const args of cases) {
    const result = await page.evaluate(args => globalThis.liquifyTest.paired(...args), args)
    assert.equal(result.checked, result.frames + 2)
    if (result.depth === 8) assert.equal(result.cacheReplies, result.frames)
    else assert.equal(result.retained, 2 * result.width * result.height * 6)
    console.log(JSON.stringify(result))
  }
} finally { await browser.close() }
