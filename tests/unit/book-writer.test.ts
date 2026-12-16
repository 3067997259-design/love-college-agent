import { describe, expect, it } from 'vitest'
import { createBookWriter } from '../../src/main/bridge/book-writer'
import { createAppController } from '../../src/main/bridge/controller'
import type { DocumentService } from '../../src/main/documents/service'
import type { IllustrationAlbum } from '../../src/main/world/illustrations'
import { createManualClock } from '../../src/main/clock'
import { createScriptedModel } from '../../src/main/developer/model'
import type { JournalInput } from '../../src/main/journal/schema'
import { deliveredStatements } from '../../src/main/life/sharing'

function fixture() {
  const readable = new Set(['one', 'two'])
  const context = { scope: { userId: 'u', characterId: 'c', sessionId: 'd' },
    epoch: 'e', branch: 'original', project: 'desk', readable: (id: string) => readable.has(id) }
  const writer = createBookWriter(() => context)
  const view = () => writer.view('a')
  return { writer, context, view, readable }
}

describe('C1–C2 one conversation at a time', () => {
  it('binds only readable native grants and changes the ticket on every accepted addition', () => {
    const { writer, view } = fixture()
    const initial = view()
    expect(initial.address).toMatchObject({ channel: 'private', recipient: 'taozi', attachment: null })
    expect(writer.stage('a', initial.address, ['isolated'])).toBe(true)
    expect(view()).toEqual(initial)
    expect(writer.stage('a', initial.address, ['one', 'one', 'unknown'])).toBe(true)
    const first = view()
    expect(first.documentIds).toEqual(['one'])
    expect(writer.stage('a', initial.address, ['two'])).toBe(false)
    expect(writer.stage('a', first.address, ['two'])).toBe(true)
    const next = view()
    expect(next.documentIds).toEqual(['one', 'two'])
    expect(writer.detach('a', first.address)).toBe(false)
    expect(writer.matches('b', next.address)).toBe(false)
    expect(writer.view('b').documentIds).toEqual([])
    expect(writer.detach('a', next.address)).toBe(true)
    expect(writer.detach('a', next.address)).toBe(false)
    expect(view()).toEqual(initial)
    writer.release('a')
    expect(writer.matches('a', initial.address)).toBe(false)
  })
  it.each(['epoch', 'branch', 'project', 'session', 'source', 'game'])('requires an explicit detach after %s revocation, even after switching back', change => {
    const { writer, view, context, readable } = fixture()
    writer.stage('a', view().address, ['one'])
    const first = view()
    const old = { ...context, scope: { ...context.scope }, game: false }
    if (change === 'source') readable.clear()
    else if (change === 'session') context.scope.sessionId = 'new'
    else Object.assign(context, { [change]: change === 'game' ? true : 'new' })
    expect(view().available).toBe(false)
    readable.add('one')
    Object.assign(context, old)
    expect(view().available).toBe(false)
    expect(writer.stage('a', view().address, ['one'])).toBe(false)
    expect(view().book).toEqual(first.book)
    expect(writer.detach('a', view().address)).toBe(true)
    expect(view().available).toBe(true)
    expect(writer.matches('a', first.address)).toBe(false)
  })
  it.each(['characterId', 'userId'] as const)('never carries drafts or a late import across %s', key => {
    const { context, writer, view } = fixture()
    const previous = view()
    writer.stage('a', previous.address, ['one'])
    const bound = view()
    context.scope[key] = 'different'
    expect(view().book).not.toEqual(previous.book)
    expect(view().documentIds).toEqual([])
    expect(writer.stage('a', previous.address, ['two'])).toBe(false)
    expect(writer.matches('a', bound.address)).toBe(false)
    expect(writer.matches('a', previous.address)).toBe(false)
    expect(createBookWriter(() => context).view('a').book).not.toBe(view().book)
  })
})

