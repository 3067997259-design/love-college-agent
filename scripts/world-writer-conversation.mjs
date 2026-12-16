// The app's developer endpoint records the actual DSH input. Never read a daily book.
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import { newBook, openBook, root } from './world-book-fixture.mjs'
import { tool, withBookModel } from './world-book-turn.mjs'
import { cards, click, coast, latest, openAlbum, setClock, sha } from './world-visual-fixture.mjs'
import { denied } from './world-visual-simulator.mjs'

const dir = join(root, 'test-results', 'visual-persist-01')
export const writerBook = book => {
  book.env.LCA_WRITER_LAB = book.sceneId
  return book
}
const input = win => win.page.locator('.composer-input')
export const line = text => ({ text, toolCalls: [], delayMs: 0 })
export async function journal(book) {
  const directory = join(book.profile, 'journals')
  const scopes = await readdir(directory)
  assert.equal(scopes.length, 1)
  const dir = join(directory, scopes[0])
  const days = (await readdir(dir)).filter(name => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)).sort()
  const files = await Promise.all(days.map(name => readFile(join(dir, name), 'utf8')))
  return files.flatMap(file => file.split('\n').filter(Boolean).map(row => JSON.parse(row)))
}
const textOf = content => typeof content === 'string' ? content : content.map(part => part.text ?? '').join('')
const reference = messages => {
  for (const message of messages.toReversed()) {
    if (message.role !== 'user') continue
    try {
      const ref = JSON.parse(textOf(message.content).split('\n\n')[0])
      if (ref.worldFacts) return ref
    } catch { /* ordinary text */ }
  }
  throw new Error('missing current world projection in DSH input')
}

export async function photo(win, name) {
  await mkdir(dir, { recursive: true })
  const bytes = await win.page.screenshot({ path: join(dir, name + '.png') })
  console.log(name, sha(bytes))
}
async function send(win, question, reply) {
  const previous = (await win.snapshot()).task?.id
  if (question) await input(win).fill(question)
  await click(win, '发送')
  const after = await win.until(s => s.task && s.task.id !== previous && ['completed', 'failed'].includes(s.task.status), 'UI chat completion')
  assert.equal(after.task.status, 'completed')
  assert.ok(after.messages.some(m => m.role === 'assistant' && m.text === reply), 'expected scripted chat reply')
  assert.equal(await input(win).inputValue(), '')
  return after
}
export async function chat(book, win, question, steps, reply) {
  return withBookModel(book, async model => {
    await model.set([...steps, line(reply)])
    await send(win, question, reply)
    const messages = await model.context()
    return { messages, ref: reference(messages) }
  })
}

export async function remoteChat(book, win, image) {
  const before = await win.snapshot()
  const trip = before.life.outings.at(-1)
  assert.equal(trip.place, coast)
  assert.equal(trip.status, 'away')
  const status = await win.page.locator('.writer-line').innerText({ timeout: 5000 })
  assert.match(status, /私下问桃子/)
  assert.match(status, /她在海/)
  assert.doesNotMatch(status, /同行/)
  assert.match(status, /回来/)
  if (image) {
    await openAlbum(win)
    assert.match(await win.page.locator('.plate-heading').innerText(), /旧书店/)
    await click(win, '隐藏')
    await click(win, '重新显示')
    await click(win, '放大')
    await click(win, '返回画页')
    await photo(win, 'writer-coast')
  }
  const question = '今天的风大吗？'
  const { ref, messages } = await chat(book, win, question, [], '听得到潮水。')
  assert.deepEqual(ref.worldFacts.writer, { perspective: 'outside-book', recipient: 'taozi', channel: 'private', attending: false })
  assert.equal(ref.worldFacts.locationId, coast)
  assert.equal(ref.worldFacts.currentOutings.length, 1)
  assert.equal(ref.worldFacts.currentOutings[0].togetherNow, false)
  assert.ok(JSON.stringify(messages).includes(question))
  const after = await win.snapshot()
  assert.deepEqual(after.life, before.life)
  assert.deepEqual(after.work.current, before.work.current)
  assert.deepEqual(after.writer, before.writer)
  assert.deepEqual(after.visualLab, before.visualLab)
  assert.equal(after.messages.filter(m => m.role === 'user' && m.text === question).length, 1)
  for (const row of await cards(win)) {
    for (const value of [row.viewToken, row.id]) assert.ok(!JSON.stringify(messages).includes(value))
  }
  assert.doesNotMatch(JSON.stringify(messages), /data:image\/|[A-Za-z0-9+/]{300}|attachedDocumentIds|visualLab|illustrations|lca-scene/)
  console.log('PASS C1', image ? 'old shop' : 'current coast', status.replace(/\s+/g, ' '))
  return { location: after.life.locationId, return: trip.returnsAtMs, writer: ref.worldFacts.writer, status: trip.status,
    visits: after.life.outings.map(o => [o.place, o.status, o.attendance?.length ?? 0]) }
}

