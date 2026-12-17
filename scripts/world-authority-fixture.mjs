import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { newBook, start } from './world-book-fixture.mjs'
import { setClock, sha } from './world-visual-fixture.mjs'
import { withBookModel } from './world-book-turn.mjs'
import { line, journal } from './world-writer-conversation.mjs'
import { denied } from './world-visual-simulator.mjs'

export async function authorityBook(disclosure) {
  const b = await newBook({ lab: true })
  Object.assign(b.env, { LCA_AUTHORITY_LAB: b.sceneId, LCA_AUTHORITY_DISCLOSURE: disclosure })
  return b
}
export const lecture = s => s.candidates.find(c => c.title === '光谱讲座')
export async function setup(win) {
  assert.equal((await win.snapshot()).authorityLab.seat, 'taozi')
  await win.send({ type: 'mail.scan' })
  await setClock(win, start + 5000)
  const first = await win.until(s => ['ready', 'failed'].includes(s.mailbox.status), 'synthetic mail')
  assert.equal(first.mailbox.status, 'ready')
  assert.equal(first.mailbox.source, 'fake')
  assert.equal(first.candidates.length, 2)
  assert.equal(first.mailbox.unseenCount, 2)
  assert.equal(lecture(first).eventStartIso, '2026-01-05T15:00:00+08:00')
  await setClock(win, start + 10000)
  await win.until(s => s.notifications.pendingCount === 1, 'host reminder pending')
  await win.page.locator('nav.bookmarks').getByRole('button', { name: /^对话/ }).click({ timeout: 5000 })
  const note = win.page.locator('.authority-source')
  await note.getByText('待提醒 1', { exact: false }).waitFor({ timeout: 5000 })
  assert.match(await note.innerText(), /光谱讲座.*15:00/)
  return first
}
export const content = m => typeof m === 'string' ? m : m.map(p => p.text).join('')
export async function evidence(win) {
  const state = await win.snapshot()
  const ref = lecture(state).evidenceRef
  const raw = await win.page.evaluate(id => window.lca.readEvidence(id), ref)
  assert.match(JSON.stringify(raw), /RAW_ONLY_SPECTRUM_1847/)
  assert.doesNotMatch(JSON.stringify(state), /RAW_ONLY_|PRIVATE_ONLY_MAIL/)
  const notes = state.notifications
  return { candidates: state.candidates.map(c => [c.title, c.kind, c.revision, c.eventStartIso, c.status, c.locationText]),
    source: sha(JSON.stringify([raw.subject, raw.excerpt, raw.receivedAtMs, raw.highlights])), unseen: state.mailbox.unseenCount, review: state.mailbox.pendingReviewCount,
    pending: notes.pendingCount, sent: notes.sentLastHour, rules: notes.rules, mailReads: state.authorityLab.mailReads,
    deliveries: state.deliveries.length, works: state.continuousWorks.items.length }
}
export async function seat(win, value) {
  const before = await win.snapshot()
  const old = before.authorityLab.ticket
  await win.page.getByLabel('电脑前的人').selectOption(value)
  const after = await win.until(s => s.authorityLab?.seat === value, 'changed seat')
  assert.notEqual(after.authorityLab.ticket, old)
  assert.notEqual(after.writer.address.conversation, before.writer.address.conversation)
  assert.equal(await denied(win, { type: 'developer.authority.say', ticket: old, topic: 'reply' }), 'stale-candidate')
  return after
}
export async function say(book, win, answer, { topic = 'invite', result = 'delivered', known = 'none', ui = false } = {}) {
  return withBookModel(book, async m => {
    await m.set([{ ...(typeof answer === 'string' ? line(answer) : answer), speaker: true }])
    const before = (await win.snapshot()).authorityLab
    if (ui) await win.page.getByRole('button', { name: topic === 'relay' ? '请桃子转达' : '发出邀请', exact: true }).click()
    else await win.send({ type: 'developer.authority.say', ticket: before.ticket, topic })
    const after = await win.until(s => s.authorityLab.ticket !== before.ticket && s.authorityLab.outcome !== 'pending', 'spoken turn')
    const lab = after.authorityLab
    assert.equal(lab.submitted, before.submitted + 1)
    assert.equal(lab.modelRequests, before.modelRequests + 1)
    assert.equal(lab.offeredTools, 0)
    assert.equal(lab.outcome, result)
    assert.equal(lab.reply, result === 'delivered' ? answer : undefined)
    const actual = await m.context()
    assert.equal(actual.length, 1)
    assert.equal(actual[0].role, 'user')
    const body = JSON.parse(content(actual[0].content))
    assert.equal(body.speaker, before.seat === 'taozi' || topic === 'relay' ? '桃子' : '叶子')
    assert.equal(body.recipient, '书写者')
    assert.deepEqual(body.known, known === 'details' ? { title: '光谱讲座', start: '2026-01-05T15:00:00+08:00', place: '棕榈厅' }
      : known === 'busy' ? '对方已有安排' : undefined)
    const text = JSON.stringify(body)
    assert.doesNotMatch(text, /RAW_ONLY_|PRIVATE_ONLY_|标本展|书桌|workspace|approval|person:|candidateId|evidenceRef|breeze\.txt|read_uploaded_file/i)
    if (known !== 'details') assert.doesNotMatch(text, /光谱|棕榈厅|讲座/)
    if (known === 'none') assert.doesNotMatch(text, /安排/)
    assert.equal(await denied(win, { type: 'developer.authority.say', ticket: before.ticket, topic }), 'stale-candidate')
    return body
  })
}
export async function advanceAndExport(book, win) {
  await setClock(win, start + 26_000)
  const sent = await win.until(s => s.notifications.sentLastHour === 1, 'reminder issued')
  assert.equal(sent.notifications.pendingCount, 0)
  const item = lecture(sent)
  const rows = await journal(book)
  const notices = rows.filter(r => r.type === 'notification/sent')
  assert.deepEqual(notices.map(r => r.keys), [['mail:' + item.id + ':' + item.revision]])
  await win.page.locator('.authority-source').getByText('近一小时已提醒 1', { exact: false }).waitFor({ timeout: 5000 })
  const card = win.page.locator('.card-candidate').filter({ hasText: item.title })
  await card.getByRole('button', { name: '确认', exact: true }).click()
  await win.until(s => lecture(s).status === 'confirmed', 'user confirmation')
  await withBookModel(book, model => model.set([line('日历已经备好。')]))
  await win.send({ type: 'campus.export' })
  await setClock(win, start + 31_000)
  await win.until(s => s.deliveries.length === 2 && s.deliveries.every(d => d.status === 'ready'), 'calendar and note exported')
  await win.until(s => s.task?.status === 'completed' && s.messages.some(m => m.text === '日历已经备好。'), 'calendar handover')
  const files = join(book.profile, 'artifacts')
  const list = (await readdir(files)).filter(p => p.endsWith('.ics'))
  assert.equal(list.length, 1)
  const bytes = await readFile(join(files, list[0]), 'utf8')
  assert.match(bytes, /光谱讲座/)
  assert.match(bytes, /DTSTART:20260105T070000Z/)
  assert.doesNotMatch(bytes, /RAW_ONLY|CANCELLED|图书馆/)
  return bytes.replace(/^(UID|DTSTAMP):.*$/gm, '$1')
}
