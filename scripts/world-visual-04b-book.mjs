// pnpm world-visual-04b:book --run <runId> [--mode mock|local-real] [--rehearse-mock]
// Isolated book launch & recovery entry using the exact already-built `out/`.
// Default mode is mock (for V04-A rehearsal); refuses daily paths and never auto-enables drawing.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import electronPath from 'electron'
import { createFakeRenderInstall } from './fixtures/fake-render-root.mjs'
import { electronLaunchTarget, runtimeEnv, testDataRoot } from './runtime-env.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = resolve(__dirname, '..')

const getArg = name => {
  const idx = process.argv.indexOf(name)
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : null
}

const runId = getArg('--run') || 'rehearsal-01'
const mode = getArg('--mode') || 'mock'
const checkOnly = process.argv.includes('--check-only')
const confirmLocalReal = process.argv.includes('--i-confirm-v04b-local-only')

if (!/^[a-zA-Z0-9_-]{3,24}$/.test(runId)) {
  console.error('ERROR: --run must match /^[a-zA-Z0-9_-]{3,24}$/')
  process.exit(2)
}
if (mode !== 'mock' && mode !== 'local-real') {
  console.error('ERROR: --mode must be mock or local-real')
  process.exit(2)
}
if (mode === 'local-real' && !confirmLocalReal) {
  console.error('REFUSED: --mode local-real is reserved for author-approved V04-B and requires --i-confirm-v04b-local-only.')
  process.exit(2)
}
if (mode === 'local-real' && process.env.LCA_FORBID_REAL_ATELIER === '1') {
  console.error('REFUSED: LCA_FORBID_REAL_ATELIER=1 blocks local-real mode.')
  process.exit(2)
}

for (const rel of ['out/main/index.cjs', 'out/preload/index.cjs', 'out/renderer/index.html']) {
  if (!existsSync(join(root, rel))) {
    console.error(`ERROR: missing built artifact ${rel}. Run pnpm build once before launching.`)
    process.exit(2)
  }
}

const baseRoot = testDataRoot(root)
const bookDir = resolve(baseRoot, `wv04b-${runId}`)
if (/\.local-data|AppData|Roaming|love,\s*college&agent[\\/]\.local-data/i.test(bookDir)) {
  console.error('REFUSED: isolated run directory resolved to a daily path:', bookDir)
  process.exit(2)
}

mkdirSync(bookDir, { recursive: true })
const settingsPath = join(bookDir, 'settings.json')
let sceneId
if (existsSync(settingsPath)) {
  const existing = JSON.parse(readFileSync(settingsPath, 'utf8'))
  assert.ok(existing.developer && !existing.booth && typeof existing.sceneId === 'string', 'Invalid existing isolated book settings')
  sceneId = existing.sceneId
  console.log(`[world-visual-04b:book] Resuming existing isolated book wv04b-${runId} (sceneId=${sceneId.slice(0, 8)}...)`)
} else {
  sceneId = randomUUID()
  const profileDir = join(bookDir, 'developer', sceneId)
  mkdirSync(profileDir, { recursive: true })
  writeFileSync(settingsPath, JSON.stringify({ version: 1, developer: true, booth: false, plugins: {}, sceneId }, null, 2) + '\n', 'utf8')
  writeFileSync(join(profileDir, 'clock.json'), JSON.stringify({ nowMs: Date.now(), frozen: false, rate: 1 }), 'utf8')
  console.log(`[world-visual-04b:book] Created fresh isolated book wv04b-${runId} (sceneId=${sceneId.slice(0, 8)}...)`)
}

const env = runtimeEnv(root)
delete env.ATELIER_V2_HOME
delete env.LCA_VISUAL_LAB
delete env.LCA_VISUAL_SIMULATOR
delete env.LCA_VISUAL_04B_ALLOW_REAL
env.LCA_DATA_DIR = bookDir
env.LCA_PROVIDERS_FILE = join(bookDir, 'absent.json')
env.LCA_MCP_CONFIG = join(bookDir, 'absent-mcp.json')
env.LCA_CDP_PORT = '0'
env.LCA_MCP_PORT = '0'
env.LCA_BOOTH = '0'
env.LCA_VISUAL_04A = sceneId

if (mode === 'mock') {
  env.LCA_FORBID_REAL_ATELIER = '1'
  const mockInstallRoot = join(baseRoot, `wv04b-${runId}-mock-atelier`)
  const mockLedger = join(baseRoot, `wv04b-${runId}-mock-ledger`)
  if (!existsSync(join(mockInstallRoot, 'v2', 'render.py'))) {
    createFakeRenderInstall({
      installRoot: mockInstallRoot,
      ledgerDir: mockLedger,
      initialControl: { delayMs: 2_000, terminalState: 'delivered' },
    })
  }
  env.LCA_VISUAL_04A_PICK_ROOT = mockInstallRoot
} else {
  env.LCA_VISUAL_04B_ALLOW_REAL = sceneId
}

console.log('--- 操作提示 ---')
console.log(`模式: ${mode === 'mock' ? '替身演练（禁止真实画室）' : 'V04-B 本机实联（总开关默认关闭）'}`)
console.log(`隔离数据根: wv04b-${runId}`)
console.log('1. 打开书页右上角「设置」→「本机画室隔离联调（RC1）」')
console.log('2. 点击「选择安装根」并核对系统原生弹窗，再点「检查只读能力」')
console.log('3. 确认为 local 与 lca.scene/1 后，再显式开启总开关；随时可点「暂停新单」或「关闭总开关」')
console.log(`4. 重启恢复同一本书: pnpm world-visual-04b:book --run ${runId} --mode ${mode}`)

if (checkOnly) {
  console.log('PASS world-visual-04b:book --check-only (ready, isolated data root verified, master switch defaults OFF)')
  process.exit(0)
}

const target = electronLaunchTarget(root, electronPath)
const child = spawn(target.executablePath, target.args, {
  cwd: root,
  env,
  stdio: 'inherit',
})
child.on('exit', code => process.exit(code ?? 0))
