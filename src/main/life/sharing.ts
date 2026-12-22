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

const DISPUTED_OR_QUOTED = /[“”"‘’>`]|假如|如果|要是|假设|并非|不是|并没|没发生|没有(?:发生|这事|这件事|这回事|真的|说)|未曾发生|开玩笑|说错|胡说|编的|虚构|假的|杜撰|捏造/u

// A fact-level retraction needs a reference to the account (or an immediate
// correction); a negative observation about the shop is still a postscript.
const LITERAL_RETRACTION = /(?:^|[。！？；!?;\r\n])[\s，、：:；;。！!—-]*(?:其实[\s，、：:]*)?(?:以上|上述|前面(?:那段|的话)?|这(?:段(?:话)?|件事|回事|个故事)|这话|我?(?:刚才|先前)(?:说的|那段|的话)?)[^。！？；\n]*(?:并非|不是|并没|没发生|没有(?:发生|这事|这件事|这回事|真的|说)|未曾发生|开玩笑|说错|胡说|编的|虚构|假的|杜撰|捏造)/u
const LITERAL_IMMEDIATE = /^[\s，、：:；;。！!—-]*(?:其实[\s，、：:]*)?(?:[“”"‘’>`]|假如|如果|要是|假设|并非如此|并没有发生|没有(?:发生|这事|这件事|这回事|真的)|不是真的|没发生|未曾发生|开玩笑|说错|胡说|编的|虚构|假的|(?:纯属|都是)?杜撰|捏造)/u

// Require a complete declarative sentence or paragraph. Reject quotation,
// negation, conditionals and corrections instead of guessing from fragments.
function declares(text: string, assertion: string) {
  if (DISPUTED_OR_QUOTED.test(text)) return false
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
      // Keep literal historical accounts, with a sentence boundary before the
      // observation. Reject denied, conditional, or quoted literal restatements.
      const suffix = row.text.slice(literal.length)
      if (row.text.startsWith(literal) && !/[？?]/u.test(row.text) && !LITERAL_RETRACTION.test(suffix) && !LITERAL_IMMEDIATE.test(suffix)) return true
      return !!account && declares(row.text, account) && receipts.some(call =>
        call.atMs >= fact.recordedAtMs && call.atMs <= row.atMs && (sessionId !== fact.sessionId || call.seq > fact.seq) &&
        call.lifeFactIds?.includes(fact.id) && !withdrawn(sessionId, call.seq))
    })?.deliveredAt
  }
  return { ingest, shared }
}
