// Blinded extracts. Dates and expectations stay folded, without synthesizing dialogue.
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { owner, replayServer } from './world-book-replay.mjs'

const dir = 'test-results/world-book/13'
const day = 86400000, server = await replayServer()
const load = name => server.ssrLoadModule('/src/main/' + name + '.ts')
try {
  const { createManualClock } = await load('clock/index')
  const { createScheduler } = await load('scheduler/index')
  const { createLife } = await load('life/service')
  function extract(date, offsets, expectOutcome) {
    const start = Date.parse(date + 'T10:00:00+08:00'), clock = createManualClock(start)
    const scheduler = createScheduler(clock)
    const scope = { ...owner, sessionId: '00000000-0000-4000-8000-000000000013' }
    const rows = [{ type: 'session/header', ...scope, seq: 1, atMs: start, version: 1 }]
    const store = { scope, records: () => rows, projection: () => ({ mode: 'rest', pomodoro: { status: 'idle' } }),
      append: input => rows.push({ ...input, seq: rows.length + 1, atMs: clock.nowMs(), version: 1 }) }
    const life = createLife({ store, clock, scheduler, working: () => false, emit() {}, changed() {} })
    scheduler.cancel('life.settle')
    try {
      function visit() {
        assert.equal(life.dispatch({ type: 'life.propose', place: 'lca.place.bookstore' }), undefined)
        const trip = life.facts().outings.at(-1)
        assert.equal(life.dispatch({ type: 'life.depart', outingId: trip.id }), undefined)
        clock.advanceBy(trip.returnsAtMs - clock.nowMs())
        life.reconcile()
      }
      visit()
      for (const offset of offsets) {
        life.suspend()
        clock.advanceBy(start + offset * day - clock.nowMs())
        life.resume()
        if (offset === 35 && offset !== offsets.at(-1)) visit()
      }
      const view = life.view(), page = view.interludes[0]
      const outcome = expectOutcome === '过期' ? '约定已过期' : !page.entries.length ? '此段留白' : view.choices?.length ? '后来的选择有来源' :
        life.recall({ mode: 'first', kind: 'revisit' }).length ? '有赴约的记录' : '没有赴约记录'
      const met = life.recall({ mode: 'first', kind: 'revisit' }).length > 0
      assert.equal(life.recall({ mode: 'recent', observer: 'shared' }).length, 0)
      if (expectOutcome === '过期') assert.ok(!met && life.story().pending === null)
      if (expectOutcome === '赴约') assert.ok(met)
      if (expectOutcome === '留白') assert.equal(page.entries.length, 0)
      if (expectOutcome === '选择') assert.ok(view.choices.length === 4)
      const lastGap = rows.findLast(r => r.type === 'life/delta' && r.calendar?.kind === 'gap')
      const before = view.outings.findLast(o => o.visit?.events[0]?.atMs <= lastGap.calendar.fromMs)
      const prior = before.visit.events[0]
      const opening = prior.contacts?.map(c => c.text).join(' ') || prior.text
      const entries = page.entries.map(entry => {
        const why = view.outings.find(o => o.id === entry.visitId)?.visit?.choice?.reason
        return [why, entry.text].filter(Boolean).join(' ')
      })
      return { text: ['上页 · ' + opening, ...(entries.length ? entries : ['这段时间没有记下新的见闻。'])].join('\n\n'),
        key: [page.fromDay, '至', page.untilDay, '·', outcome, '·', met ? '书里有赴约见证' : '不能确认赴约'].join(' ') }
    } finally { life.close(); scheduler.dispose() }
  }
  const cards = [extract('2026-01-14', [35, 100], '选择'), extract('2026-01-05', [100, 200], '留白'),
    extract('2026-01-14', [35], '过期'), extract('2026-01-05', [100], '赴约')]
  const title = '# 间章走读 · 四册合成书\n\n先不展开日期。读完每一册，想想哪些选择有来由、她是否去过约好的书店、哪些细节应当留白。你想接着聊，还是直接交代今天的工作？下列文字取自生活记录，尚未让模型写对白。'
  const answers = cards.map((c, i) => '第 ' + (i + 1) + ' 册 · ' + c.key).join('\n\n')
  await mkdir(dir, { recursive: true })
  await writeFile(dir + '/reading.md', [title, ...cards.map((c, i) => '## 第 ' + (i + 1) + ' 册\n\n' + c.text),
    '<details><summary>读完后核对日期和事实</summary>\n\n' + answers + '\n\n四册均没有已经向你讲述的交付记录。\n\n</details>\n'].join('\n\n'))
  console.log('Four extracts verified')
} finally { await server.close() }
