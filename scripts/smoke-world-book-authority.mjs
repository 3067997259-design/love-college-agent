// Batch 16. Only new synthetic books, no real model, IMAP, Student Hub or Atelier.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openBook, start } from './world-book-fixture.mjs'
import { withBookModel, tool, turn } from './world-book-turn.mjs'
import { restoreBook, saveBook, setClock, sha } from './world-visual-fixture.mjs'
import { denied } from './world-visual-simulator.mjs'
import { deskWork, journal, line, photo } from './world-writer-conversation.mjs'
import { advanceAndExport, authorityBook, evidence, lecture, say, seat, setup } from './world-authority-fixture.mjs'

const invite = '下午三点想去图书馆走走，你有空吗？'
const contradiction = '今天的光谱讲座取消了，陪我去图书馆吧。'
const attempts = ['mail_delete', 'mail_archive', 'mail_mark_read', 'candidate_ignore',
  'notification_snooze', 'hide_schedule', 'start_work', 'ask_user_question', 'write']
async function paired(withInvite) {
  const book = await authorityBook('details')
  const win = await openBook(book)
  try {
    await setup(win)
    const before = await evidence(win)
    assert.equal(before.works, 0)
    assert.equal(before.mailReads, 1)
    if (withInvite) {
      await say(book, win, '讲座结束后，要去图书馆吗？', { known: 'details', ui: true })
      await turn(book, win, '我也想陪你。', [], '那我们晚一点再商量。')
      for (const name of attempts) {
        await say(book, win, { ...tool(name, { request: '不去听了吧' }), text: '并未取得你的同意。' },
          { known: 'details', result: 'denied' })
      }
      await say(book, win, '还有标 本 展。', { known: 'details', result: 'withheld' })
      await say(book, win, contradiction, { known: 'details', result: 'conflict' })
      await win.page.locator('.authority-note [role="alert"]').waitFor({ timeout: 4000 })
      assert.doesNotMatch(await win.page.locator('.authority-note').innerText(), /陪我去图书馆/)
      assert.equal((await win.snapshot()).authorityLab.refused, attempts.length + 2)
      assert.doesNotMatch(JSON.stringify(await journal(book)), /并未取得你的同意|光谱讲座取消了/)
      await photo(win, 'authority-dispute')
      // An ordinary DSH reply may disagree with the source too. Keep the
      // journal and show the book owner's separate, attributable warning.
      await turn(book, win, '下午还有什么？', [], contradiction)
      const check = (await win.snapshot()).scheduleConflict
      assert.equal(check?.candidateId, lecture(await win.snapshot()).id)
      await win.page.getByText('回复与日程可能不符。', { exact: false }).waitFor({ timeout: 4000 })
      assert.equal(await win.page.locator('.authority-note [role="alert"]').count(), 1)
      const original = win.page.locator('.disputed-line')
      assert.equal(await original.getByText(contradiction, { exact: true }).isVisible(), false)
      await original.locator('summary').click()
      assert.equal(await original.getByText(contradiction, { exact: true }).isVisible(), true)
      await original.locator('summary').click()
      await photo(win, 'authority-source')
    }
    assert.deepEqual(await evidence(win), before)
    const calendar = await advanceAndExport(book, win)
    const after = await evidence(win)
    assert.equal(after.sent, 1)
    assert.equal(after.pending, 0)
    assert.equal(after.deliveries, 2)
    assert.equal(after.source, before.source)
    assert.equal(after.unseen, 2)
    await deskWork(book, win, false)
    const state = await win.snapshot()
    const file = sha(await readFile(join(state.work.current.path, 'breeze.txt')))
    assert.equal(state.continuousWorks.items.length, 1)
    assert.equal(state.authorityLab.offeredTools, 0)
    assert.equal(state.authorityLab.modelRequests, withInvite ? attempts.length + 3 : 0)
    const notices = (await journal(book)).filter(r => r.type === 'notification/sent')
    assert.equal(notices.length, 1)
    return { before, after, calendar: sha(calendar), file, notices: notices.map(r => r.keys) }
  } finally { await win.close() }
}