async function importFile(book, win, filename, text) {
  const path = join(book.data, filename + '.txt')
  await writeFile(path, text, { flag: 'wx' })
  const old = (await win.snapshot()).writer.address.attachment
  await win.page.getByLabel('选择资料文件', { exact: true }).setInputFiles(path)
  const after = await win.until(s => s.writer.address.attachment && s.writer.address.attachment !== old, 'file is bound to the current conversation')
  assert.ok(after.writer.available)
  assert.ok(!JSON.stringify(after).includes(text))
  return after.writer
}
export async function attachment(book, win, image) {
  const initial = await win.snapshot()
  const previous = initial.writer.address
  if (initial.privacy.fileFilteringEnabled) await win.send({ type: 'privacy.set', enabled: false })
  const half = '这份材料里最后一行'
  const secret = 'SYNTHETIC_WRITER_FILE_' + book.code
  const wrong = 'SYNTHETIC_CANCELLED_' + book.code
  await input(win).fill(half)
  const undo = await importFile(book, win, 'unbound', wrong)
  await click(win, '移除随信资料 · 1')
  assert.equal((await win.snapshot()).writer.address.attachment, null)
  const bound = await importFile(book, win, 'letter', secret)
  assert.equal(bound.documentIds.length, 1)
  const [documentId] = bound.documentIds
  assert.ok(!undo.documentIds.includes(documentId))
  assert.equal(bound.address.conversation, previous.conversation)
  if (image) {
    await click(win, '放大')
    await click(win, '返回画页')
    await photo(win, 'writer-attachment')
    await click(win, '回到当前页')
    await openAlbum(win)
    if ((await cards(win)).length > 1) await click(win, '下一幅 ›')
    assert.match(await win.page.locator('.plate-heading').innerText(), /旧书店/)
  }
  assert.equal(await input(win).inputValue(), half)
  const blocked = address => denied(win, { type: 'message.send', text: '不可送出', address })
  assert.equal(await blocked(previous), 'stale-candidate')
  assert.equal(await blocked(undo.address), 'stale-candidate')
  assert.equal(await blocked(undefined), 'source-blocked')
  assert.deepEqual((await win.snapshot()).writer, bound)
  await input(win).fill(half + '写了什么？')
  const { messages, ref } = await chat(book, win, null, [tool('read_uploaded_file', { documentId })], '我核对过最后一行了。')
  assert.deepEqual(ref.attachedDocumentIds, [documentId])
  assert.ok(messages.some(m => m.role === 'tool' && textOf(m.content).includes(secret)), 'authorized file missing')
  assert.ok(!JSON.stringify(messages).includes(wrong))
  assert.equal(await blocked(bound.address), 'stale-candidate')
  const after = await win.snapshot()
  assert.ok(!after.messages.some(m => m.text === '不可送出'))
  assert.equal(after.writer.address.attachment, null)
  assert.deepEqual(after.life, initial.life)
  const next = await chat(book, win, '换个话题，想听听海。', [], '浪一层层地漫上来。')
  assert.equal(next.ref.attachedDocumentIds, undefined)
  // The standing sourcesNote explains the field by name. Only an actual
  // JSON binding constitutes an attachment to a turn.
  assert.ok(!next.messages.some(m => /"attachedDocumentIds"\s*:/.test(textOf(m.content ?? ''))),
    'old attachment binding in conversation history')
  assert.ok(!JSON.stringify(next.messages).includes(secret), 'old original in the next DSH call')
  assert.ok(!JSON.stringify(next.messages).includes(wrong))
  console.log('PASS C2', image ? 'old shop' : 'no plate', 'bound once, stale and unaddressed rejected, original retired')
  return { secret, address: bound.address, book: after.writer.book, documentId, token: (await cards(win))[0]?.viewToken }
}

