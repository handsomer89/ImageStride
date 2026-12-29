import { resolve } from 'node:path'
import { build, normalizePath, type Plugin } from 'vite'

export interface ReactFixture {
  script: string
  style: string
}

// Only share compiled strings across pages. Each test mounts its own React tree.
export async function buildReactFixture(
  entry: string,
  name: string,
  source: string,
  plugins: Plugin[] = [],
): Promise<ReactFixture> {
  const file = normalizePath(resolve('src', entry + '.tsx'))
  const result = await build({
    configFile: false,
    logLevel: 'error',
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    esbuild: { jsx: 'automatic' },
    build: { write: false, target: 'es2022', lib: { entry, formats: ['iife'], name } },
    plugins: [...plugins, {
      name: entry,
      resolveId: (id) => id.endsWith(entry) ? file : undefined,
      load: (id) => id === file ? source : undefined,
    }],
  })
  if (!Array.isArray(result)) throw Error('无法构建测试入口 ' + entry)
  const { output } = result[0]
  const chunk = output.find((part) => part.type === 'chunk' && part.isEntry)
  if (chunk?.type !== 'chunk') throw Error('缺少测试入口 ' + entry)
  const style = output
    .map((part) => part.type === 'asset' && part.fileName.endsWith('.css') ? String(part.source) : '')
    .join('\n')
  return { script: chunk.code, style }
}
