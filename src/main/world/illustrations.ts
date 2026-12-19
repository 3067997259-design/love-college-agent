import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import {
  ILLUSTRATION_PAGE_SIZE, MAX_ILLUSTRATIONS, illustrationPlateSchema, keptIllustrationSchema,
  type IllustrationAlbumView, type IllustrationCard, type IllustrationCommand, type IllustrationPlate,
  type IllustrationScene, type KeptIllustration,
} from '../../shared/world-illustrations'
import { ARTIFACT_CHUNK_BYTES, artifactUserReadRequestSchema, type ArtifactUserRead } from '../../shared/artifact-providers'
import { extensionHashSchema, extensionTimeSchema } from '../../shared/extension-contract'
import type { Clock } from '../clock'
import { createManagedArtifactStore, ArtifactFailure, type ManagedArtifactStore } from '../artifacts/managed-store'
import { openArtifactFacts } from '../artifacts/facts'
import { cleanPlatePng, isKept, plateHash, verifyPlatePng } from './illustration-image'
import { readHistoricalPlate, worldScenesRuntimePath, type ScenesHistoryOwner } from './scenes-history'

const fact = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('candidate'), plate: illustrationPlateSchema }),
  z.strictObject({ kind: z.literal('decision'), id: z.uuid(), hash: extensionHashSchema, atMs: extensionTimeSchema,
    action: z.enum(['keep', 'reject', 'hide', 'show', 'withdraw']) }),
])
type Fact = z.infer<typeof fact>
type Entry = {
  plate: IllustrationPlate
  historical: boolean
  decision?: KeptIllustration['decision']
  hidden: boolean
  retired: boolean
  retiredReason?: 'reject' | 'withdraw'
}
type Token = { client: string; entry: Entry; next: number; expires: number; reviewed: boolean }
export type PlateInput = Pick<IllustrationPlate, 'scene' | 'intentHash' | 'release' | 'source' | 'attribution'>

