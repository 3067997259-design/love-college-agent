import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {
    resolve: { alias: { 'lca-entelecheia': resolve('../LCA-Entelecheia/dist/esm/index.js') } },
    plugins: [externalizeDepsPlugin({ exclude: ['lca-entelecheia'] })],
    build: { rollupOptions: { input: { index: resolve('src/main/index.ts'), documentWorker: resolve('src/main/documents/pdf-worker.ts'), memoryWorker: resolve('src/main/memory/storage/worker.ts') }, output: { format: 'cjs', entryFileNames: '[name].cjs' } } },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: { rollupOptions: { output: { format: 'cjs', entryFileNames: 'index.cjs' } } },
  },
  renderer: {
    resolve: { alias: { '@renderer': resolve('src/renderer/src'), 'three/examples/jsm/libs/meshopt_decoder.module.js': resolve('src/renderer/src/tools/meshopt-disabled.ts') } },
    plugins: [react()],
    // Keep small font subsets as files; renderer CSP intentionally does not allow data: fonts.
    build: { assetsInlineLimit: 0 },
    server: { host: '127.0.0.1', port: Number(process.env.LCA_RENDERER_PORT ?? 5173), strictPort: true },
  },
})
