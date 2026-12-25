import { defineConfig } from 'vite'
import { viteSingleFile } from 'vite-plugin-singlefile'

export default defineConfig({
  base: './',
  plugins: [viteSingleFile()],
  esbuild: { jsx: 'automatic' },
  worker: { format: 'iife' },
  build: { target: 'es2022' },
})