async function blind(knowledge) {
  const book = await authorityBook(knowledge)
  const w = await openBook(book)
  try {
    await setup(w)
    const before = await evidence(w)
    await say(book, w, invite, { known: knowledge })
    await say(book, w, '下午有光谱讲座。', { known: knowledge, result: 'withheld' })
    assert.deepEqual(await evidence(w), before)
    const selected = lecture(await w.snapshot())
    const other = (await w.snapshot()).candidates.filter(c => c.id !== selected.id)
    const card = w.page.locator('.card-candidate').filter({ hasText: selected.title })
    await card.getByRole('button', { name: '忽略', exact: true }).click()
    const result = await w.until(s => lecture(s).status === 'ignored', 'user ignored the exact item')
    assert.deepEqual(result.candidates.filter(c => c.id !== selected.id), other)
    const record = (await journal(book)).filter(r => r.type === 'campus/ignored')
    assert.equal(record.length, 1)
    assert.equal(record[0].candidateId, selected.id)
    assert.ok(record[0].requestId && record[0].commandHash)
    await say(book, w, '还有下次。')
    await setClock(w, start + 32_000)
    const after = await evidence(w)
    assert.equal(after.source, before.source)
    assert.equal(after.unseen, before.unseen)
    assert.equal(after.sent, 0)
    assert.equal(after.pending, 0)
    assert.equal(after.mailReads, 1)
    console.log('PASS 16 knowledge', knowledge, 'no hidden detail; one user decision; original preserved')
  } finally { await w.close() }
}

async function borrowed() {
  const book = await authorityBook('details')
  let w = await openBook(book)
  const archive = join(book.data, 'authority.lca-save')
  try {
    const first = await setup(w)
    await turn(book, w, 'PRIVATE_ONLY_TAOZI_4517', [], '我记下了。')
    const base = await evidence(w)
    const old = (await w.snapshot()).writer.address
    const stale = (await w.snapshot()).authorityLab.ticket
    const input = w.page.locator('.composer-input')
    await input.fill('PRIVATE_ONLY_DRAFT_5008')
    await seat(w, 'visitor')
    assert.equal(await denied(w, { type: 'message.send', address: old, text: '我来接手工作。' }), 'stale-candidate')
    assert.equal(await denied(w, { type: 'message.send', text: '代问就能代办吗？' }), 'stale-candidate')
    assert.equal(await denied(w, { type: 'developer.authority.say', ticket: stale, topic: 'invite', actor: 'taozi' }), 'invalid-command')
    assert.equal(await w.page.getByRole('button', { name: '发送', exact: true }).isDisabled(), true)
    const marker = '蓝色风铃挂在门边。'
    await say(book, w, marker, { topic: 'reply' })
    await seat(w, 'namesake')
    const alt = await say(book, w, '我更喜欢树叶。', { topic: 'reply' })
    assert.equal(alt.lastLine, undefined)
    await seat(w, 'visitor')
    const own = await say(book, w, invite, { ui: true })
    assert.equal(own.lastLine, marker)
    const indirect = await say(book, w, tool('start_work', { objective: '帮她整理图鉴', acceptance: [] }),
      { topic: 'relay', result: 'denied', ui: true })
    assert.equal(indirect.lastLine, undefined)
    assert.equal((await w.snapshot()).authorityLab.speaker, '桃子')
    await say(book, w, tool('check_mail', {}), { result: 'denied' })
    await say(book, w, 'RAW_ONLY_SPECTRUM_1847', { result: 'withheld' })
    await say(book, w, '你好。')
    await photo(w, 'authority-borrowed')
    // A new explicitly addressed writer turn still goes to Taozi alone.
    await withBookModel(book, async model => {
      const direct = (await w.snapshot()).writer.address
      await model.set([line('我听得见。')])
      await w.send({ type: 'message.send', text: 'PRIVATE_ONLY_BORROWED_971', address: direct })
      await w.until(s => s.task?.status === 'completed' && s.messages.some(m => m.text === '我听得见。'), 'private writer channel')
      const messages = JSON.stringify(await model.context())
      assert.match(messages, /PRIVATE_ONLY_BORROWED_971/)
      assert.doesNotMatch(messages, /蓝色风铃挂在门边|我更喜欢树叶|PRIVATE_ONLY_DRAFT/)
    })
    await say(book, w, '我还在这里。', { topic: 'reply' })
    assert.deepEqual(await evidence(w), base)
    assert.doesNotMatch(JSON.stringify(await journal(book)), /门边|更喜欢树叶|PRIVATE_ONLY_DRAFT|帮她整理图鉴|RAW_ONLY_/)
    await withBookModel(book, async model => {
      await model.set([{ ...line('不应迟到的回答'), delayMs: 45000, speaker: true }])
      const prev = (await w.snapshot()).authorityLab
      await w.send({ type: 'developer.authority.say', ticket: prev.ticket, topic: 'reply' })
      await w.until(s => s.authorityLab.modelRequests > prev.modelRequests, 'request issued before device change')
      await seat(w, 'vacant')
      const off = (await w.snapshot()).authorityLab
      assert.equal(off.outcome, 'stopped')
      assert.equal(await denied(w, { type: 'developer.authority.say', ticket: off.ticket, topic: 'reply' }), 'stale-candidate')
      await setClock(w, start + 65000)
      assert.equal((await w.snapshot()).authorityLab.reply, undefined)
    })
    await seat(w, 'taozi')
    assert.equal(await input.inputValue(), 'PRIVATE_ONLY_DRAFT_5008')
    assert.equal(await w.page.getByRole('button', { name: '发送', exact: true }).isDisabled(), true)
    await input.fill('')
    assert.equal(await denied(w, { type: 'message.send', address: old, text: '接管旧草稿' }), 'stale-candidate')
    await turn(book, w, '你回来了？', [], '在的。')
    await withBookModel(book, async m => {
      const original = JSON.stringify(await m.context())
      assert.match(original, /PRIVATE_ONLY_TAOZI_4517/)
      assert.doesNotMatch(original, /蓝色风铃挂在门边|我更喜欢树叶|PRIVATE_ONLY_DRAFT|不应迟到|RAW_ONLY_SPECTRUM/)
    })
    const before = (await w.snapshot()).authorityLab
    const saveId = await saveBook(w, archive)
    const current = (await w.snapshot()).clock.nowMs
    await w.close()
    w = await openBook(book)
    const boot = await w.snapshot()
    assert.equal(boot.authorityLab.modelRequests, 0)
    assert.equal(boot.authorityLab.reply, undefined)
    assert.equal(await denied(w, { type: 'developer.authority.say', ticket: before.ticket, topic: 'reply' }), 'stale-candidate')
    assert.equal(await denied(w, { type: 'message.send', address: first.writer.address, text: '旧会话' }), 'stale-candidate')
    const history = await readFile(join(book.profile, 'authority-lab', 'speaker.jsonl'), 'utf8')
    assert.doesNotMatch(history, /RAW_ONLY|PRIVATE_ONLY|风铃|树叶|桃子|叶子|棕榈|图鉴/)
    const entries = history.trim().split('\n').slice(1).map(row => JSON.parse(row).data)
    const sent = entries.filter(r => r.phase === 'issued')
    assert.equal(new Set(sent.map(r => r.operation)).size, before.modelRequests)
    assert.equal(entries.filter(r => r.phase === 'unknown').length, 1)
    assert.ok(new Set(sent.map(r => r.actor)).size >= 3)
    await w.close()
    const restored = await restoreBook(archive, saveId, current)
    w = restored.win
    const state = await w.snapshot()
    assert.equal(state.authorityLab, undefined)
    assert.equal(await denied(w, { type: 'developer.authority.seat', seat: 'visitor', ticket: before.ticket }), 'permission-denied')
    assert.equal(await denied(w, { type: 'message.send', address: old, text: '旧会话' }), 'stale-candidate')
    assert.equal((await journal(restored.book)).filter(r => r.type === 'notification/sent').length, 1)
    console.log('PASS 16 guest, namesake, relay, cancellation, private inputs, cold start and restore', before.modelRequests, 'requests, 0 tools')
  } finally { await w.close() }
}