export function createIllustrationAlbum(options: {
  root: string
  owner: ScenesHistoryOwner
  clock: Clock
  history?: readonly KeptIllustration[]
  /** Null if parent evidence/identity or content is not admissible. */
  title(scene: IllustrationScene): string | null
  blocked(): boolean
  /** Only isolated, synthetic books have an intake in this milestone. */
  review: boolean
}) {
  const { root, owner, clock } = options
  const directory = join(root, worldScenesRuntimePath(owner))
  const open = () => openArtifactFacts(directory, 'illustrations', fact)
  let log = existsSync(join(directory, 'illustrations.jsonl')) || existsSync(join(directory, 'illustrations-identity.json')) ? open() : null
  let storage: ManagedArtifactStore | undefined
  const blobs = () => storage ??= createManagedArtifactStore(root, undefined, owner)
  const entries = new Map<string, Entry>()
  const pages = new Map<string, number>()
  const grants = new Map<string, Token>()
  const transfers = new Map<string, Buffer>()
  let closed = false
  function revoke(id: string) { grants.delete(id); transfers.delete(id) }
  function reset(client?: string) {
    for (const [key, grant] of grants) if (!client || grant.client === client) revoke(key)
    if (client) pages.delete(client)
    else pages.clear()
  }
  function assertOpen() {
    if (closed || (log && !log.unchanged())) {
      reset()
      closed = true
      throw new ArtifactFailure('unavailable')
    }
  }
  function current(entry: Entry) {
    return !entry.retired && (entry.decision || options.review) && entry.plate.createdAtMs <= clock.nowMs() &&
      options.title(entry.plate.scene)
  }
  function readable(entry: Entry) {
    return !entry.hidden && current(entry)
  }
  function read(entry: Entry) {
    return entry.historical ? readHistoricalPlate(root, entry.plate) : verifyPlatePng(entry.plate, blobs().read(entry.plate.sha256))
  }
  function insert(entry: Entry) {
    const { id } = entry.plate
    if (entries.has(id) || entries.size >= MAX_ILLUSTRATIONS) throw new ArtifactFailure('conflict')
    entries.set(id, entry)
  }
  function change(row: Extract<Fact, { kind: 'decision' }>, commit: boolean) {
    const entry = entries.get(row.id)
    if (!entry || entry.retired || entry.historical || row.hash !== plateHash(entry.plate) || row.atMs < entry.plate.createdAtMs ||
      !(!entry.decision ? ['keep', 'reject'].includes(row.action) :
        row.action === 'withdraw' || (entry.hidden ? row.action === 'show' : row.action === 'hide'))) {
      throw new ArtifactFailure('permission-denied')
    }
    if (commit) persist(row)
    if (row.action === 'keep') {
      entry.decision = { kind: 'keep-for-book', atMs: row.atMs, plateHash: row.hash }
      // The last explicit choice wins, even for simultaneous or out-of-order deliveries.
      entries.delete(row.id)
      entries.set(row.id, entry)
    } else if (row.action === 'withdraw' || row.action === 'reject') {
      entry.retired = true
      entry.retiredReason = row.action
    } else entry.hidden = row.action === 'hide'
    for (const [key, grant] of grants) if (grant.entry === entry) revoke(key)
  }
  function persist(row: Fact) {
    assertOpen()
    log ??= open()
    log.append(row)
    // Verify the chain, including the just-written row, before granting a new view.
    log.records()
  }
  for (const historical of options.history ?? []) {
    const row = keptIllustrationSchema.parse(historical)
    if (!isKept(row)) throw new ArtifactFailure('integrity-mismatch')
    insert({ ...row, historical: true, retired: false })
  }
  for (const row of log?.records() ?? []) {
    if (row.kind === 'candidate') insert({ plate: row.plate, historical: false, hidden: false, retired: false })
    else change(row, false)
  }

  function getGrant(client: string, key: string) {
    assertOpen()
    const grant = grants.get(key)
    if (!grant || grant.client !== client) return
    if (grant.expires <= clock.nowMs() || options.blocked() || !current(grant.entry)) {
      revoke(key)
      return
    }
    return grant
  }
  function view(client: string): IllustrationAlbumView | undefined {
    if (!entries.size || closed) return
    try {
      assertOpen()
      if (options.blocked()) { reset(); return }
      const visible: { entry: Entry; title: string }[] = []
      const selected = new Set<string>()
      const latest = new Set<string>()
      const latestSlot = new Set<string>()
      for (const entry of [...entries.values()].reverse()) {
        const title = current(entry)
        if (!title) continue
        visible.push({ entry, title })
        if (!entry.decision) continue
        const attr = entry.plate.attribution
        if (attr) {
          // Historical late plates never steal the current slot even after being kept.
          if (attr.placement === 'current-candidate') {
            const slotKey = `${attr.branchId}:${attr.slotId}`
            if (!latestSlot.has(slotKey)) {
              latestSlot.add(slotKey)
              selected.add(entry.plate.id)
            }
          }
        } else if (!latest.has(entry.plate.scene.visitId)) {
          latest.add(entry.plate.scene.visitId)
          selected.add(entry.plate.id)
        }
      }
      const count = Math.ceil(visible.length / ILLUSTRATION_PAGE_SIZE)
      const page = Math.min(pages.get(client) ?? 0, Math.max(0, count - 1))
      const start = page * ILLUSTRATION_PAGE_SIZE
      const slice = visible.slice(start, start + ILLUSTRATION_PAGE_SIZE)
      const now = clock.nowMs()
      const tickets = new Map<Entry, string>()
      for (const [key, grant] of grants) {
        if (grant.expires <= now || (grant.client === client && !slice.some(row => row.entry === grant.entry))) revoke(key)
        else if (grant.client === client) tickets.set(grant.entry, key)
      }
      if (!count) return
      const cards: IllustrationCard[] = slice.map(({ entry, title }) => {
        const { plate } = entry
        let viewToken = tickets.get(entry)
        if (!viewToken) {
          viewToken = 'illustration:' + randomUUID()
          grants.set(viewToken, { client, entry, next: 0, reviewed: false, expires: now + 300_000 })
        }
        const attr = plate.attribution
        return { id: plate.id, title, dayKey: clock.iso(plate.scene.atMs + 8 * 3600000).slice(0, 10),
          width: plate.width, height: plate.height, historical: entry.historical, hidden: entry.hidden, release: plate.release,
          status: !entry.decision ? 'candidate' : selected.has(plate.id) ? 'selected' : 'previous', viewToken,
          ...(plate.source === 'atelier-mock' || plate.source === 'atelier-local' || plate.source === 'atelier-external' ? { source: plate.source } : {}),
          ...(attr ? {
            placement: attr.placement,
            ...(attr.lateReason ? { lateReason: attr.lateReason } : {}),
            perspective: attr.perspective,
            branchId: attr.branchId,
            slotId: attr.slotId,
            sceneId: attr.sceneId,
            sceneRevision: attr.sceneRevision,
            intentGen: attr.intentGen,
          } : {}) }
      })
      return { page, pages: count, total: visible.length, cards }
    } catch { reset(); return }
  }
  return {
    view,
    stage(input: PlateInput, raw: Buffer, id = randomUUID() as string) {
      assertOpen()
      if (!options.review || options.blocked() || input.scene.atMs > clock.nowMs() || !options.title(input.scene)) throw new ArtifactFailure('permission-denied')
      if (entries.size >= MAX_ILLUSTRATIONS) throw new ArtifactFailure('quota-exhausted')
      if (entries.has(id)) throw new ArtifactFailure('conflict')
      const { clean, metadata } = cleanPlatePng(raw)
      const previous = [...entries.values()].findLast(entry => {
        if (!entry.decision || !current(entry)) return false
        if (input.attribution) {
          return entry.plate.attribution?.branchId === input.attribution.branchId
            && entry.plate.attribution?.slotId === input.attribution.slotId
        }
        return !entry.plate.attribution && entry.plate.scene.visitId === input.scene.visitId
      })
      const now = clock.nowMs()
      const plate = illustrationPlateSchema.parse({
        ...input,
        ...(input.attribution ? { attribution: input.attribution } : {}),
        id, previousId: previous?.plate.id ?? null, createdAtMs: now, ...metadata,
      })
      blobs().write({ id, version: 1, mime: 'image/png', sha256: plate.sha256, bytes: plate.bytes, title: '本书插画',
        usage: 'illustration', worldEffect: 'none', sources: [], createdAtMs: now, expiresAtMs: now + 1 }, clean)
      persist({ kind: 'candidate', plate })
      insert({ plate, historical: false, hidden: false, retired: false })
      return structuredClone(plate)
    },
    has(id: string) { assertOpen(); return entries.has(id) },
    statusOf(id: string): 'none' | 'candidate' | 'kept' | 'hidden' | 'rejected' | 'withdrawn' {
      assertOpen()
      const entry = entries.get(id)
      if (!entry) return 'none'
      if (entry.retired) return entry.retiredReason === 'withdraw' ? 'withdrawn' : 'rejected'
      if (!entry.decision) return 'candidate'
      return entry.hidden ? 'hidden' : 'kept'
    },
    command(command: IllustrationCommand, client: string): boolean {
      try {
        if (options.blocked()) return false
        if (command.type === 'illustration.page') {
          const album = view(client)
          if (!album || command.page >= album.pages) return false
          reset(client)
          pages.set(client, command.page)
          return true
        }
        const grant = getGrant(client, command.viewToken)
        if (!grant || grant.entry.historical) return false
        const { plate } = grant.entry
        if (command.action === 'keep') {
          if (!grant.reviewed || !readable(grant.entry)) return false
          read(grant.entry)
        }
        change({ kind: 'decision', id: plate.id, hash: plateHash(plate), atMs: clock.nowMs(), action: command.action }, true)
        return true
      } catch { return false }
    },
    readUser(raw: unknown, client: string): ArtifactUserRead {
      const parsed = artifactUserReadRequestSchema.safeParse(raw)
      if (!parsed.success) return { ok: false, error: 'invalid' }
      const { viewToken, offset } = parsed.data
      try {
        const grant = getGrant(client, viewToken)
        if (!grant || !readable(grant.entry)) return { ok: false, error: 'permission-denied' }
        const { plate } = grant.entry
        const saved = transfers.get(viewToken)
        if (offset && (offset !== grant.next || !saved)) return { ok: false, error: 'invalid' }
        const bytes = offset && saved ? saved : read(grant.entry)
        const end = Math.min(bytes.length, offset + ARTIFACT_CHUNK_BYTES)
        grant.next = end
        transfers.delete(viewToken)
        if (end < bytes.length) {
          if (transfers.size >= 2) transfers.delete(transfers.keys().next().value!)
          transfers.set(viewToken, bytes)
        } else grant.reviewed = true
        return { ok: true, mime: 'image/png', ref: { id: plate.id, sha256: plate.sha256 },
          offset, totalBytes: bytes.length, base64: bytes.subarray(offset, end).toString('base64') }
      } catch { revoke(viewToken); return { ok: false, error: 'integrity-mismatch' } }
    },
    archive() {
      assertOpen()
      const result: KeptIllustration[] = []
      for (const entry of entries.values()) if (entry.decision && !entry.retired) {
        if (entry.decision.atMs > clock.nowMs()) throw new ArtifactFailure('unavailable')
        if (!current(entry)) continue
        result.push({ plate: entry.plate, decision: entry.decision, hidden: entry.hidden })
      }
      return structuredClone(result)
    },
    releaseClient: (client: string) => reset(client),
    retire: () => reset(),
    close() { closed = true; reset() },
  }
}
export type IllustrationAlbum = ReturnType<typeof createIllustrationAlbum>
