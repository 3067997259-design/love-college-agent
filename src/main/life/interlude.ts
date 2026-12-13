import { digest } from './ledger'
import type { Scope } from '../../shared'
import type { BookLabView } from '../../shared/world'

const day = 86_400_000
const shanghai = 8 * 3_600_000
const afternoon = 14.5 * 3_600_000
type Chapter = NonNullable<BookLabView['interlude']>
type Entry = BookLabView['entries'][number]

// A single optional lead for the book. Opening more often cannot reroll it.
export function exploresBook(scope: Pick<Scope, 'userId' | 'characterId'>, opening: string) {
  const idea = digest(JSON.stringify(['book-08', scope.userId, scope.characterId, opening]))
  return parseInt(idea.slice(0, 2), 16) % 4 !== 0
}

// Anchor windows in the calendar, never to app
// startup or to how many times the reader has opened a chapter. Each four-day
// block has a possible afternoon, not a guaranteed encounter or destination.
export function nextBookWindow(afterMs: number, digestAt: (atMs: number) => string) {
  const block = 4 * day
  const base = Math.floor((afterMs + shanghai) / block) * block - shanghai
  const slot = (start: number) => start + parseInt(digestAt(start).slice(2, 4), 16) % 4 * day + afternoon
  const at = slot(base)
  return at > afterMs ? at : slot(base + block)
}

export function chapterView(now: number, entries: readonly Entry[], period?: { fromMs: number; untilMs: number }): Chapter {
  const skips = [1, 3, 100].map(days => ({ atMs: now + days * day, label: '分别 ' + days + ' 天' }))
  if (!period || period.untilMs > now) return { skips }
  const { fromMs, untilMs } = period
  const prior = entries.findLast(e => e.atMs <= fromMs && e.kind !== 'bookmark')
  const during = entries.filter(e => e.atMs > fromMs && e.atMs <= untilMs)
  const end = during.findLast(e => e.kind !== 'bookmark')
  const before = prior?.kind === 'meeting' ? '她和店主约好，这几天再去看看那箱旧书。'
    : prior?.kind === 'road' ? '她在海堤边见过一块写着「旧书」的木牌。'
      : prior?.text ?? '还没有写下书店的故事。'
  const outcome = end?.kind === 'revisit' ? 'revisit' : end?.kind === 'expired' ? 'expired' : during.length ? 'progress' : 'quiet'
  const after = outcome === 'quiet' ? '这段日子，书店的故事没有新的进展。'
    : outcome === 'revisit' ? '她如约去了。那箱旧书，她已经见过了。'
      : outcome === 'expired' ? (entries.some(e => e.kind === 'meeting' && e.id + ':expired' === end?.id)
        ? '她错过了约定。那箱书还在不在，她也不知道。' : '她把这趟出行搁下了。')
        : end?.kind === 'meeting' ? '她和店主约好了再去看书，还没有赴约。'
          : end?.kind === 'road' ? '她看到了木牌，还没去过那家店。' : during.at(-1)!.text
  return { skips, last: { ...period, before, after, outcome, entries: during.slice(-6) } }
}
