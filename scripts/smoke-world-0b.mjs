// Real Electron and pinned DSH; local scripted endpoint, fixed dates and isolated profiles only.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright'
import electronPath from 'electron'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { electronLaunchTarget, runtimeEnv, initializeTestBook, testDataRoot, whenIdle } from './runtime-env.mjs'

const root = resolve(import.meta.dirname, '..'), sceneId = randomUUID()
const data = join(testDataRoot(root), 'world-0b-' + randomUUID())
const output = resolve(process.argv[2] ?? join(root, 'test-results/world-goals/WB08/native'))
const env = { ...runtimeEnv(root), LCA_DATA_DIR: data, LCA_PROVIDERS_FILE: join(data, 'absent.json'), LCA_CDP_PORT: '0', LCA_MCP_PORT: '0' }
const base = Date.parse('2026-11-10T10:00:00+08:00'), errors = [], checks = []
let instance, page, client
const snapshot = () => page.evaluate(() => window.lca.getSnapshot())
const send = body => page.evaluate(async body => { const state = await window.lca.getSnapshot(); return window.lca.dispatch({ ...body, protocolVersion: 1, epoch: state.epoch, requestId: crypto.randomUUID() }) }, body)
async function until(predicate, label) {
  for (let i = 0; i < 600; i++) { const state = await snapshot(); if (predicate(state)) return state; await new Promise(done => setTimeout(done, 100)) }
  throw new Error(label)
}
const idle = () => until(state => !state.task || ['completed', 'failed', 'cancelled'].includes(state.task.status), 'WORLD_NOT_IDLE')
async function debug(name, args) { const result = await client.callTool({ name, arguments: args }); assert.ok(!result.isError); return JSON.parse(result.content[0].text) }
async function launch() {
  instance = await _electron.launch({ ...electronLaunchTarget(root, electronPath), env }); page = await instance.firstWindow()
  page.on('pageerror', error => errors.push(String(error))); await page.emulateMedia({ reducedMotion: 'reduce' }); await initializeTestBook(page)
  const connection = JSON.parse(await readFile(join(data, 'developer', sceneId, 'debug-connection.json'), 'utf8'))
  client = new Client({ name: 'world-0b-smoke', version: '1.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(connection.url), { requestInit: { headers: { Authorization: 'Bearer ' + connection.token } } }))
}
async function stop() { await client?.close(); client = undefined; await instance?.close(); instance = undefined }
async function chat(text, actions = []) {
  await idle()
  const before = (await snapshot()).task?.id
  await debug('set_fake_model', { script: [...actions.map(args => ({ text: '', delayMs: 0, toolCalls: [{ id: randomUUID(), name: 'life_outing', arguments: JSON.stringify(args) }] })), { text: '合成回执：' + text, toolCalls: [], delayMs: 0 }] })
  assert.equal((await send({ type: 'message.send', text })).status, 'accepted')
  const state = await until(state => state.task?.id !== before && ['completed', 'failed'].includes(state.task?.status), 'WORLD_CHAT_NOT_FINISHED')
  assert.equal(state.task.status, 'completed', text)
  return state
}
const show = async name => page.getByRole('navigation', { name: '书签' }).getByRole('button', { name, exact: true }).click()
const shot = async name => {
  // WebGL wash transitions have their own RAF clock; CSS animation disabling alone cannot settle them.
  await page.waitForFunction(() => !document.querySelector('canvas[data-photo-ready="false"]'))
  await page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' })
}

await mkdir(output, { recursive: true }); await mkdir(join(data, 'developer', sceneId), { recursive: true })
await writeFile(join(data, 'settings.json'), JSON.stringify({ version: 1, developer: true, booth: false, plugins: {}, sceneId }))
await writeFile(join(data, 'developer', sceneId, 'clock.json'), JSON.stringify({ nowMs: base, frozen: true, rate: 1 }))
try {
  await launch()
  assert.equal((await send({ type: 'life.schedule', schedule: 'work' })).status, 'accepted')
  let state = await chat('现在去咖啡馆吧（合成）', [{ action: 'propose', place: 'cafe' }])
  assert.equal(state.life.decisions.at(-1).outcome, 'rescheduled'); assert.equal(state.life.outings.length, 0)
  assert.match(JSON.stringify(await debug('get_context', {})), /rescheduled/)
  await show('日程'); assert.match(await page.locator('.visit-decision').innerText(), /再确认|再商量/); await shot('postponed')
  checks.push('scripted-tool-postponement-with-reason')
  await send({ type: 'life.schedule', schedule: 'rest' })
  const visits = []
  for (let index = 0; index < 8; index++) {
    if (index) {
      await debug('set_clock', { nowMs: base + index * 86400000, frozen: true }); await idle()
      // A developer clock jump alone does not reopen the journal's day. Exercise the actual next-day boot.
      await stop(); await launch()
    }
    const place = index % 2 ? 'coast' : 'bookstore'
    state = await chat('出行邀请 ' + index, [{ action: 'propose', place }, { action: 'depart' }])
    const away = state.life.outings.at(-1)
    assert.equal(away.status, 'away', 'OWN_TOOL_TURN_MUST_NOT_SELF_BLOCK')
    assert.equal(away.visit.events.length, 0); assert.equal(away.visit.details.length, 1)
    if (index === 0) {
      assert.equal(away.visit.details[0].templateId, 'lca.place.bookstore.detail.1')
      assert.equal(state.companion.awayArt?.key, 'bookstore-window-day')
      const scene = page.locator('.away-scene[data-art="bookstore-window-day"]')
      await scene.locator('img.away-art').evaluate(img => img.decode(), undefined, { timeout: 8000 })
      assert.match(await scene.locator('.away-caption').innerText(), /旧书店/)
      assert.equal(await page.locator('.away-note').count(), 0)
      checks.push('bookstore-window-illustration-matches-observed-detail')
      await show('日程'); assert.ok((await page.locator('.visit-observations').innerText()).includes(away.visit.details[0].text))
      assert.ok(!(await page.locator('.sheet-body').innerText()).includes(away.visit.plannedEvent.text)); await shot('bookstore-away')
    }
    await debug('set_clock', { nowMs: away.returnsAtMs, frozen: true })
    state = await until(state => state.life.outings.at(-1)?.status === 'returned', 'WORLD_RETURN_MISSING'); await idle()
    const returned = state.life.outings.at(-1); visits.push(returned)
    assert.equal(returned.visit.events.length, 1)
    assert.equal(state.life.items.filter(item => item.outingId === returned.id).length, returned.item ? 1 : 0)
  }
  state = await snapshot()
  assert.ok(state.life.items.length > 0); assert.ok(state.life.items.length < 8)
  assert.equal(new Set(state.life.items.map(item => item.id)).size, state.life.items.length)
  for (const place of ['lca.place.bookstore', 'lca.place.coast']) {
    const same = visits.filter(visit => visit.place === place)
    for (let i = 1; i < same.length; i++) assert.notEqual(same[i].visit.details[0].templateId, same[i - 1].visit.details[0].templateId)
  }
  await show('日程'); await shot('returned-facts')
  await show('礼物')
  for (const item of state.life.items) {
    const row = page.locator(`[data-souvenir-id="${item.id}"]`)
    assert.ok((await row.innerText()).includes(item.instance.name)); assert.ok((await row.innerText()).includes(item.instance.appearance))
  }
  await shot('souvenir-instances')
  const onSill = state.life.items.findLast(item => item.display === 'desk' && item.kind === 'lca.place.coast.shell')
  if (onSill) {
    await page.locator('.sill-item').last().click(); assert.ok((await page.locator('.sill-note').innerText()).includes(onSill.instance.appearance)); await shot('souvenir-note'); await page.keyboard.press('Escape')
  }
  checks.push('eight-visits-two-pools-no-item-and-instance-facts', 'actual-book-and-shelf-rendering')
  await chat('核对已经发生的小事（合成）')
  const context = JSON.stringify(await debug('get_context', {}))
  assert.ok(context.includes(visits.at(-1).visit.events[0].text)); assert.ok(context.includes(state.life.items.at(-1).instance.appearance))
  assert.ok(!context.includes('plannedEvent')); assert.ok(!context.includes('detailCooldownFallback'))
  checks.push('actual-model-request-has-observed-facts-only')
  const savedFacts = JSON.stringify({ outings: state.life.outings, items: state.life.items })
  const targetState = await chat('WORLD_WITHDRAW_THIS')
  const target = targetState.messages.findLast(message => message.role === 'user' && message.text === 'WORLD_WITHDRAW_THIS')
  await send({ type: 'recontinue.preview', sessionId: targetState.scope.sessionId, messageId: target.id, revision: targetState.recontinue.revision })
  const preview = await until(state => ['ready', 'failed'].includes(state.recontinue?.phase), 'WORLD_RECONTINUE_PREVIEW')
  assert.equal(preview.recontinue.phase, 'ready', preview.recontinue.error)
  await send({ type: 'recontinue.commit', previewId: preview.recontinue.preview.id })
  await until(state => state.recontinue?.phase === 'complete', 'WORLD_RECONTINUE_COMMIT')
  await stop(); await launch(); state = await snapshot()
  assert.equal(JSON.stringify({ outings: state.life.outings, items: state.life.items }), savedFacts)
  assert.ok(!state.messages.some(message => message.text === 'WORLD_WITHDRAW_THIS'))
  checks.push('native-recontinue-and-restart-retain-visits')
  const save = join(data, 'world-0b.lca-save')
  await instance.evaluate(({ dialog }, file) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: file }) }, save)
  assert.equal((await whenIdle(send, { type: 'backup.export' })).status, 'accepted'); await until(state => state.backup?.status === 'exported', 'WORLD_EXPORT')
  await debug('set_clock', { nowMs: base + 30 * 86400000, frozen: true }); await idle()
  await instance.evaluate(({ dialog, app }, file) => { app.relaunch = () => {}; dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }) }, save)
  assert.equal((await whenIdle(send, { type: 'backup.import' })).status, 'accepted')
  const staged = await until(state => state.backup?.status === 'awaiting-confirmation', 'WORLD_IMPORT')
  await client.close(); client = undefined
  const closed = instance.waitForEvent('close'); await send({ type: 'backup.restore', restoreId: staged.backup.restoreId }); await closed; instance = undefined
  await launch(); state = await snapshot()
  assert.equal(JSON.stringify({ outings: state.life.outings, items: state.life.items }), savedFacts)
  assert.equal(state.life.locationId, 'room'); checks.push('nonempty-private-save-and-restored-gap')
  // A place without an adopted illustration still needs the empty-room note.
  await debug('set_clock', { nowMs: base + 31 * 86400000, frozen: true }); await idle()
  await stop(); await launch()
  const rooftop = await chat('去天台看看（合成）', [{ action: 'propose', place: 'rooftop' }, { action: 'depart' }])
  assert.equal(rooftop.life.locationId, 'lca.place.rooftop')
  assert.equal(rooftop.companion.awayArt, null)
  await page.locator('.away-note').waitFor({ timeout: 5000 })
  assert.match(await page.locator('.away-note').innerText(), /天台/)
  assert.equal(await page.locator('.away-scene').count(), 0)
  checks.push('rooftop-without-an-illustration-still-shows-destination')
  assert.deepEqual(errors, [])
  await writeFile(join(output, 'report.json'), JSON.stringify({ ok: true, data, checks, visits: visits.length, items: state.life.items.length, realProvider: false, installedPackage: false, errors }, null, 2))
  console.log(JSON.stringify({ ok: true, output, checks }))
} catch (error) {
  if (page) await writeFile(join(output, 'failed-state.json'), JSON.stringify(await snapshot().catch(() => null), null, 2))
  await writeFile(join(output, 'report.json'), JSON.stringify({ ok: false, data, checks, error: String(error), errors }, null, 2))
  throw error
} finally { await stop() }
