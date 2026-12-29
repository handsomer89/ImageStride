import { writeFile } from 'node:fs/promises'
import { build } from 'esbuild'
import { join } from 'node:path'
import { defineConfig } from 'vite'
import { viteSingleFile } from 'vite-plugin-singlefile'
import metadata from './package.json'
import { helpIndex } from './scripts/help-version.mjs'

export default defineConfig({
  base: './',
  plugins: [
    viteSingleFile(),
    {
      name: 'imagestride-project-stats',
      apply: (_, env) => env.mode === 'desktop',
      async writeBundle({ dir }) {
        // Share the editor’s edit predicate and recipe checks for Electron's main process.
        await build({
          stdin: { contents: "export { blank, modified } from './src/core/model.ts'; export { checkStoredPreset } from './src/core/presetFiles.ts'", resolveDir: process.cwd() },
          outfile: join(dir!, 'modified.cjs'), platform: 'node', bundle: true, minify: true,
        })
      },
    },
    {
      name: 'imagestride-help-version',
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          if (req.url?.split('?')[0] !== '/help/index.html') return next()
          res.setHeader('Content-Type', 'text/html; charset=utf-8')
          res.end(helpIndex(metadata.version))
        })
      },
      async writeBundle({ dir }) {
        if (!dir) throw Error('找不到离线帮助输出目录')
        await writeFile(join(dir, 'help/index.html'), helpIndex(metadata.version))
      },
    },
  ],
  esbuild: { jsx: 'automatic' },
  worker: { format: 'iife' },
  build: { target: 'es2022' },
})