describe('C1–C2 book window bridge', () => {
  function book() {
    const controller = createAppController(createManualClock())
    const ctx = { readable: true, busy: false, calls: 0, panels: 0 }
    const sent: unknown[] = []
    controller.attachDocuments({
      view: () => { ctx.panels++; return { jobs: [] } },
      filteringEnabled: () => !ctx.readable, deliveries: () => [],
      canReadSource: () => ctx.readable,
      importPaths: () => { ctx.calls++; return { acceptedIds: ['native-id'], rejectedCount: 0 } },
    } as unknown as DocumentService)
    controller.attachExecution({ source: 'fake', send: (text, _requestId, _hash, extra) => { sent.push({ text, extra }) },
      turnBusy: () => ctx.busy, stop: () => false, stateChanged() {} }, true)
    const { epoch } = controller.getSnapshot()
    const view = () => controller.getSnapshot('book:1').writer!
    const envelope = { protocolVersion: 1, requestId: 'send', epoch }
    const incoming = () => ({ epoch, paths: ['synthetic.txt'], address: view().address })
    const message = () => ({ ...envelope, type: 'message.send', text: 'here', address: view().address })
    return { controller, sent, ctx, envelope, incoming, view, message }
  }
  it('revalidates client, native import, current authority and receipt ownership before forwarding to DSH', () => {
    const { controller, sent, ctx, incoming, view, message } = book()
    const input = incoming()
    expect(controller.getSnapshot().writer).toBeUndefined()
    expect(controller.importUserFiles(input, 'book:2').acceptedIds).toEqual([])
    expect(controller.importUserFiles(input, 'book:1').acceptedIds).toEqual(['native-id'])
    expect(controller.importUserFiles(input, 'book:1').acceptedIds).toEqual([])
    expect(ctx.calls).toBe(1)
    const request = message()
    expect(controller.dispatch(request, 'mini', 'book:1').status).toBe('rejected')
    expect(controller.dispatch(request, 'book', 'book:2').status).toBe('rejected')
    ctx.busy = true
    expect(controller.dispatch(request, 'book', 'book:1').status).toBe('rejected')
    expect(view().documentIds).toEqual(['native-id'])
    ctx.busy = false
    const ack = controller.dispatch(request, 'book', 'book:1')
    expect(ack.status).toBe('accepted')
    expect(controller.dispatch(request, 'book', 'book:1')).toEqual(ack)
    expect(controller.dispatch(request, 'book', 'book:2').status).toBe('rejected')
    expect(controller.dispatch({ ...request, requestId: 'duplicate' }, 'book', 'book:1').status).toBe('rejected')
    expect(sent).toEqual([{ text: 'here', extra: { attachedDocumentIds: ['native-id'] } }])
    expect(view().documentIds).toEqual([])
    controller.releaseClient('book:1')
    expect(view().address.conversation).not.toBe(input.address.conversation)
  })
  it('keeps revoked files blocked until detached and separates reading from scheduler and service refreshes', () => {
    const { controller, ctx, envelope, sent, view, incoming, message } = book()
    controller.importUserFiles(incoming(), 'book:1')
    const request = message()
    ctx.readable = false
    expect(controller.dispatch(request, 'book', 'book:1').status).toBe('rejected')
    ctx.readable = true
    expect(view().available).toBe(false)
    expect(controller.dispatch({ ...envelope, type: 'writer.detach', address: request.address }, 'book', 'book:1').status).toBe('accepted')
    const calls: unknown[] = []
    controller.attachIllustrationAlbum({ view: () => undefined, command: (input: unknown) => { calls.push(input); return true } } as unknown as IllustrationAlbum)
    const page = { ...envelope, type: 'illustration.page', requestId: 'page', page: 1 }
    const count = ctx.panels
    expect(controller.dispatch(page, 'mini').status).toBe('rejected')
    expect(controller.dispatch(page, 'book', 'book:1').status).toBe('accepted')
    expect(controller.dispatch(page, 'book', 'book:1').status).toBe('accepted')
    expect(controller.dispatch(page, 'book', 'book:2').status).toBe('rejected')
    expect(calls).toHaveLength(1)
    expect(sent).toEqual([])
    expect(ctx.panels).toBe(count)
    expect(view().available).toBe(true)
  })
})

