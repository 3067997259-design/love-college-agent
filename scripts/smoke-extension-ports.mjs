// Actual book/preload/main/DSH with two local packages; no external services or real providers.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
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
const send = body => page.evaluate(async body => { const state = await window.lca.getSnapshot(); return window.lca.dispatch({ protocolVersion: 1, epoch: state.epoch, requestId: crypto.randomUUID(), ...body }) }, body)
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
  const ownerHash = createHash('sha256').update(JSON.stringify(['local-user', 'default-character'])).digest('hex')
  const ledger = await readFile(join(profile, 'extension-ports', ownerHash, 'events.jsonl'), 'utf8')
  assert.ok(!ledger.includes('original-input')); assert.ok(!ledger.includes('SYNTHETIC PRIVATE ORIGINAL'))
  await original.screenshot({ path: join(pictures, 'original.png') }); record('user-opens-original-without-model-input-or-snapshot-leak')
  await original.getByRole('button', { name: '收起原文', exact: true }).click()
  // Each package delivers its event in a separate autonomous turn. A new
  // conversation while a choice is in flight intentionally invalidates the
  // reply. Finish both deliveries before testing deliberate receipt loss.
  await until(s => s.extensionPorts.events.length === names.length &&
    s.extensionPorts.events.every(row => row.modelStatus === 'input-succeeded') &&
    s.task?.status === 'completed', 'event delivery did not finish')
  record('both-event-inputs-completed-before-choice')
  await page.locator('.bookmarks').getByRole('button', { name: '插件', exact: true }).click()
  for (const [index, name] of names.entries()) await command(name, { kind: 'decision', loseReply: index === 1 })
  const unshown = await snapshot()
  const unshownAck = await send({ type: 'extension.decision.choose', viewToken: unshown.extensionPorts.decisions[0].viewToken, optionKey: 'accept' })
  assert.equal(unshownAck.status, 'rejected'); record('unseen-decision-cannot-be-chosen-through-book-command')
  await page.locator('.bookmarks').getByRole('button', { name: '日程', exact: true }).click()
  for (const [index, name] of names.entries()) {
    const card = page.locator('[data-decision-id="' + name + '-decision"]')
    await card.getByRole('status').scrollIntoViewIfNeeded(); await card.getByRole('button', { name: '接受安排', exact: true }).click()
    await until(s => s.extensionPorts.decisions.find(row => row.decision.id === name + '-decision')?.state === (index ? 'unavailable' : 'settled'), 'choice did not settle')
    if (index) {
      assert.equal((await snapshot()).extensionPorts.decisions.find(row => row.decision.id === name + '-decision').operation.outcome, 'outcome_unknown')
      await card.screenshot({ path: join(pictures, 'unknown-decision.png') })
      await card.getByRole('button', { name: '核对原操作', exact: true }).click()
      await until(s => s.extensionPorts.decisions.find(row => row.decision.id === name + '-decision')?.operation?.outcome === 'committed', 'operation read did not settle')
    }
    const writes = readFileSync(join(home, name + '-backend-operations.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
    assert.equal(writes.length, 1)
    assert.deepEqual((await snapshot()).extensionPorts.decisions.find(row => row.decision.id === name + '-decision').operation, writes[0])
  }
  record('visible-choice-and-unknown-result-reconciliation-use-one-backend-write-per-package')
  await updates.getByRole('button', { name: '查看原文', exact: true }).first().click(); await original.waitFor()
  await command(names[1], { kind: 'retire' })
  await until(s => s.extensionPorts.originals.find(row => row.original.id === names[1] + '-original')?.available === false, 'retirement not projected')
  await original.waitFor({ state: 'hidden' }); assert.ok(await updates.getByRole('button', { name: '查看原文', exact: true }).first().isDisabled()); record('retired-source-removes-visible-original-and-read-action')
  const fullTitle = '课程计划：完整保留讨论、资料核对和后续说明；'.repeat(30)
  const item = (id, title, category, label, fields) => ({ id, version: 1, title, category, status: { label, tone: 'neutral' }, fields: fields.map(([label, value]) => ({ label, value })), originalIds: [] })
  await command(names[0], { kind: 'records', complete: false, health: 'partial', items: [
    item('long-task', fullTitle, '任务', '进行中', [['截止', '未提供日期'], ['估时', '未知']]),
    item('date-event', '只给日期的活动', '活动', '已取消', [['开始', '2030-01-02（仅日期）'], ['时区', 'Asia/Shanghai']]),
    item('plan-gap', '尚未排下的工作', '计划缺口', '待澄清', [['还需', '55 分钟'], ['原因', '可用时间不足']]),
    item('source-health', '合成来源', '来源健康', '读取失败', [['最后成功', '2030-01-01T00:00:00Z'], ['失败类别', 'source_unavailable']]),
  ] })
  const records = page.locator('[data-collection-id="' + names[0] + '-records"]')
  assert.equal(await records.locator('[data-record-id="long-task"] h3').textContent(), fullTitle)
  assert.ok((await records.textContent()).includes('尚未读完')); assert.ok((await records.textContent()).includes('已取消'))
  assert.ok((await records.textContent()).includes('55 分钟')); assert.ok((await records.textContent()).includes('仅日期'))
  assert.equal(await records.getByRole('button').count(), 0)
  await records.screenshot({ path: join(pictures, 'records-partial.png') })
  await command(names[0], { kind: 'records', health: 'failed' })
  assert.ok((await records.textContent()).includes('本次读取失败，保留上次记录'))
  assert.equal(await records.locator('[data-record-id="long-task"] h3').textContent(), fullTitle)
  assert.equal(await records.locator('[data-record-id]').count(), 4)
  record('book-keeps-full-metadata-date-only-cancellation-gaps-and-partial-history-after-failed-refresh')
  await command(names[0], { kind: 'schedule', title: fullTitle })
  const schedule = page.locator('[data-schedule-id="' + names[0] + '-block"]')
  assert.equal(await schedule.locator('strong').textContent(), fullTitle)
  await schedule.getByRole('button', { name: '为此排一次专注', exact: true }).click()
  await until(s => s.pomodoro.proposal?.external?.title === fullTitle, 'focus source missing')
  const draft = (await snapshot()).pomodoro.proposal
  assert.equal((await snapshot()).pomodoro.phase, 'idle'); assert.equal((await send({ type: 'pomodoro.start', planId: draft.id })).status, 'rejected')
  await page.locator('.bookmarks').getByRole('button', { name: /^对话/ }).click()
  const planCard = page.locator('.card-plan[data-status="proposed"]'); await planCard.waitFor()
  assert.ok((await planCard.textContent()).includes(fullTitle)); await planCard.screenshot({ path: join(pictures, 'linked-focus.png') })
  await planCard.getByRole('button', { name: '就这么排', exact: true }).click()
  assert.equal((await snapshot()).pomodoro.plan.external.title, fullTitle)
  // The independently confirmed local timer survives disconnect; completing it does not write the backend.
  await page.locator('.bookmarks').getByRole('button', { name: '插件', exact: true }).click()
  const sourceRow = center.locator('[data-extension-id="' + names[0] + '"]'); if (!(await sourceRow.getByRole('button', { name: '停用', exact: true }).isVisible())) await sourceRow.locator('summary').first().click()
  await sourceRow.getByRole('button', { name: '停用', exact: true }).click(); await allow(); await settle()
  assert.equal((await send({ type: 'developer.clock', frozen: true })).status, 'accepted')
  assert.equal((await send({ type: 'pomodoro.start', planId: draft.id })).status, 'accepted')
  assert.equal((await send({ type: 'developer.clock', nowMs: (await snapshot()).clock.nowMs + 25 * 60000 })).status, 'accepted')
  assert.equal((await snapshot()).pomodoro.phase, 'short-break')
  assert.equal(readFileSync(join(home, names[0] + '-backend-operations.jsonl'), 'utf8').trim().split('\n').length, 1)
  assert.equal((await snapshot()).extensionPorts.schedules[0].snapshot.items[0].state, 'confirmed')
  record('full-source-title-confirmed-local-timer-survives-disable-and-does-not-complete-source-task')
  await writeFile(join(pictures, 'evidence.json'), JSON.stringify({ checks, data, syntheticOnly: true, realModelRequests: 0, externalServiceRequests: 0 }, null, 2))
  console.log(JSON.stringify({ checks: checks.length, evidence: join(pictures, 'evidence.json') }))
} catch (error) {
  if (page && !page.isClosed()) { await writeFile(join(pictures, 'failure.json'), JSON.stringify({ error: String(error), snapshot: await snapshot() }, null, 2)); await page.screenshot({ path: join(pictures, 'failure.png') }) }
  throw error
} finally { await instance?.close() }
