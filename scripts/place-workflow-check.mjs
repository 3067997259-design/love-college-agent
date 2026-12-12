import { build } from 'vite'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
const repo = resolve(import.meta.dirname, '..')
mkdirSync(join(repo, 'test-results'), { recursive: true })
const root = mkdtempSync(join(repo, 'test-results/place-workflow-')), inputs = join(root, 'inputs'), python = process.env.LCA_ART_PYTHON
if (!python) throw new Error('Set LCA_ART_PYTHON to a Python with Pillow and NumPy')
const run = (command, args) => {
  const result = spawnSync(command, args, { stdio: 'inherit', windowsHide: true, timeout: 60000 })
  if (result.error || result.status !== 0) throw new Error('Local place workflow check failed; preserve evidence at ' + root)
}
console.log('Local synthetic evidence:', root)
run(python, ['-B', join(repo, 'scripts/fixtures/place-pixels-check.py'), repo, inputs])
run(process.execPath, [join(repo, 'art/tools/place-workflow.mjs'), 'pixels', inputs, 'previews.json', join(root, 'previews')])
run(process.execPath, [join(repo, 'art/tools/place-workflow.mjs'), 'pixels', inputs, 'preview.json', join(root, 'preview')])
run(process.execPath, [join(repo, 'art/tools/place-workflow.mjs'), 'pixels', inputs, 'compose.json', join(root, 'composite')])
run(process.execPath, [join(repo, 'art/tools/place-workflow.mjs'), 'pixels', inputs, 'preflight-mask.json', join(root, 'preflight')])
run(process.execPath, [join(repo, 'art/tools/place-workflow.mjs'), 'pixels', inputs, 'review-pack.json', join(root, 'review-pack')])
run(process.execPath, [join(repo, 'art/tools/place-workflow.mjs'), 'pixels', inputs, 'normalize-icon.json', join(root, 'normalized-icon')])
await build({ configFile: false, logLevel: 'error', build: { ssr: join(repo, 'scripts/fixtures/place-workflow-probe.ts'), outDir: root,
  emptyOutDir: false, minify: false, rollupOptions: { output: { entryFileNames: 'probe.mjs', paths: { zod: import.meta.resolve('zod') } } } } })
run(process.execPath, [join(root, 'probe.mjs'), root])
run(process.execPath, [join(repo, 'art/tools/place-workflow.mjs'), 'status', join(root, 'fixture')])
const race = await Promise.all(['one', 'two'].map(id => new Promise((done, fail) => {
  const child = spawn(process.execPath, [join(repo, 'art/tools/place-workflow.mjs'), 'begin', join(root, 'race'), id], { windowsHide: true, stdio: 'pipe', timeout: 60000 })
  let output = ''; child.stdout.on('data', data => { output += data }); child.stderr.on('data', data => { output += data })
  child.once('error', fail); child.once('exit', code => { writeFileSync(join(root, `race-${id}.txt`), output); done(code) })
})))
if (race.filter(code => code === 0).length !== 1) throw new Error('Concurrent issue gate failed')
writeFileSync(join(root, 'race-check.json'), JSON.stringify({ codes: race, issued: 1, externalCalls: 0 }))
writeFileSync(join(root, 'complete.json'), JSON.stringify({ completed: true, externalCalls: 0, formalArt: false, actualHumanAdoptions: 0 }))
