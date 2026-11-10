import type { Clock } from '../clock'
import type { ExtensionError, ExtensionScope, ExtensionSource } from '../../shared/extension-contract'
import type { ExtensionRecordsSnapshot, ExtensionRecordsView } from '../../shared/extension-records'
import type { ExtensionFact, ExtensionFactBinding, ExtensionPublication } from './ledger'
import type { ExtensionCallContext } from './ports'
import { extensionDigest } from '../../../dsh/lca-bridge/v2-files.js'

const same = (a: unknown, b: unknown) => extensionDigest(a) === extensionDigest(b)
const key = (binding: ExtensionFactBinding, ...ids: string[]) => extensionDigest([binding.scope, binding.instance.pluginId, binding.bindingId, ...ids])
type Entry = { binding: ExtensionFactBinding; snapshot: ExtensionRecordsSnapshot; lastAsOfMs: number }

/** Provider-neutral, read-only book cache. No originals, service calls or task truth. */
export function createExtensionRecords(options: {
  clock: Clock; scope(): ExtensionScope | null
  context(binding: ExtensionFactBinding): ExtensionCallContext | undefined
  retired(binding: ExtensionFactBinding, sources: ExtensionSource[]): boolean
}) {
  const entries = new Map<string, Entry>(), cursors = new Map<string, string>()
  const versions = new Map<string, { version: number; digest: string | null }>()
  const scoped = (binding: ExtensionFactBinding) => same(binding.scope, options.scope())
  const merge = (previous: ExtensionRecordsSnapshot | undefined, input: ExtensionRecordsSnapshot) => {
    const items = new Map((input.previousCursor === null ? [] : previous?.items ?? []).map(item => [item.id, item]))
    for (const item of input.items) items.set(item.id, item)
    for (const item of input.tombstones) items.delete(item.id)
    return [...items.values()]
  }
  return {
    apply(fact: ExtensionFact) {
      if (fact.type !== 'publication' || fact.publication.kind !== 'records') return
      const input = fact.publication.snapshot, binding = fact.binding, id = key(binding, input.id), old = entries.get(id)
      cursors.set(key(binding, input.id, input.cursor), extensionDigest(input))
      const unavailable = input.health === 'failed' || input.health === 'stale'
      if (!unavailable) {
        for (const item of input.items) versions.set(key(binding, input.id, item.id), { version: item.version, digest: extensionDigest(item) })
        for (const item of input.tombstones) versions.set(key(binding, input.id, item.id), { version: item.version, digest: null })
      }
      entries.set(id, { binding, lastAsOfMs: input.asOfMs, snapshot: { ...input,
        ...(unavailable && old ? { asOfMs: old.snapshot.asOfMs, complete: old.snapshot.complete } : {}),
        items: unavailable ? old?.snapshot.items ?? [] : merge(old?.snapshot, input), tombstones: [] } })
    },
    prepare(binding: ExtensionFactBinding, snapshot: ExtensionRecordsSnapshot): { publication: ExtensionPublication } | { error: ExtensionError } {
      const previous = entries.get(key(binding, snapshot.id)), knownCursor = cursors.get(key(binding, snapshot.id, snapshot.cursor))
      if (knownCursor && knownCursor !== extensionDigest(snapshot)) return { error: 'idempotency-conflict' }
      if (knownCursor && previous?.snapshot.cursor !== snapshot.cursor) return { error: 'stale-version' }
      if (knownCursor) return { publication: { kind: 'records', snapshot } }
      if (snapshot.asOfMs > options.clock.nowMs() + 60000 || previous && snapshot.asOfMs < previous.lastAsOfMs) return { error: 'stale-version' }
      if (snapshot.previousCursor !== null && (!previous || previous.snapshot.cursor !== snapshot.previousCursor
        || previous.snapshot.complete || ['stale', 'failed'].includes(previous.snapshot.health)
        || previous.lastAsOfMs !== snapshot.asOfMs || previous.snapshot.title !== snapshot.title)) return { error: 'stale-version' }
      if (['failed', 'stale'].includes(snapshot.health) && (snapshot.items.length || snapshot.tombstones.length || snapshot.previousCursor !== null)) return { error: 'invalid' }
      for (const item of snapshot.items) {
        if (item.source.bindingId !== binding.bindingId) return { error: 'scope-mismatch' }
        if (options.retired(binding, [item.source])) return { error: 'source-retired' }
        const known = versions.get(key(binding, snapshot.id, item.id))
        if (known && (known.version > item.version || known.version === item.version && known.digest !== extensionDigest(item))) return { error: 'stale-version' }
      }
      for (const item of snapshot.tombstones) {
        const known = versions.get(key(binding, snapshot.id, item.id))
        if (known && (known.version > item.version || known.version === item.version && known.digest !== null)) return { error: 'stale-version' }
      }
      if (!previous && [...entries.values()].filter(entry => scoped(entry.binding)).length >= 16) return { error: 'quota-exhausted' }
      const items = merge(previous?.snapshot, snapshot)
      if (items.length > 1024 || new TextEncoder().encode(JSON.stringify(items)).length > 4 * 1024 * 1024) return { error: 'quota-exhausted' }
      return { publication: { kind: 'records', snapshot } }
    },
    view(): ExtensionRecordsView[] {
      return [...entries.values()].filter(entry => scoped(entry.binding)).map(entry => {
        const available = !!options.context(entry.binding) && !options.retired(entry.binding, entry.snapshot.items.map(item => item.source))
        return { bindingId: entry.binding.bindingId, available, snapshot: { ...entry.snapshot, health: available ? entry.snapshot.health : 'stale' } }
      })
    },
  }
}
