import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { appendFile, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { _electron } from 'playwright'
import electronPath from 'electron'
import { testDataRoot, runtimeEnv, initializeTestBook, electronLaunchTarget } from './runtime-env.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const data = join(testDataRoot(root), `student-hub-candidates-${randomUUID()}`)
const hub = join(testDataRoot(root), `student-hub-fixture-${randomUUID()}`)
const pluginSource = join(hub, 'plugin')
const attempts = join(hub, 'attempts.log')
const dbPath = join(hub, 'var', 'student_hub.sqlite3')
const env = { ...runtimeEnv(root), LCA_DATA_DIR: data, LCA_PROVIDERS_FILE: join(data, 'absent-test-providers.json'),
  LCA_MCP_PORT: '0', LCA_CDP_PORT: '0', LCA_STUDENT_HUB_ROOT: hub, LCA_STUDENT_HUB_DB: dbPath }
let instance
let page

async function waitFor(test, message) {
  for (let i = 0; i < 120; i++) {
    if (await test()) return
    await new Promise((done) => setTimeout(done, 100))
  }
  throw new Error(message)
}

try {
  await mkdir(join(hub, 'config'), { recursive: true })
  await mkdir(join(hub, 'var'), { recursive: true })
  // Instrument a disposable copy only. A dead helper or an empty database must
  // not pass as proof that the host rejected a real v1 ingestion attempt.
  await cp(join(root, 'plugin-packages', 'student-hub-candidates'), pluginSource, { recursive: true })
  await writeFile(attempts, '')
  await appendFile(join(pluginSource, 'index.cjs'), `
const originalActivate = module.exports.activate
module.exports.activate = context => originalActivate({
  ...context, nowMs: () => Date.parse('2026-12-01T09:00:00+08:00'),
  ingestCandidates(seeds) {
    context.ingestCandidates(seeds)
    const valid = seeds.length === 1 && seeds[0].kind === 'deadline' &&
      seeds[0].sourceLabel === 'Student Hub · Course A' && seeds[0].excerpt.includes('PRIVATE_STUDENT_HUB_EXCERPT')
    require('node:fs').appendFileSync(require('node:path').join(process.env.LCA_STUDENT_HUB_ROOT, 'attempts.log'), valid ? '1' : '0')
  }
})
`)
  await writeFile(join(hub, 'config', 'sources.toml'), '[database]\npath = "var/student_hub.sqlite3"\n')
  const db = new Database(dbPath)
  db.exec(`CREATE TABLE items (id TEXT PRIMARY KEY, item_type TEXT NOT NULL, title TEXT NOT NULL, course TEXT, status TEXT NOT NULL,
    deadline_at TEXT, event_start TEXT, event_end TEXT, calendar_role TEXT, source_summary TEXT, created_at TEXT NOT NULL);
    CREATE TABLE item_evidence (item_id TEXT NOT NULL, artifact_id INTEGER NOT NULL);
    CREATE TABLE raw_artifacts (id INTEGER PRIMARY KEY, subject TEXT, payload_json TEXT NOT NULL);`)
  // The retired helper uses the local Python pipe encoding, which may be GBK on Windows.
  db.prepare('INSERT INTO items VALUES (?,?,?,?,?,?,?,?,?,?,?)').run('item_fixture', 'deadline', 'Legacy assignment', 'Course A', 'confirmed',
    '2027-01-05T23:00:00+08:00', null, null, null, 'PRIVATE_STUDENT_HUB_EXCERPT', '2026-10-18T00:00:00+08:00')
  db.close()

  instance = await _electron.launch({ ...electronLaunchTarget(root, electronPath), env })
  page = await instance.firstWindow()
  await initializeTestBook(page)
  await page.locator('[data-mode][data-pose]').waitFor()
  const snapshot = () => page.evaluate(() => window.lca.getSnapshot())

  await page.locator('.bookmarks').getByRole('button', { name: '插件', exact: true }).click()
  const center = page.getByRole('region', { name: '插件', exact: true })
  await center.getByRole('heading', { name: '插件', exact: true }).waitFor()
  await center.getByRole('button', { name: '+ 添加插件', exact: true }).click()
  await center.getByRole('menuitem', { name: '安装本地插件', exact: true }).click()
  const dialog = center.getByRole('dialog', { name: '添加插件', exact: true })
  await dialog.getByLabel('安装本地插件', { exact: true }).fill(pluginSource)
  await dialog.getByRole('button', { name: '安装', exact: true }).click()

  const row = center.locator('.plugin-row[data-plugin-id="student-hub-candidates"]')
  await row.waitFor()
  await row.getByRole('switch').click()
  const approval = row.getByRole('alertdialog', { name: '确认并启用', exact: true })
  await approval.waitFor()
  await approval.getByRole('button', { name: '确认并启用', exact: true }).click()
  await waitFor(async () => (await row.getByRole('switch').getAttribute('aria-checked')) === 'true', 'CANDIDATE_PLUGIN_NOT_ENABLED')

  async function verifyRetired(count) {
    await waitFor(async () => (await readFile(attempts, 'utf8')).length >= count, 'LEGACY_ACTIVATION_MISSING')
    assert.equal(await readFile(attempts, 'utf8'), '1'.repeat(count))
    const state = await snapshot()
    assert.equal(state.candidates.length, 0, 'RETIRED_CANDIDATE_WRITTEN')
    assert.equal(state.deliveries.length, 0)
    assert.ok(!JSON.stringify(state).includes('PRIVATE_STUDENT_HUB_EXCERPT'), 'EXCERPT_LEAKED_TO_SNAPSHOT')
    await page.locator('.bookmarks').getByRole('button', { name: /^对话/ }).click()
    assert.equal(await page.locator('.card-candidate').count(), 0)
  }
  await verifyRetired(1)

  await instance.close()
  instance = await _electron.launch({ ...electronLaunchTarget(root, electronPath), env })
  page = await instance.firstWindow()
  await initializeTestBook(page)
  await page.locator('[data-mode][data-pose]').waitFor()
  await verifyRetired(2)

  console.log(JSON.stringify({ ok: true, probe: 'student-hub-candidates', pluginInstalled: true, ingestionAttempts: 2,
    candidateCount: 0, snapshotExcludesExcerpt: true, retiredAfterRestart: true, syntheticStudentHub: true }))
} finally {
  await instance?.close().catch(() => {})
  for (const path of [data, hub]) {
    if (path.startsWith(join(testDataRoot(root), path.includes('student-hub-fixture-') ? 'student-hub-fixture-' : 'student-hub-candidates-'))) {
      await rm(path, { recursive: true, force: true }).catch(() => {})
    }
  }
}
