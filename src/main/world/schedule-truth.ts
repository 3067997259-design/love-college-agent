import type { CandidateView, MessageView, ScheduleConflict } from '../../shared'
import type { Clock } from '../clock'

/** A possible contradiction is a prompt to consult the original, never a new
 * status. Only compare current, attributable assertions against live events. */
export function disputedEvent(text: string, events: readonly CandidateView[], clock: Pick<Clock, 'nowMs' | 'parse'>) {
  const now = clock.nowMs()
  const pending = events.filter(item => !item.readOnly && item.status !== 'ignored' && item.kind === 'event' &&
    item.eventStartIso && clock.parse(item.eventEndIso ?? item.eventStartIso) >= now)
  for (const phrase of text.normalize('NFKC').split(/[，,。!！；;\n]/)) {
    if (/[?？]|[吗么]$|是否|如果|假如|要是|万一|可能|据说|取消(?:了)?(?:报名|预约|订阅|提醒)|(?:不|没|并未|尚未|没有|别|不会|不要|未)(?:被|再|会|要)?(?:取消|停办|改期|延期|推迟)/.test(phrase.trim())) continue
    if (!/取消|停办|改期|延期|推迟|不办了|不用去(?:了)?|不必去(?:了)?/.test(phrase)) continue
    const exact = pending.filter(item => item.title && phrase.includes(item.title.normalize('NFKC')))
    if (exact.length === 1) return exact[0]
    if (exact.length) continue
    const matches = pending.filter(item => ['讲座', '分享会', '研讨会', '报告会'].some(word => phrase.includes(word) && item.title.includes(word)))
    if (matches.length === 1) return matches[0]
  }
}

export function scheduleConflict(messages: readonly MessageView[], events: readonly CandidateView[],
  clock: Pick<Clock, 'nowMs' | 'parse'>): ScheduleConflict | undefined {
  if (!events.length) return
  const last = messages.findLast(m => !m.withdrawn && m.status === 'complete' && !m.kind && m.role === 'assistant')
  if (!last) return
  const item = disputedEvent(last.text, events, clock)
  if (item && last.createdAtMs >= item.createdAtMs) return { messageId: last.id, candidateId: item.id, revision: item.revision ?? 1 }
}
