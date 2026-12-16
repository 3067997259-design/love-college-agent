import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright'
import electronPath from 'electron'
import { createServer as createViteServer } from 'vite'
import { runtimeEnv, testDataRoot, initializeTestBook, electronLaunchTarget, openSettings } from './runtime-env.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const data = join(testDataRoot(root), 'routing-smoke-' + randomUUID())
const calls = []; const mainDiagnostics = []; let denyPrivacy = false; let holdOrganization = false; let releaseOrganization
// Her conversation runs on DSH: LCA tools carry the lca_ prefix, your words are the last text block of their message
// (LCA's references come first), and DSH adds its own reminders and runtime context as user messages.
const partsOf = (content) => typeof content === 'string' ? [content] : (content ?? []).map((part) => part?.text ?? '')
const textOf = (content) => partsOf(content).join('')
const dshContext = (message) => /^(?:<system-reminder>|Current runtime context)/.test(textOf(message.content))
// LCA's references come first in a turn's opening message, then a blank line, then your words (some protocols join
// a message's text blocks into one string).
const wordsOf = (content) => { const text = textOf(content); return /^(?:\{|\[LCA references)/.test(text) && text.includes('\n\n') ? text.slice(text.indexOf('\n\n') + 2) : text }
const referenceOf = (content) => { const text = textOf(content); return text.startsWith('{') ? text.slice(0, text.includes('\n\n') ? text.indexOf('\n\n') : undefined) : '' }
// Ordinary mail still supports review. A v1 campus record must stay historical
// even with a valid evidence reference. The v2 service has its own facade gate.
async function seedMail() {
  const vite = await createViteServer({ configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true, watch: null, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true, include: [] } })
  try {
    const { systemClock } = await vite.ssrLoadModule('/src/main/clock/index.ts')
    const { openJournal } = await vite.ssrLoadModule('/src/main/journal/file.ts')
    const { digest, mailContentHash, openEvidenceVault } = await vite.ssrLoadModule('/src/main/mail/evidence-vault.ts')
    const owner = { userId: 'local-user', characterId: 'default-character' }
    const journal = openJournal(data, owner, systemClock)
    const vault = openEvidenceVault(data, owner)
    try {
      const at = systemClock.nowMs()
      for (let i = 0; i < 5; i++) {
        const legacy = i === 4, title = legacy ? '旧校园记录' : i === 3 ? '活动报名' : '待忽略邮件' + i
        const id = (legacy ? 'sh:' : 'c:') + digest(title), sourceKey = digest('source-' + i)
        const mail = { uidValidity: '1', uid: i + 1, senderName: '合成来源', senderAddress: 'fixture@example.invalid',
          subject: title, body: legacy ? 'UNIFIED_SOURCE_ONLY' : i === 3 ? 'CONFIRM_SOURCE_ONLY' : 'IGNORED_MAIL_SOURCE_' + i,
          sentAtMs: at, receivedAtMs: at }
        const evidenceRef = vault.put(sourceKey, mail, [])
        journal.append({ type: 'campus/proposed', calendarUid: randomUUID(), candidate: {
          id, revision: 1, source: 'fake', createdAtMs: at, kind: 'deadline', title, status: 'candidate', evidenceRef,
          deadlineIso: '2030-01-05T23:00:00+08:00', plannedCompletionIso: null, sourceLabel: '测试课程' } })
        journal.append({ type: 'mail/processed', candidateId: id, sharedWithMain: i !== 3, sourceKey,
          contentHash: mailContentHash(mail), evidenceRef, result: 'candidate' })
      }
    } finally { vault.close(); journal.close() }
  } finally { await vite.close() }
}
const server = createServer((request, response) => { void (async () => {
  let text = ''; for await (const chunk of request) text += chunk
  const body = JSON.parse(text); calls.push(body)
  if (denyPrivacy && body.model === 'synthetic-privacy') { response.writeHead(401).end(); return }
  const prompt = textOf(body.messages[0].content)
  const toolName = (name) => body.tools?.some((tool) => (tool.function?.name ?? tool.name) === 'lca_' + name) ? 'lca_' + name : name
  const actualUser = body.messages.findLastIndex((message) => message.role === 'user' && !dshContext(message) && !wordsOf(message.content).startsWith('{'))
  const latestText = actualUser >= 0 ? wordsOf(body.messages[actualUser].content) : ''
  const hasTool = body.messages.slice(actualUser + 1).some((message) => message.role === 'tool')
  // D2: originals are never attached on their own; she reads the newest file she may read with read_uploaded_file.
  const readNewest = () => {
    const state = body.messages.map((message) => { try { return JSON.parse(referenceOf(message.content) || textOf(message.content)) } catch { return {} } }).findLast((message) => message.files)
    const file = state?.files.find((file) => file.readableByMain)
    return file ? { name: toolName('read_uploaded_file'), arguments: JSON.stringify({ documentId: file.documentId }) } : undefined
  }
  let nextTool
  if (body.tools?.length && !hasTool && /切换后|重启后|请按刚导入/.test(latestText)) nextTool = readNewest()
  if (nextTool) { response.writeHead(200, { 'Content-Type': 'text/event-stream' }).end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call-' + randomUUID(), type: 'function', function: nextTool }] }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n'); return }
  if (holdOrganization && prompt.includes('Organize the provided document')) await new Promise((resolve) => { releaseOrganization = resolve })
  const readIndex = body.messages.findLastIndex((message) => wordsOf(message.content) === '立即读这份刚上传的文件。')
  const readTools = readIndex >= 0 ? body.messages.slice(readIndex + 1).filter((message) => message.role === 'tool').length : 0
  if (body.tools?.length && readIndex >= 0 && readTools === 0) {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' }).end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'ignored-mail-read', type: 'function', function: { name: toolName('get_campus_items'), arguments: '{}' } }] }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n'); return
  }
  // Then the file itself, while it is still being organized.
  const immediateRead = body.tools?.length && readIndex >= 0 && readTools === 1 ? readNewest() : undefined
  if (immediateRead) { response.writeHead(200, { 'Content-Type': 'text/event-stream' }).end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'immediate-file-read', type: 'function', function: immediateRead }] }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n'); return }
  const output = prompt.includes('Organize the provided document') ? JSON.stringify({ markdown: '# 已整理\n\n合成资料产物。', deadline: null })
    : prompt.includes('sourceId,quote,kind') ? JSON.stringify({ items: [] }) : '合成回复已收到。'
  response.writeHead(200, { 'Content-Type': 'text/event-stream' }).end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: output }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n')
})().catch(() => { response.writeHead(500).end() }) })
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const env = { ...runtimeEnv(root), LCA_DATA_DIR: data, LCA_PROVIDERS_FILE: join(data, 'absent.json'), LCA_MCP_CONFIG: join(data, 'absent-mcp.json'), LCA_MCP_PORT: '0', LCA_CDP_PORT: '0' }
let instance; let page
const snapshot = () => page.evaluate(() => window.lca.getSnapshot())
const send = (body) => page.evaluate(async (body) => { const s = await window.lca.getSnapshot(); return window.lca.dispatch({ ...body, epoch: s.epoch, protocolVersion: 1, requestId: crypto.randomUUID() }) }, body)
const waitFor = async (check, label) => { for (let i = 0; i < 200; i++) { if (await check(await snapshot())) return; await new Promise((done) => setTimeout(done, 100)) } throw new Error(label) }
async function launch() {
  instance = await _electron.launch({ ...electronLaunchTarget(root, electronPath), env })
  instance.process().stderr?.on('data', (chunk) => mainDiagnostics.push(...(chunk.toString().match(/DSH_SESSION_FAILED[^\r\n]*/g) ?? [])))
  page = await instance.firstWindow(); page.setDefaultTimeout(15000); await initializeTestBook(page)
}
async function configure(slot) {
  assert.equal((await send({ type: 'models.provider.save', slot, baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'synthetic-' + slot, apiKey: 'synthetic-routing-secret' })).status, 'accepted')
  await waitFor((s) => s.modelSettings.status === 'saved' && s.modelSettings.configuredSlots.includes(slot), 'CONFIG_NOT_APPLIED')
}
async function chat(text) {
  const previous = (await snapshot()).task?.id
  assert.equal((await send({ type: 'message.send', text, address: (await snapshot()).writer.address })).status, 'accepted')
  let approvedRead = false
  await waitFor(async (s) => {
    // P2 gates the second LCA tool after mail-derived results. Drive that real approval in this synthetic fixture.
    if (text === '立即读这份刚上传的文件。' && s.question?.status === 'queued') await send({ type: 'mode.set', mode: 'rest' })
    if (text === '立即读这份刚上传的文件。' && !approvedRead && s.question?.status === 'waiting' && s.question.kind === 'approval') {
      assert.ok(s.question.question.includes('读过邮件原文')); assert.ok(s.question.choices.includes('允许这一次'))
      approvedRead = true
      assert.equal((await send({ type: 'question.answer', questionId: s.question.id, answer: '允许这一次' })).status, 'accepted')
      await send({ type: 'mode.set', mode: 'quiet' })
    }
    return s.task?.id !== previous && s.task?.status === 'completed'
  }, 'CHAT_FAILED')
  if (text === '立即读这份刚上传的文件。') assert.ok(approvedRead, 'READ_AFTER_MAIL_NOT_APPROVED')
  return calls.filter((call) => call.tools?.length).at(-1)
}
async function file(name, content, status = 'ready') {
  const path = join(data, name + '.txt'); await writeFile(path, content)
  await page.getByLabel('选择资料文件', { exact: true }).setInputFiles(path)
  await waitFor((s) => s.documents.jobs.at(-1)?.status === status, 'DOCUMENT_' + status.toUpperCase())
}
try {
  await mkdir(data, { recursive: true })
  await seedMail()
  await launch()
  assert.deepEqual((await snapshot()).modelSettings.routing, { background: 'follow-main', privacy: 'follow-main', work: 'follow-main' })
  await configure('chat'); assert.equal((await snapshot()).modelSettings.restartRequired, false)
  await send({ type: 'mode.set', mode: 'quiet' })
  await chat('第一次配置后立即聊天。')
  const { candidates } = await snapshot()
  assert.equal(candidates.length, 5)
  const legacy = candidates.find(c => c.title === '旧校园记录')
  assert.equal(legacy.readOnly, true)
  for (const type of ['candidate.ignore', 'candidate.confirm']) {
    assert.equal((await send({ type, candidateId: legacy.id, expectedRevision: legacy.revision })).error?.code, 'unavailable')
  }
  const ignored = candidates.filter(c => c.title.startsWith('待忽略邮件'))
  assert.equal(ignored.length, 3)
  for (const candidate of ignored) assert.equal((await send({ type: 'candidate.ignore', candidateId: candidate.id, expectedRevision: candidate.revision })).status, 'accepted')
  const proposed = candidates.find(c => c.title === '活动报名')
  assert.equal((await send({ type: 'candidate.confirm', candidateId: proposed.id, expectedRevision: proposed.revision })).status, 'accepted')
  assert.equal((await send({ type: 'campus.export' })).status, 'accepted')
  await waitFor(s => s.deliveries.filter(d => d.status === 'ready').length === 2, 'MAIL_DELIVERY_MISSING')
  assert.equal((await snapshot()).candidates.filter(c => c.status === 'ignored').length, 3)
  holdOrganization = true
  await file('immediate', 'IMMEDIATE_UPLOAD_SOURCE 这份文件介绍图书馆志愿活动。', 'processing')
  await page.locator('.file-notice').filter({ hasText: '正在整理' }).waitFor()
  const immediate = await chat('立即读这份刚上传的文件。')
  assert.ok(JSON.stringify(immediate).includes('IMMEDIATE_UPLOAD_SOURCE'), 'UPLOAD_NOT_READABLE_DURING_ORGANIZATION')
  assert.ok(!JSON.stringify(immediate).includes('IGNORED_MAIL_SOURCE'), 'IGNORED_MAIL_RETURNED')
  for (const marker of ['UNIFIED_SOURCE_ONLY', '旧校园记录', 'CONFIRM_SOURCE_ONLY']) assert.ok(!JSON.stringify(immediate).includes(marker), 'PRIVATE_MAIL_RETURNED')
  const names = immediate.tools.map(tool => tool.function?.name ?? tool.name)
  assert.equal(new Set(names).size, names.length, 'DUPLICATE_TOOL_NAMES')
  assert.ok(!names.some(name => /^(?:lca_)?(?:campus_assistant|import_student_hub_candidates)$/.test(name)))
  const activeItems = JSON.parse(textOf(immediate.messages.find((message) => message.role === 'tool' && message.tool_call_id === 'ignored-mail-read').content)).items
  assert.equal(activeItems.length, 1); assert.equal(activeItems[0].status, 'confirmed'); assert.ok(!JSON.stringify(activeItems).includes('待忽略邮件'))
  assert.equal((await snapshot()).documents.jobs.at(-1).status, 'processing')
  holdOrganization = false; releaseOrganization?.()
  await waitFor((s) => s.documents.jobs.at(-1)?.status === 'ready', 'HELD_ORGANIZATION_NOT_FINISHED')
  await page.locator('.file-notice').filter({ hasText: '已整理' }).waitFor()
  assert.equal((await snapshot()).memory.status, 'idle'); assert.equal((await snapshot()).diary.status, 'idle')
  assert.equal((await send({ type: 'privacy.set', enabled: true })).status, 'rejected')
  await file('public', 'FOLLOW_MAIN_SOURCE student@example.edu 13800138000 API key: sk-syntheticinputcredential12345678')
  const organized = calls.find((call) => JSON.stringify(call).includes('FOLLOW_MAIN_SOURCE'))
  assert.equal(organized.model, 'synthetic-chat'); assert.ok(JSON.stringify(organized).includes('student@example.edu')); assert.ok(!JSON.stringify(organized).includes('sk-syntheticinput'))
  let request = await chat('请按刚导入的资料回答。')
  assert.ok(JSON.stringify(request).includes('FOLLOW_MAIN_SOURCE')); assert.ok(JSON.stringify(request).includes('13800138000'))
  await configure('privacy'); assert.equal((await snapshot()).privacy.mode, 'isolated')
  assert.equal((await send({ type: 'privacy.set', enabled: true })).status, 'accepted')
  await file('private', 'ISOLATED_SOURCE student-private@example.edu')
  const isolated = calls.find((call) => JSON.stringify(call).includes('ISOLATED_SOURCE'))
  assert.equal(isolated.model, 'synthetic-privacy'); assert.ok(!JSON.stringify(isolated).includes('student-private@example.edu'))
  request = await chat('再看一下处理进度。'); assert.ok(!JSON.stringify(request).includes('ISOLATED_SOURCE')); assert.ok(!JSON.stringify(request).includes('FOLLOW_MAIN_SOURCE'))
  denyPrivacy = true; const before = calls.filter((call) => call.model === 'synthetic-chat').length
  await file('failed-private', 'FAILED_PRIVATE_SOURCE', 'failed')
  assert.equal(calls.filter((call) => call.model === 'synthetic-chat').length, before)
  await openSettings(page)
  await page.locator('.provider-card[data-slot="privacy"]').getByLabel('使用方式', { exact: true }).selectOption('follow-main')
  await waitFor((s) => s.modelSettings.status === 'saved' && s.privacy.mode === 'follow-main', 'FOLLOW_MAIN_NOT_APPLIED')
  assert.equal((await snapshot()).privacy.fileFilteringEnabled, false)
  request = await chat('切换后再读之前公开的文件。')
  assert.ok(JSON.stringify(request).includes('FOLLOW_MAIN_SOURCE')); assert.ok(!JSON.stringify(request).includes('ISOLATED_SOURCE')); assert.ok(!JSON.stringify(request).includes('FAILED_PRIVATE_SOURCE'))
  await instance.close(); await launch(); await send({ type: 'mode.set', mode: 'quiet' })
  const reopened = await snapshot()
  assert.equal(reopened.candidates.find(c => c.id === legacy.id)?.readOnly, true)
  assert.equal(reopened.candidates.filter(c => c.status === 'ignored').length, 3)
  assert.equal(reopened.deliveries.filter(d => d.status === 'ready' && d.displayName.includes('活动报名')).length, 2)
  request = await chat('重启后继续读取公开资料。')
  assert.ok(JSON.stringify(request).includes('FOLLOW_MAIN_SOURCE')); assert.ok(!JSON.stringify(request).includes('ISOLATED_SOURCE'))
  assert.equal((await snapshot()).privacy.mode, 'follow-main')
  for (const folder of await readdir(join(data, 'journals'))) for (const name of await readdir(join(data, 'journals', folder))) if (name.endsWith('.jsonl')) {
    const journal = await readFile(join(data, 'journals', folder, name), 'utf8')
    for (const marker of ['UNIFIED_SOURCE_ONLY', 'CONFIRM_SOURCE_ONLY', 'IMMEDIATE_UPLOAD_SOURCE', 'IGNORED_MAIL_SOURCE', 'FOLLOW_MAIN_SOURCE', 'ISOLATED_SOURCE', 'FAILED_PRIVATE_SOURCE', 'synthetic-routing-secret']) assert.ok(!journal.includes(marker), 'RAW_SOURCE_IN_JOURNAL')
  }
  console.log(JSON.stringify({ ok: true, probe: 'model-routing', legacyCampusReadOnly: true, mailReviewAndLocalDelivery: true, ignoredMailThenImmediateUpload: true, processingSourceReadable: true, progressVisible: true, hotChat: true, followsMainRaw: true, isolatedNoRaw: true, failedClosed: true, historicalIsolation: true, restart: true, noRawSourceJournal: true, syntheticOnly: true }))
} catch (error) {
  const state = page && !page.isClosed() ? await snapshot().catch(() => null) : null
  const evidence = join(root, 'test-results', 'model-routing-' + randomUUID())
  await mkdir(evidence, { recursive: true })
  await writeFile(join(evidence, 'failure.json'), JSON.stringify({ error: String(error), data, executable: process.env.LCA_TEST_EXECUTABLE ?? electronPath, mainDiagnostics,
    task: state?.task, question: state?.question, modelSettingsStatus: state?.modelSettings.status, syntheticOnly: true }, null, 2))
  console.error('MODEL_ROUTING_FAILURE', evidence, mainDiagnostics)
  throw error
} finally { releaseOrganization?.(); await instance?.close().catch(() => {}); server.closeAllConnections(); await new Promise((done) => server.close(done)) }
