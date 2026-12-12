// Build only this maintainer CLI and its shared contracts; no app boot or external calls.
import { build } from 'vite'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const repo = resolve(import.meta.dirname, '../..')
mkdirSync(join(repo, 'test-results'), { recursive: true })
const output = mkdtempSync(join(repo, 'test-results/place-workflow-code-'))
await build({ configFile: false, logLevel: 'error', build: { ssr: resolve(import.meta.dirname, 'place-workflow-cli.ts'), outDir: output,
  emptyOutDir: false, minify: false, rollupOptions: { output: { entryFileNames: 'cli.mjs', paths: { zod: import.meta.resolve('zod') } } } } })
const { main } = await import(pathToFileURL(join(output, 'cli.mjs')).href)
await main(process.argv.slice(2), repo)