describe('C3 private delivery and same-instant observation', () => {
  function record() {
    const ledger = deliveredStatements()
    let seq = 0
    const ingest = (row: JournalInput) => ledger.ingest({ ...row, version: 1, atMs: 5, seq: ++seq })
    ingest({ type: 'session/header', sessionId: 'session', characterId: 'c', userId: 'u' })
    const fact = { id: 'event-one', kind: 'event', text: '风吹动了树梢。', sessionId: 'session', seq: 2, recordedAtMs: 5 }
    const read = (...ids: string[]) => ingest({ type: 'work/activity', templateId: 'life.recall', status: 'completed', turnId: 't', callId: String(seq), lifeFactIds: ids })
    const say = (text: string, turnId = 't') => ingest({ type: 'assistant/message', id: String(seq), turnId, status: 'complete', text })
    const shared = (id = fact.id, withdrawn = -1) => ledger.shared({ ...fact, id }, 5, (_, n) => n === withdrawn)
    return { ingest, fact, read, say, shared }
  }
  it('cannot infer which visit from an identical phrase, a bulk lookup, a later receipt or an earlier turn', () => {
    const { fact, read, say, shared } = record()
    read(fact.id) // same seq as fact, too early
    say(fact.text)
    read(fact.id, 'other')
    say(fact.text)
    // A later, focused lookup can support only a later message.
    expect(shared()).toBeUndefined()
    const focus = record()
    focus.say(fact.text)
    focus.read(fact.id)
    focus.say(fact.text)
    expect(focus.shared()).toBe(5)
    expect(focus.shared('other')).toBeUndefined()
    expect(focus.shared(fact.id, 3)).toBeUndefined()
    expect(focus.shared(fact.id, 4)).toBeUndefined()
  })
  it('does not guess between two targeted reads in one turn, nor accept a quote as disclosure', () => {
    const { fact, read, say, shared } = record()
    say(fact.text)
    read(fact.id)
    say(fact.text, 'different')
    say('“' + fact.text + '”')
    say(fact.text + ' 说错了。')
    expect(shared()).toBeUndefined()
    read('other')
    say(fact.text)
    expect(shared()).toBeUndefined()
    expect(shared('other')).toBeUndefined()
  })
  it('does not turn interrupted, intermediate, display-only or still-held text into knowledge', () => {
    const { ingest, fact, read, shared } = record()
    ingest({ type: 'companion/mode', mode: 'quiet', requestId: 'mute', commandHash: 'b'.repeat(64) })
    read(fact.id)
    const reply = { type: 'assistant/message', id: 'a', turnId: 't', status: 'complete', text: fact.text } as const
    ingest({ ...reply, status: 'interrupted' })
    ingest({ ...reply, intermediate: true })
    ingest({ ...reply, displayOnly: true })
    ingest({ ...reply, delivery: 'rest' })
    expect(shared()).toBeUndefined()
    ingest({ type: 'companion/mode', mode: 'rest', requestId: 'deliver', commandHash: 'a'.repeat(64) })
    expect(shared()).toBe(5)
  })
})

it('C4 keeps concurrent scripted worker and foreground replies separate and legacy scenes sequential', () => {
  const endpoint = createScriptedModel(createManualClock(0))
  const chat = { text: 'chat', toolCalls: [] }
  const work = { text: 'desk', toolCalls: [], worker: true }
  endpoint.set([chat, work])
  expect(endpoint.next(true).text).toEqual('desk')
  expect(endpoint.next(true).text).not.toEqual('chat')
  expect(endpoint.next().text).toEqual('chat')
  endpoint.set([chat, work])
  expect(endpoint.next().text).toEqual('chat')
  expect(endpoint.next().text).not.toEqual('desk')
  expect(endpoint.next(true).text).toEqual('desk')
  endpoint.set([chat])
  expect(endpoint.next(true).text).toBe('chat')
})
