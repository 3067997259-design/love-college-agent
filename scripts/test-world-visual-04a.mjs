// pnpm test:world-visual-04a
// Verifies frozen RC1 inputs, protocol/queue/CLI/origin/permission unit tests,
// memory mock, real Windows fake Render subprocess, and C01-C06 fault matrix.
// Strictly forbids real Atelier paths or credentials.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = resolve(__dirname, '..')
const rc1Dir = join(root, 'scripts', 'fixtures', 'atelier-rc1')

// Guard against pointing at real Atelier via CLI args or env
for (const arg of process.argv.slice(2)) {
  if (/lca-atelier/i.test(arg)) {
    console.error('REFUSED: test:world-visual-04a forbids real Atelier paths:', arg)
    process.exit(2)
  }
}

// 1. Verify all frozen RC1 inputs against SOURCES.json verbatim byte hashes
const sourcesPath = join(rc1Dir, 'SOURCES.json')
assert.ok(existsSync(sourcesPath), 'Missing scripts/fixtures/atelier-rc1/SOURCES.json')
const sources = JSON.parse(readFileSync(sourcesPath, 'utf8'))
const hashCheck = {}
for (const [localName, meta] of Object.entries(sources.files)) {
  const filePath = join(rc1Dir, localName)
  assert.ok(existsSync(filePath), `Missing frozen RC1 file: ${localName}`)
  const buf = readFileSync(filePath)
  assert.equal(buf.length, meta.bytes, `Frozen RC1 byte length mismatch for ${localName}`)
  const actual = createHash('sha256').update(buf).digest('hex')
  assert.equal(actual, meta.sha256, `Frozen RC1 hash mismatch for ${localName}: expected ${meta.sha256}, got ${actual}`)
  hashCheck[localName] = actual
}
console.log('PASS frozen RC1 inputs SHA-256 verified:', hashCheck)

// 2. Run the full V04-A Vitest unit/protocol/queue/subprocess/origin/permission/C01-C06 suite
const outArgIdx = process.argv.indexOf('--out')
const reportOut = outArgIdx >= 0 && process.argv[outArgIdx + 1]
  ? resolve(process.argv[outArgIdx + 1])
  : null
const c01OutPath = reportOut
  ? join(dirname(reportOut), 'c01-c06-matrix.json')
  : join(root, 'test-results', 'visual-04a', '_latest-c01-c06.json')
mkdirSync(dirname(c01OutPath), { recursive: true })

const env = { ...process.env }
delete env.ATELIER_V2_HOME
delete env.LCA_VISUAL_04B_ALLOW_REAL
delete env.LCA_TEST_EXECUTABLE
env.LCA_FORBID_REAL_ATELIER = '1'
env.LCA_TEST_SILENT = '1'
env.LCA_V04A_C01_C06_OUT = c01OutPath
if (!env.LCA_TEST_CACHE_ROOT) env.LCA_TEST_CACHE_ROOT = 'D:\\.lca-cache\\wv04a-cache'

const testFiles = [
  'tests/unit/atelier-rc1-contract.test.ts',
  'tests/unit/visual-rc1-scene.test.ts',
  'tests/unit/world-illustrations-contract.test.ts',
  'tests/unit/visual-rc1-queue.test.ts',
  'tests/unit/visual-rc1-render-cli.test.ts',
  'tests/unit/visual-atelier-contract.test.ts',
  'tests/unit/visual-04a-origin-backup.test.ts',
  'tests/unit/visual-04a-permissions.test.ts',
  'tests/unit/visual-04a-c01-c06.test.ts',
  'tests/unit/world-illustrations.test.ts',
  'tests/unit/visual-orders.test.ts',
]

const startedAt = Date.now()
const pnpmCmd = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
execFileSync(pnpmCmd, ['exec', 'vitest', 'run', '--maxWorkers=1', ...testFiles], {
  cwd: root,
  env,
  stdio: 'inherit',
  shell: process.platform === 'win32',
})
const durationMs = Date.now() - startedAt

const matrix = JSON.parse(readFileSync(c01OutPath, 'utf8'))
for (const id of ['C01', 'C02', 'C03', 'C04', 'C05', 'C06']) {
  assert.equal(matrix.cases[id]?.status, '通过', `Expected ${id} to pass`)
  assert.equal(matrix.cases[id]?.autoRetries, 0, `${id} must have 0 autoRetries`)
  assert.equal(matrix.cases[id]?.unexpectedExternalSubmits, 0, `${id} must have 0 unexpectedExternalSubmits`)
}

const summary = {
  ok: true,
  command: 'pnpm test:world-visual-04a',
  durationMs,
  frozenHashes: hashCheck,
  testFilesCount: testFiles.length,
  realAtelierCalls: 0,
  realProviderCalls: 0,
  cases: matrix.cases,
}
if (reportOut) {
  mkdirSync(dirname(reportOut), { recursive: true })
  writeFileSync(reportOut, JSON.stringify(summary, null, 2) + '\n', 'utf8')
}
console.log(`PASS test:world-visual-04a (${testFiles.length} test files, C01-C06 all passed, ${durationMs}ms, realAtelierCalls=0)`)
