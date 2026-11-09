// Actual book/preload/main/DSH with two local packages; no external services or real providers.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright'
import electronPath from 'electron'
import { testDataRoot, runtimeEnv, electronLaunchTarget, initializeTestBook } from './runtime-env.mjs'
import { extensionPortsPackage } from './fixtures/extension-ports-package.mjs'

const repo = resolve(import.meta.dirname, '..'), id = randomUUID(), scene = randomUUID()
const data = join(testDataRoot(repo), 'ports-' + id), profile = join(data, 'developer', scene), user = join(data, 'user'), home = join(profile, 'dsh-home')
const pictures = join(repo, 'test-results', 'extension-ports-ui-' + id), names = ['synthetic-ui-alpha', 'synthetic-ui-beta']
const env = { ...runtimeEnv(repo), LCA_DATA_DIR: data, LCA_PROVIDERS_FILE: join(data, 'absent.json'), LCA_CDP_PORT: '0', LCA_MCP_PORT: '0',
  USERPROFILE: user, APPDATA: join(user, 'AppData/Roaming'), LOCALAPPDATA: join(user, 'AppData/Local') }
const checks = []
let instance, page, center
const snapshot = () => page.evaluate(() => window.lca.getSnapshot())
const until = async (check, label) => { for (let i = 0; i < 400; i++) { if (await check(await snapshot())) return; await new Promise(done => setTimeout(done, 100)) } throw new Error(label) }
const settle = () => until(s => s.extensions.operations.at(-1)?.outcome !== 'pending' && s.extensions.status === 'ready', 'operation not settled')
const allow = () => center.locator('[data-kind="approval"]').getByRole('button', { name: '本次允许', exact: true }).click()
const record = label => { checks.push(label); console.log(label) }
const command = async (name, value) => {
  const id = randomUUID(), now = (await snapshot()).clock.nowMs
  await writeFile(join(home, name + '-control.json'), JSON.stringify({ id, now, expires: now + 600000, ...value }))
  await until(() => { const file = join(home, name + '-receipts.jsonl'); return existsSync(file) && readFileSync(file, 'utf8').split('\n').filter(Boolean).some(line => { const row = JSON.parse(line); if (row.id !== id) return false; assert.equal(row.reply?.ok, true, line); return true }) }, 'package did not answer')
}
try {
  for (const directory of [pictures, profile, user, env.APPDATA, env.LOCALAPPDATA, join(user, 'Documents'), join(user, 'Desktop'), join(user, 'Downloads'), join(home, 'profiles/lca')]) await mkdir(directory, { recursive: true })
  await writeFile(join(data, 'settings.json'), JSON.stringify({ version: 1, developer: true, booth: false, plugins: {}, sceneId: scene }))
  await writeFile(join(home, 'profiles/lca/.npmrc'), 'registry=http://127.0.0.1:9/\nfetch-retries=0\nmanage-package-manager-versions=false\n')
  const llmVersion = JSON.parse(await readFile(join(repo, 'dsh/runtime/node_modules/@deepseek-ai/dsh-llm/package.json'), 'utf8')).version
  const sources = names.map(name => extensionPortsPackage(data, name, llmVersion))
  instance = await _electron.launch({ ...electronLaunchTarget(repo, electronPath), env, timeout: 30000 })
  instance.process().stderr?.on('data', chunk => appendFileSync(join(pictures, 'stderr.txt'), chunk))
  instance.process().stdout?.on('data', chunk => appendFileSync(join(pictures, 'stdout.txt'), chunk))
  page = await instance.firstWindow(); await initializeTestBook(page)
  await page.locator('.bookmarks').getByRole('button', { name: '插件', exact: true }).click()
  center = page.getByRole('region', { name: '插件', exact: true }); await center.waitFor()
  await until(s => s.extensions.status === 'ready', 'runtime unavailable')
  for (const [index, source] of sources.entries()) {
    await instance.evaluate(({ dialog }, source) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [source] }) }, source)
    await center.getByRole('button', { name: '添加 DSH 扩展', exact: true }).click()
    await center.getByRole('button', { name: '申请安装', exact: true }).click(); await allow(); await settle()
    assert.equal((await snapshot()).extensions.operations.at(-1).outcome, 'succeeded')
    const row = center.locator(`[data-extension-id="${names[index]}"]`); await row.locator('summary').first().click()
    await row.getByRole('button', { name: '启用', exact: true }).click(); await allow(); await settle()
  }
  await center.getByRole('button', { name: '重启扩展运行时', exact: true }).click(); await allow(); await settle()
  const active = (await snapshot()).extensions.items
  assert.ok(names.every(id => active.find(item => item.id === id)?.bridge?.phase === 'active'))
  record('two-packages-installed-and-active-through-book')
  for (const name of names) { await command(name, { kind: 'event', origin: name === names[1] ? 'snapshot' : 'change' }); await command(name, { kind: 'original' }) }
  const hidden = await snapshot(); assert.equal(hidden.extensionPorts.events.length, 2)
  assert.ok(hidden.extensionPorts.events.every(row => row.bookStatus === 'queued')); record('queued-events-are-not-presented-while-another-sheet-is-open')
  await page.locator('.bookmarks').getByRole('button', { name: '日程', exact: true }).click()
  const updates = page.getByRole('region', { name: '扩展动态', exact: true }); await updates.waitFor()
  await until(s => s.extensionPorts.events.every(row => row.bookStatus === 'presented'), 'visible event not acknowledged')
  assert.ok((await updates.textContent()).includes('已有记录')); await updates.screenshot({ path: join(pictures, 'presented.png') }); record('visible-book-cards-acknowledge-presentation-and-label-historical-snapshot')
  await updates.getByRole('button', { name: '查看原文', exact: true }).first().click()
  const original = page.getByRole('region', { name: '资料原文', exact: true }); await original.waitFor()
  assert.ok((await original.textContent()).includes('SYNTHETIC PRIVATE ORIGINAL'))
  assert.ok(!JSON.stringify(await snapshot()).includes('SYNTHETIC PRIVATE ORIGINAL'))
  const ledger = await readFile(join(profile, 'extension-ports/events.jsonl'), 'utf8')
  assert.ok(!ledger.includes('original-input')); assert.ok(!ledger.includes('SYNTHETIC PRIVATE ORIGINAL'))
  await original.screenshot({ path: join(pictures, 'original.png') }); record('user-opens-original-without-model-input-or-snapshot-leak')
  for (const name of names) await command(name, { kind: 'retire' })
  await until(s => s.extensionPorts.originals.every(row => !row.available), 'retirement not projected')
  await original.waitFor({ state: 'hidden' }); assert.ok(await updates.getByRole('button', { name: '查看原文', exact: true }).first().isDisabled()); record('retired-source-removes-visible-original-and-read-action')
  await writeFile(join(pictures, 'evidence.json'), JSON.stringify({ checks, data, syntheticOnly: true, realModelRequests: 0, externalServiceRequests: 0 }, null, 2))
  console.log(JSON.stringify({ checks: checks.length, evidence: join(pictures, 'evidence.json') }))
} catch (error) {
  if (page && !page.isClosed()) { await writeFile(join(pictures, 'failure.json'), JSON.stringify({ error: String(error), snapshot: await snapshot() }, null, 2)); await page.screenshot({ path: join(pictures, 'failure.png') }) }
  throw error
} finally { await instance?.close() }
