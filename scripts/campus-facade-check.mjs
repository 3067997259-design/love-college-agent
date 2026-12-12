import { build } from 'vite'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'

const repo = resolve(import.meta.dirname, '..'), root = mkdtempSync(join(tmpdir(), 'lca-campus-facade-'))
const python = process.env.LCA_TEST_PYTHON, backend = process.env.LCA_TEST_STUDENT_HUB_ROOT
if (!python || !backend) throw new Error('Explicit test Python and backend checkout required')
console.log('synthetic evidence:', root)
const run = async (command, args, env) => {
  const child = spawn(command, args, { stdio: 'inherit', windowsHide: true, env })
  return new Promise((done, fail) => { child.once('error', fail); child.once('exit', code => done(code ?? 1)) })
}
const prepared = await run(python, ['-B', join(repo, 'scripts/fixtures/campus-backend.py'), '--prepare', join(root, 'backend')], { ...process.env, PYTHONDONTWRITEBYTECODE: '1' })
if (prepared !== 0) throw new Error('Synthetic backend preparation failed')
await build({ configFile: false, logLevel: 'error', ssr: { noExternal: ['yaml'] }, build: { ssr: resolve(import.meta.dirname, 'fixtures/campus-facade-probe.ts'), outDir: root, emptyOutDir: false, minify: false,
  rollupOptions: { output: { entryFileNames: 'probe.mjs', paths: Object.fromEntries(['zod', 'jszip', 'valibot', 'better-sqlite3'].map(name => [name, import.meta.resolve(name)])) } } } })
const code = await run(join(repo, 'node_modules/electron/dist/electron.exe'), [join(root, 'probe.mjs'), root, repo, python, backend], { ...process.env, ELECTRON_RUN_AS_NODE: '1' })
writeFileSync(join(root, 'exit.json'), JSON.stringify({ code })); process.exitCode = code