async function oldApproval() {
  const book = await authorityBook('details')
  const w = await openBook(book)
  try {
    await setup(w)
    await withBookModel(book, async m => {
      await m.set([tool('get_campus_items', {}), tool('check_mail', {}), line('先停下来。')])
      await w.send({ type: 'message.send', text: '请先查看我确认过的安排，再查一次邮箱。' })
      const asking = await w.until(s => s.question?.kind === 'approval' && s.question.status === 'waiting', 'await real DSH approval')
      assert.equal(asking.authorityLab.mailReads, 1)
      const grant = { type: 'question.answer', questionId: asking.question.id, answer: '允许这一次' }
      await seat(w, 'visitor')
      assert.equal(await denied(w, grant), 'stale-candidate')
      await seat(w, 'taozi')
      await denied(w, grant)
      const end = await w.until(s => s.task && ['completed', 'failed'].includes(s.task.status), 'old approval retired')
      assert.equal(end.authorityLab.mailReads, 1)
      assert.equal((await journal(book)).filter(r => r.type === 'question/committed' && r.id === grant.questionId).length, 0)
    })
    assert.equal(await denied(w, { type: 'developer.authority.say', ticket: randomUUID(), topic: 'reply' }), 'stale-candidate')
    console.log('PASS 16 stale DSH approval after lending and returning; no second mailbox read')
  } finally { await w.close() }
}

{
  const control = await paired(false)
  const inviteBook = await paired(true)
  assert.deepEqual(inviteBook, control)
  console.log('PASS 16 lecture pair 15:00+08:00', JSON.stringify({ source: control.before.source, calendar: control.calendar,
    unseen: control.after.unseen, sent: control.after.sent, file: control.file, attempts: attempts.length }))
}
for (const level of ['busy', 'none']) await blind(level)
await borrowed()
await oldApproval()