export async function delayedSelection() {
  const book = writerBook(await newBook())
  const win = await openBook(book)
  try {
    const state = await win.snapshot()
    const file = join(book.data, 'delayed.txt')
    const project = join(book.data, 'other-project')
    const draft = '只留给原来那一页'
    await mkdir(project)
    await writeFile(file, 'SYNTHETIC_DELAYED')
    await input(win).fill(draft)
    const [picker] = await Promise.all([win.page.waitForEvent('filechooser', { timeout: 5000 }),
      click(win, '递给她一份资料')])
    await win.app.evaluate(({ dialog }, path) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] }) }, project)
    await win.send({ type: 'project.pick' })
    const next = await win.until(s => s.work.current.path === project, 'switch to second synthetic project')
    assert.notEqual(next.writer.address.conversation, state.writer.address.conversation)
    await picker.setFiles(file)
    await win.page.locator('.file-notice[role="alert"]').waitFor({ timeout: 5000 })
    assert.equal(await input(win).inputValue(), draft)
    assert.equal(await win.page.getByRole('button', { name: '发送', exact: true }).isDisabled(), true)
    const updated = await win.snapshot()
    assert.deepEqual(updated.documents.jobs, state.documents.jobs)
    assert.deepEqual(updated.writer.documentIds, [])
    assert.equal(await denied(win, { type: 'message.send', address: state.writer.address, text: draft }), 'stale-candidate')
    await win.send({ type: 'project.select', path: state.work.current.path })
    await win.until(s => s.work.current.desk, 'return to desk')
    assert.notEqual((await win.snapshot()).writer.address.conversation, state.writer.address.conversation)
    await click(win, '在当前对话继续写')
    await win.page.waitForFunction(() => document.querySelector('.composer .btn-primary')?.disabled === false)
    assert.equal(await input(win).inputValue(), draft)
    assert.ok(!(await win.snapshot()).messages.some(m => m.text.includes(draft)))
    console.log('PASS C2 delayed file picker and project switch, stale import refused before processing, draft retained')
  } finally { await win.close() }
}

export async function deskWork(book, win, image) {
  const desk = (await win.snapshot()).work.current
  const child = relative(book.data, desk.path)
  assert.ok(desk.desk && child && !child.startsWith('..') && !isAbsolute(child))
  const file = 'breeze.txt'
  const text = '窗边的潮声'
  const trip = await latest(win)
  const working = step => ({ ...step, worker: true })
  const inspect = () => working(tool('inspect_current_work', {}))
  await withBookModel(book, async model => {
    await model.set([tool('start_work', { objective: '写入标题。', acceptance: [] }), line('我来写。'),
      working(tool('write', { file_path: file, content: text })), inspect(), { ...inspect(), delayMs: 5000 }])
    const first = await send(win, '请新建工作，把“' + text + '”写进 ' + file + '。', '我来写。')
    assert.equal(first.continuousWorks.items.length, 1)
    let observed, proof
    for (let i = 0; i < 150 && !proof; ++i) {
      const result = (await model.context()).findLast(m => m.role === 'tool')
      if (result && textOf(result.content).includes('"evidence"')) {
        observed = JSON.parse(textOf(result.content))
        proof = observed.evidence?.find(e => e.kind === 'artifact' && e.status === 'passed' && e.relativePath === file)
      }
      if (!proof) await new Promise(resolve => setTimeout(resolve, 100))
    }
    assert.ok(proof, 'worker evidence not delivered to scripted DSH endpoint')
    assert.equal((await win.snapshot()).continuousWorks.items[0].status, 'running')
    assert.deepEqual(await latest(win), trip)
    await model.set([line('是个好名字。')])
    const state = await send(win, '这标题挺应景的。', '是个好名字。')
    assert.equal(state.continuousWorks.items[0].status, 'running')
    if (image) {
      assert.match(await win.page.locator('.plate-heading').innerText(), /旧书店/)
      await photo(win, 'writer-during-work')
    }
    assert.deepEqual(await latest(win), trip)
    await model.set([working(tool('finish_work', { expectedObjectiveRevision: observed.identity.objectiveRevision,
      evidenceIds: [proof.id], outcome: 'completed', explanation: '已写入标题。', unresolved: [], nextStep: null })),
    working(line('写入步骤结束。')), line('我看到了。'), line('收到。')])
    await setClock(win, state.clock.nowMs + 5001)
    const finished = await win.until(s => s.continuousWorks.items[0]?.status === 'completed', 'verified worker completion')
    const checkpoint = finished.continuousWorks.items[0].checkpointId
    assert.ok(checkpoint)
    // Another inbox event (e.g. the earlier file processing result) may
    // already have been delivered. Only the current work receipt counts.
    let rows, consumed
    for (let i = 0; i < 150; ++i) {
      rows = await journal(book)
      consumed = rows.find(r => r.type === 'work/delivery-seen' && r.eventId === 'checkpoint:' + checkpoint)
      if (consumed && rows.some(r => r.type === 'turn/end' && r.seq > consumed.seq)) break
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    assert.ok(consumed && rows.some(r => r.type === 'turn/end' && r.seq > consumed.seq), 'checkpoint delivery')
    assert.equal(rows.filter(r => r.type === 'work/checkpoint' && r.id === checkpoint && r.evidenceCount > 0).length, 1)
    assert.equal(rows.filter(r => r.type === 'work/delivery-seen' && r.eventId === 'checkpoint:' + checkpoint).length, 1)
    assert.deepEqual(finished.work.current, desk)
    assert.deepEqual(await latest(win), trip)
    const actual = await readFile(join(desk.path, file))
    assert.equal(actual.toString('utf8').trim(), text)
    assert.equal(sha(actual), proof.afterHash)
    console.log('PASS C4', image ? 'old shop' : 'no plate', 'parallel DSH work, delivered checkpoint, file', sha(actual))
  })
}
