import { build } from 'vite'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'

const root = mkdtempSync(join(tmpdir(), 'lca-artifact-providers-'))
await build({ configFile: false, logLevel: 'error', ssr: { noExternal: ['yaml'] }, build: { ssr: resolve(import.meta.dirname, 'fixtures/artifact-providers-probe.ts'), outDir: root, emptyOutDir: false, minify: false,
  rollupOptions: { output: { entryFileNames: 'probe.mjs', paths: Object.fromEntries(['zod', 'better-sqlite3'].map(name => [name, import.meta.resolve(name)])) } } } })
const child = spawn(resolve(import.meta.dirname, '../node_modules/electron/dist/electron.exe'), [join(root, 'probe.mjs'), root, resolve(import.meta.dirname, '..')], { stdio: 'inherit', windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })
const code = await new Promise(resolve => child.once('exit', resolve))
writeFileSync(join(root, 'exit.json'), JSON.stringify({ code })); process.exitCode = code ?? 1
