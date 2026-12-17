import type { JournalRecord } from '../journal/schema'

type Fact = { id: string; text?: string; kind: string; role?: string; precision?: string; recordedAtMs: number; sessionId: string; seq: number }
type Reply = Extract<JournalRecord, { type: 'assistant/message' }>
type Receipt = Extract<JournalRecord, { type: 'work/activity' }>
type Statement = { row: Reply; sessionId: string; deliveredAt: number; receipts: Receipt[] }

// The pairs are deliberately closed. A new pack, changed wording or a different
// witness cannot inherit an assertion by sharing a noun with an old event.
const accounts = new Map([
  ['meeting|店主和她打了个招呼。两人约好，这几天再来看看刚到的那箱旧书。她从篮子里抽了一张书签。', '我和店主约好了，过几天再去看那箱旧书。'],
  ['revisit|店主认出了她，把上次说好的那箱书从柜台底下搬到了窗边。', '我又去了旧书店，店主把约好的那箱旧书搬到了窗边。'],
  ['road|海堤尽头有块木牌，箭头指向一条小路。下面写着「旧书」。', '我在海堤尽头看见了写着「旧书」的木牌，箭头指向一条小路。'],
  ['visitor|一位来客正翻着植物图鉴。桃子接住了从书页里滑下来的描图纸，递还给对方。', '我接住了从图鉴里滑下来的描图纸，还给了那位来客。'],
  ['visitor|来客认出了桃子，摊开那张描图纸，指给她看上次没描完的叶脉。', '那位来客认出了我，给我看了描图纸上没描完的叶脉。'],
  ['visitor|来客认出了桃子，摊开那张描图纸，指给她看上次没描完的叶脉。接下来两周店里有个植物小展，对方邀她有空来看看。', '那位来客认出了我，邀我去看店里的植物小展。'],
  ['visitor|来客和桃子在小展上对着光看描图纸，帮她找到了漏描的一截叶脉。', '我和那位来客在小展上对着光看描图纸，对方帮我找到了漏描的叶脉。'],
  ['visitor|桃子画出了叶脉转弯的地方。对方把一直不敢给别人看的速写簿翻到第一页，请她做第一个读者。', '我画出了叶脉转弯的地方，那位朋友请我做速写簿的第一个读者。'],
])
export function retelling(fact: Pick<Fact, 'kind' | 'role' | 'text'>) {
  if (!fact.text) return
  if (fact.kind === 'meeting' && fact.text.startsWith('店主和她约好，这几天再来看看刚到的那箱旧书。')) return '我和店主约好了，过几天再去看那箱旧书。'
  if (fact.kind === 'finding') return fact.text.replaceAll('桃子', '我').replaceAll('她', '我')
  return accounts.get((fact.kind === 'contact' ? fact.role : fact.kind) + '|' + fact.text)
}

// Require a complete declarative sentence or paragraph. Reject quotation,
// negation, conditionals and corrections instead of guessing from fragments.
function declares(text: string, assertion: string) {
  if (/[“”"‘’>`]|假如|如果|要是|并非|不是|并没|没有说|开玩笑|说错|胡说|编的/u.test(text)) return false
  return text.split(/\r?\n/).some(line => !/[？?]/u.test(line) &&
    line.split(/(?<=[。！；])/u).some(sentence => sentence.trim().replace(/^(?:嗯，|那天|后来|上次|之前)?/u, '') === assertion))
}

export function deliveredStatements() {
  const statements: Statement[] = []
  const pending: Statement[] = []
  const calls = new Map<string, Receipt[]>()
  let quiet = false, focus = false, lights = false, sleep = false
  let sessionId = ''
  function ingest(row: JournalRecord) {
    switch (row.type) {
      case 'session/header':
        sessionId = row.sessionId
        calls.clear()
        pending.length = 0
        quiet = focus = lights = sleep = false
        return
      case 'session/carry':
        quiet = row.mode === 'quiet'; lights = row.lightsOut; sleep = !!row.sleeping; focus = row.pomodoro.phase === 'focus'
        return
      case 'companion/mode': quiet = row.mode === 'quiet'; break
      case 'companion/lights': lights = row.lightsOut; break
      case 'companion/sleep': sleep = row.sleeping; break
      case 'pomodoro/state':
        focus = row.view.phase === 'focus'
        if (row.mode) quiet = row.mode === 'quiet'
        break
      case 'work/activity':
        if (row.templateId === 'life.recall' && row.status === 'completed' && row.lifeFactIds?.length) {
          calls.set(row.turnId, [...calls.get(row.turnId) ?? [], row])
        }
        return
      case 'assistant/message':
        if (row.status === 'complete' && row.text && !row.displayOnly && !row.intermediate && !row.toolCalls?.length) {
          const held = row.delivery === 'rest' && (quiet || focus || lights || sleep)
          const statement = { row, sessionId, deliveredAt: row.atMs, receipts: calls.get(row.turnId) ?? [] }
          if (held) pending.push(statement)
          else statements.push(statement)
        }
        return
      default: return
    }
    if (!quiet && !focus && !lights && !sleep) {
      for (const statement of pending.splice(0)) statements.push({ ...statement, deliveredAt: row.atMs })
    }
  }
  function shared(fact: Fact, at: number, withdrawn: (page: string, seq: number) => boolean) {
    const literal = fact.text
    if (!literal) return
    const account = retelling(fact)
    return statements.find(({ row, sessionId, deliveredAt, receipts }) => {
      if (row.atMs < fact.recordedAtMs || deliveredAt > at || row.atMs > at ||
        (sessionId === fact.sessionId && row.seq <= fact.seq) || withdrawn(sessionId, row.seq)) return false
      // The same sentence can occur on many visits. A specific observation
      // needs a single-fact receipt, not a guess from the text of the last chat.
      const recurring = fact.kind === 'event' || fact.kind === 'detail'
      if (!recurring && row.text.startsWith(literal) && !/[？?]|说错|开玩笑|编的/u.test(row.text)) return true
      const claim = recurring ? literal : account
      if (!claim || !declares(row.text, claim)) return false
      const ids = new Set(receipts.filter(call =>
        call.atMs >= fact.recordedAtMs && call.atMs <= row.atMs && (sessionId !== fact.sessionId || call.seq > fact.seq) &&
        !withdrawn(sessionId, call.seq)).flatMap(call => call.lifeFactIds ?? []))
      return (!recurring || ids.size === 1) && ids.has(fact.id)
    })?.deliveredAt
  }
  return { ingest, shared }
}
