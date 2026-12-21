import { createHash } from 'node:crypto'
import type {
  BookPageDayIndex,
  BookPageQuery,
  BookPageView,
  Daypart,
  PageActorCardView,
  PageArtifactCardView,
  PageNarrativeEntry,
  ResidentCrossWallDossier,
  ScheduleChronicleView,
  SpecimenRevisionEntry,
  SpecimenShelfEntry,
  TaoziAttendanceState,
  TaoziLiveStatus,
  TaoziOccupation,
  WorldDraftStage,
  WorldDraftSurfaceTrace,
  WorldDraftView,
  WorldInterludeSummary,
} from '../../../shared'
import type { Clock } from '../../clock'
import { deriveDaypart } from '../../clock/daypart'
import type { ResidentMindPort } from '../../model/task-ports'
import type {
  BetterSqliteWorldAdapter,
  ReconstructedWorldTables,
  SerializedWorldTables,
  WorldJournalChange,
  WorldJournalRead,
} from '../storage/world-sqlite'

export const WORLD_TICK_MS = 60_000
export const WORLD_DAY_MS = 86_400_000
export const WORLD_DAY_TICKS = 1440

export interface WorldConfigRecord {
  bookStartMs: number
  season: string
  weather: string
}

export interface WorldPlaceRecord {
  id: string
  label: string
  kind: 'room' | 'outdoor' | 'shop' | 'cafe'
  description: string
}

export interface WorldActorRecord {
  id: string
  defaultLabel: string
  dshManaged: boolean
  placeId: string
  occupation: TaoziOccupation
  attendance: TaoziAttendanceState
  lockAutonomousMove: boolean
  expectedReturnAtMs: number | null
  activitySummary: string
  whoFacet: string
  familiarPlacesFacet: string[]
  recentTraceFacet: string
  sharedHistoryFacet: Array<{ dayOfBook: number; summary: string }>
  firstMetDay: number | null
  canBorrowTerminal: boolean
  lastStepTick: number
}

export interface AppellationEntry {
  atTick: number
  dayOfBook: number
  label: string
  sourceEventId?: string
}

export interface WorldAppellationRecord {
  observerId: string
  actorId: string
  history: AppellationEntry[]
}

export interface WorldEntityRevision {
  revision: number
  atTick: number
  dayOfBook: number
  variant: string
  label: string
  note?: string
  witnessedBy: string[]
}

export interface WorldEntityRecord {
  id: string
  kind: 'artifact' | 'item'
  label: string
  placeId: string
  placeLabel: string
  acquiredTick: number
  acquiredDay: number
  visibility: 'public' | 'private_container'
  containerLabel?: string
  witnessedBy: string[]
  stateRevision: number
  artifactVariant: string
  originText: string
  revisions: WorldEntityRevision[]
}

export interface WorldEventRecord {
  id: string
  atTick: number
  dayOfBook: number
  dayKey: string
  kind: PageNarrativeEntry['kind']
  placeId: string
  placeLabel: string
  summary: string
  witnessIds: string[]
  actorId?: string
  visibility?: 'public' | 'private'
  privateDetails?: string[]
  isInterlude?: boolean
}

export interface WorldDraftRecord extends WorldDraftView {
  updatedAtTick: number
  committedTick?: number
}

export interface DueResidentWindow {
  actorId: string
  actor: WorldActorRecord
  place: WorldPlaceRecord
  preReads: WorldJournalRead[]
}

export interface ResidentStepProposal {
  actorId: string
  nextPlaceId: string
  summary: string
  traceNote: string
  witnessIds: string[]
  preReads: WorldJournalRead[]
  source: 'resident_mind' | 'deterministic_fallback'
}

export interface VisualMomentFacts {
  worldId: string
  branchId: string
  epoch: number
  dayOfBook: number
  dayKey: string
  atTick: number
  eventId: string | null
  sceneId: string
  sceneRevision: number
  observerId: string
  perspective: 'first_person' | 'third_person'
  placeId: string
  placeLabel: string
  daypart: Daypart
  weather: string
  actors: Array<{
    actorId: string
    appellationAtPage: string
    placeId: string
    visibleToObserver: boolean
    activitySummary: string
  }>
  entities: Array<{
    entityId: string
    labelAtPage: string
    stateRevision: number
    artifactVariant: string
    descriptionAtPage: string
    visibility: 'public' | 'private_container'
    containerLabel?: string
    witnessedBy: string[]
    establishedAtTick: number
  }>
  entries: WorldEventRecord[]
  worldDraft: WorldDraftRecord | null
}

const DEFAULT_PLACES: readonly WorldPlaceRecord[] = [
  { id: 'room', label: '房间', kind: 'room', description: '书桌、窗台与一盏暖黄台灯。' },
  { id: 'coast', label: '海堤', kind: 'outdoor', description: '风里带着潮气，石阶一直延伸到防波堤。' },
  { id: 'shop', label: '旧书店', kind: 'shop', description: '木门推开会响起清脆铃声，架上码着旧画册。' },
  { id: 'swing', label: '河湾秋千', kind: 'outdoor', description: '沿河绿树荫下有一架漆色微旧的木秋千。' },
  { id: 'cafe', label: '街角咖啡馆', kind: 'cafe', description: '靠窗有两张小木桌，常能闻到焙豆香。' },
]

function deterministicFloat(seed: string, salt: string): number {
  const hex = createHash('sha256').update(`${seed}:${salt}`).digest('hex').slice(0, 8)
  return parseInt(hex, 16) / 0x1_0000_0000
}

function serializeTables(tables: ReconstructedWorldTables): SerializedWorldTables {
  return {
    records: [...tables.records.entries()],
    versions: [...tables.versions.entries()],
  }
}

export function calendarDayKey(clock: Clock, atMs = clock.nowMs()): string {
  return clock.iso(atMs + 8 * 3_600_000).slice(0, 10)
}

export function wallMsToTick(wallMs: number, bookStartMs: number): number {
  return Math.max(0, Math.floor((wallMs - bookStartMs) / WORLD_TICK_MS))
}

export function dayOfBookForWallMs(wallMs: number, bookStartMs: number): number {
  return Math.max(1, Math.floor(Math.max(0, wallMs - bookStartMs) / WORLD_DAY_MS) + 1)
}

export function dayOfBookForTick(atTick: number): number {
  return Math.max(1, Math.floor(Math.max(0, atTick) / WORLD_DAY_TICKS) + 1)
}

/**
 * Core living-world simulation kernel backed directly by LCA's multi-branch CoW `world.sqlite`.
 * Enforces:
 * - Hard split: Taozi (`dshManaged: true`) is NEVER driven by `residentMind`.
 * - 3-stage lock-free resident stepping (`collectDue` -> `proposeAsync` -> `adjudicateAndCommit`).
 * - Observer-relative historical appellations & versioned specimen revisions (zero retroactive spoilers).
 * - Interactive pencil draft 3-record lifecycle (`sketch` -> `erase` -> `commit` + `surfaceTraces`).
 * - Single-pass zero-model offline interlude settlement.
 */
export class WorldKernelEngine {
  private readonly sqlite: BetterSqliteWorldAdapter
  private readonly clock: Clock
  private readonly getResidentMind: () => ResidentMindPort | null

  constructor(options: {
    sqlite: BetterSqliteWorldAdapter
    clock: Clock
    getResidentMind?: () => ResidentMindPort | null
  }) {
    this.sqlite = options.sqlite
    this.clock = options.clock
    this.getResidentMind = options.getResidentMind ?? (() => null)
    this.ensureGenesis()
  }

  get store(): BetterSqliteWorldAdapter {
    return this.sqlite
  }

  private ensureGenesis(): void {
    const branchId = this.sqlite.getActiveBranchId()
    const headSeq = this.sqlite.getLatestSeq(branchId)
    const state = this.sqlite.reconstructTablesAtSeq(headSeq, branchId)
    if (state.records.has('world:config') && state.records.has('actor:taozi')) return

    const nowMs = this.clock.nowMs()
    const dayKey = calendarDayKey(this.clock, nowMs)
    const atTick = this.sqlite.getCursor(branchId)
    const changes: WorldJournalChange[] = []

    const put = (key: string, value: unknown) => {
      if (state.records.has(key)) return
      changes.push([key, null, value])
      state.records.set(key, structuredClone(value))
      state.versions.set(key, (state.versions.get(key) ?? 0) + 1)
    }

    const config: WorldConfigRecord = {
      bookStartMs: nowMs,
      season: 'spring',
      weather: 'clear',
    }
    put('world:config', config)

    for (const place of DEFAULT_PLACES) {
      put(`place:${place.id}`, place)
    }

    const taozi: WorldActorRecord = {
      id: 'taozi',
      defaultLabel: '桃子',
      dshManaged: true,
      placeId: 'room',
      occupation: 'idle',
      attendance: 'none',
      lockAutonomousMove: false,
      expectedReturnAtMs: null,
      activitySummary: '在房间书桌边翻看今日手账',
      whoFacet: '与你同处一册的陪伴者，由主对话线自主表达与工作。',
      familiarPlacesFacet: ['房间', '海堤', '旧书店'],
      recentTraceFacet: '刚翻开这一册的新页。',
      sharedHistoryFacet: [],
      firstMetDay: 1,
      canBorrowTerminal: false,
      lastStepTick: atTick,
    }
    put('actor:taozi', taozi)

    const linwan: WorldActorRecord = {
      id: 'resident:linwan',
      defaultLabel: '那位女生',
      dshManaged: false,
      placeId: 'coast',
      occupation: 'idle',
      attendance: 'none',
      lockAutonomousMove: false,
      expectedReturnAtMs: null,
      activitySummary: '沿着海堤石阶慢慢走，手里夹着一本速写本',
      whoFacet: '常在海堤和旧书店一带出没的画画女生，安静却很有主见。',
      familiarPlacesFacet: ['海堤', '旧书店'],
      recentTraceFacet: '上午曾路过海堤防波堤。',
      sharedHistoryFacet: [],
      firstMetDay: null,
      canBorrowTerminal: true,
      lastStepTick: atTick,
    }
    put('actor:resident:linwan', linwan)

    const shopkeeper: WorldActorRecord = {
      id: 'resident:shopkeeper',
      defaultLabel: '旧书店店主',
      dshManaged: false,
      placeId: 'shop',
      occupation: 'idle',
      attendance: 'none',
      lockAutonomousMove: false,
      expectedReturnAtMs: null,
      activitySummary: '在旧书店柜台后整理刚拆封的画册',
      whoFacet: '守着街角旧书店的老掌柜，总记得哪几本书夹着旧书签。',
      familiarPlacesFacet: ['旧书店'],
      recentTraceFacet: '整理了一箱刚到的旧书与画片。',
      sharedHistoryFacet: [],
      firstMetDay: null,
      canBorrowTerminal: false,
      lastStepTick: atTick,
    }
    put('actor:resident:shopkeeper', shopkeeper)

    put('appellation:taozi:resident:linwan', {
      observerId: 'taozi',
      actorId: 'resident:linwan',
      history: [{ atTick: 0, dayOfBook: 1, label: '那位女生' }],
    } satisfies WorldAppellationRecord)

    put('appellation:taozi:resident:shopkeeper', {
      observerId: 'taozi',
      actorId: 'resident:shopkeeper',
      history: [{ atTick: 0, dayOfBook: 1, label: '旧书店店主' }],
    } satisfies WorldAppellationRecord)

    if (changes.length > 0) {
      const nextSeq = headSeq + 1
      const snapAfter = serializeTables(state)
      this.sqlite.appendRow({
        seq: nextSeq,
        id: `world:genesis:${branchId}`,
        at: atTick,
        domain: 'world',
        actor: 'system',
        summary: '世界册页初始化完成',
        reads: [],
        changes,
      }, snapAfter)
      this.sqlite.writeCheckpoint(nextSeq, atTick, snapAfter, branchId)
      this.sqlite.upsertPageIndex({
        branchId,
        dayOfBook: 1,
        dayKey,
        minSeq: nextSeq,
        maxSeq: nextSeq,
        minTick: atTick,
        maxTick: atTick,
        hasVisual: false,
        isInterlude: false,
      })
      this.sqlite.setSettledWallMs(nowMs)
    }
  }

  getCurrentTables(branchId?: string): ReconstructedWorldTables {
    const target = branchId ?? this.sqlite.getActiveBranchId()
    return this.sqlite.reconstructTablesAtSeq(this.sqlite.getLatestSeq(target), target)
  }

  getConfig(tables?: ReconstructedWorldTables): WorldConfigRecord {
    const state = tables ?? this.getCurrentTables()
    const cfg = state.records.get('world:config') as WorldConfigRecord | undefined
    return cfg ?? { bookStartMs: this.clock.nowMs(), season: 'spring', weather: 'clear' }
  }

  getCurrentTick(nowMs = this.clock.nowMs()): number {
    const cfg = this.getConfig()
    return Math.max(this.sqlite.getCursor(), wallMsToTick(nowMs, cfg.bookStartMs))
  }

  getCurrentDayOfBook(nowMs = this.clock.nowMs()): number {
    const cfg = this.getConfig()
    return Math.max(dayOfBookForWallMs(nowMs, cfg.bookStartMs), dayOfBookForTick(this.sqlite.getCursor()))
  }

  private commitAtomic(options: {
    id: string
    atTick: number
    dayOfBook: number
    dayKey: string
    domain: string
    actor?: string
    summary: string
    reads?: WorldJournalRead[]
    mutate: (state: ReconstructedWorldTables) => WorldJournalChange[]
    isInterlude?: boolean
    hasVisual?: boolean
  }): { seq: number; committed: boolean } {
    const branchId = this.sqlite.getActiveBranchId()
    const headSeq = this.sqlite.getLatestSeq(branchId)
    const state = this.sqlite.reconstructTablesAtSeq(headSeq, branchId)

    // Optimistic pre-read verification (Stage 3 OCC)
    for (const [key, expectedVersion] of options.reads ?? []) {
      const actualVersion = state.versions.get(key) ?? 0
      if (actualVersion !== expectedVersion) {
        return { seq: headSeq, committed: false }
      }
    }

    const changes = options.mutate(state)
    if (changes.length === 0) {
      return { seq: headSeq, committed: false }
    }

    for (const [key, _before, after] of changes) {
      if (after === undefined || after === null) {
        state.records.delete(key)
      } else {
        state.records.set(key, structuredClone(after))
      }
      state.versions.set(key, (state.versions.get(key) ?? 0) + 1)
    }

    const nextSeq = headSeq + 1
    const snapAfter = serializeTables(state)
    this.sqlite.appendRow({
      seq: nextSeq,
      id: options.id,
      at: options.atTick,
      domain: options.domain,
      actor: options.actor ?? null,
      summary: options.summary,
      reads: options.reads ?? [],
      changes,
    }, snapAfter)

    this.sqlite.upsertPageIndex({
      branchId,
      dayOfBook: options.dayOfBook,
      dayKey: options.dayKey,
      minSeq: nextSeq,
      maxSeq: nextSeq,
      minTick: options.atTick,
      maxTick: options.atTick,
      hasVisual: Boolean(options.hasVisual),
      isInterlude: Boolean(options.isInterlude),
    })
    return { seq: nextSeq, committed: true }
  }

  /**
   * Stage 1: Collect non-Taozi resident windows due to step at `nowTick`.
   * Taozi (`dshManaged: true`) is strictly excluded from `residentMind` stepping.
   */
  collectDue(nowTick: number, minIntervalTicks = 60, branchId?: string): DueResidentWindow[] {
    const state = this.getCurrentTables(branchId)
    const due: DueResidentWindow[] = []
    for (const [key, value] of state.records.entries()) {
      if (!key.startsWith('actor:')) continue
      const actor = value as WorldActorRecord
      if (actor.dshManaged || actor.id === 'taozi') continue
      if (nowTick - actor.lastStepTick < minIntervalTicks) continue
      const place = (state.records.get(`place:${actor.placeId}`) as WorldPlaceRecord | undefined) ?? DEFAULT_PLACES[0]
      due.push({
        actorId: actor.id,
        actor: structuredClone(actor),
        place: structuredClone(place),
        preReads: [[key, state.versions.get(key) ?? 0]],
      })
    }
    return due
  }

  /**
   * Stage 2: Propose resident actions completely OUTSIDE any SQLite write lock.
   * Uses `residentMind` when online and configured; degrades cleanly to deterministic `world_seed`
   * ambient motion when offline/unconfigured/budget-limited.
   */
  async proposeAsync(
    windows: readonly DueResidentWindow[],
    options: { nowTick: number; dayOfBook: number; online: boolean; signal: AbortSignal },
  ): Promise<ResidentStepProposal[]> {
    const proposals: ResidentStepProposal[] = []
    const seed = this.sqlite.getWorldSeed()
    const mind = options.online ? this.getResidentMind() : null
    const outdoorPlaces = ['coast', 'shop', 'swing', 'cafe']

    for (const win of windows) {
      if (options.signal.aborted) break
      let proposal: ResidentStepProposal | null = null

      if (mind) {
        try {
          const raw = await mind.completeJson({
            actorId: win.actorId,
            bucket: 'autonomous',
            maxOutputTokens: 256,
            signal: options.signal,
            systemPrompt: [
              '你是生活世界里的配角居民心智（绝不是主陪伴者桃子）。',
              '只输出严格 JSON：{"nextPlaceId":"coast|shop|swing|cafe","summary":"一句不超过48字的当刻动作","traceNote":"一句不超过36字的近期痕迹"}。',
              '禁止出现任何系统元话语、分数或越界操作。',
            ].join('\n'),
            userInput: {
              actorId: win.actorId,
              currentPlace: win.place.label,
              who: win.actor.whoFacet,
              familiarPlaces: win.actor.familiarPlacesFacet,
              dayOfBook: options.dayOfBook,
              atTick: options.nowTick,
            },
          })
          if (raw && typeof raw === 'object') {
            const obj = raw as Record<string, unknown>
            const nextPlaceId = typeof obj.nextPlaceId === 'string' && outdoorPlaces.includes(obj.nextPlaceId)
              ? obj.nextPlaceId
              : win.actor.placeId
            const summary = typeof obj.summary === 'string' && obj.summary.trim().length > 0
              ? obj.summary.trim().slice(0, 80)
              : null
            const traceNote = typeof obj.traceNote === 'string' && obj.traceNote.trim().length > 0
              ? obj.traceNote.trim().slice(0, 60)
              : summary
            if (summary && traceNote) {
              proposal = {
                actorId: win.actorId,
                nextPlaceId,
                summary,
                traceNote,
                witnessIds: [win.actorId],
                preReads: win.preReads,
                source: 'resident_mind',
              }
            }
          }
        } catch {
          // Graceful fallback to deterministic ambient progression when model/quota fails.
        }
      }

      if (!proposal) {
        const roll = deterministicFloat(seed, `${win.actorId}:${options.dayOfBook}:${options.nowTick}`)
        const nextPlaceId = win.actorId === 'resident:shopkeeper'
          ? 'shop'
          : outdoorPlaces[Math.floor(roll * outdoorPlaces.length) % outdoorPlaces.length]
        const placeLabel = DEFAULT_PLACES.find(p => p.id === nextPlaceId)?.label ?? nextPlaceId
        proposal = {
          actorId: win.actorId,
          nextPlaceId,
          summary: `${win.actor.defaultLabel}在${placeLabel}停留了一会儿。`,
          traceNote: `曾在${placeLabel}出现过。`,
          witnessIds: [win.actorId],
          preReads: win.preReads,
          source: 'deterministic_fallback',
        }
      }

      proposals.push(proposal)
    }

    return proposals
  }

  /**
   * Stage 3: Adjudicate proposals with OCC version checks and commit atomically.
   */
  adjudicateAndCommit(
    proposals: readonly ResidentStepProposal[],
    options: { nowTick: number; dayOfBook: number; dayKey: string },
  ): Array<{ actorId: string; committed: boolean; eventId?: string }> {
    const results: Array<{ actorId: string; committed: boolean; eventId?: string }> = []
    for (const prop of proposals) {
      const eventId = `ev:resident:${prop.actorId}:${options.nowTick}`
      const outcome = this.commitAtomic({
        id: eventId,
        atTick: options.nowTick,
        dayOfBook: options.dayOfBook,
        dayKey: options.dayKey,
        domain: 'resident_step',
        actor: prop.actorId,
        summary: prop.summary,
        reads: prop.preReads,
        mutate: (state) => {
          const actorKey = `actor:${prop.actorId}`
          const current = state.records.get(actorKey) as WorldActorRecord | undefined
          if (!current || current.dshManaged) return []
          const place = (state.records.get(`place:${prop.nextPlaceId}`) as WorldPlaceRecord | undefined) ?? DEFAULT_PLACES[0]
          const taozi = state.records.get('actor:taozi') as WorldActorRecord | undefined
          const taoziCoPresent = Boolean(taozi && taozi.placeId === prop.nextPlaceId)
          const witnessIds = [...new Set([...prop.witnessIds, ...(taoziCoPresent ? ['taozi'] : [])])]
          const nextActor: WorldActorRecord = {
            ...current,
            placeId: prop.nextPlaceId,
            activitySummary: prop.summary,
            recentTraceFacet: prop.traceNote,
            lastStepTick: options.nowTick,
            firstMetDay: current.firstMetDay ?? (taoziCoPresent ? options.dayOfBook : null),
            sharedHistoryFacet: taoziCoPresent
              ? [...current.sharedHistoryFacet.slice(-11), { dayOfBook: options.dayOfBook, summary: prop.summary }]
              : current.sharedHistoryFacet,
          }
          const ev: WorldEventRecord = {
            id: eventId,
            atTick: options.nowTick,
            dayOfBook: options.dayOfBook,
            dayKey: options.dayKey,
            kind: taoziCoPresent ? 'encounter' : 'scene',
            placeId: place.id,
            placeLabel: place.label,
            summary: prop.summary,
            witnessIds,
            actorId: prop.actorId,
            visibility: 'public',
          }
          return [
            [actorKey, current, nextActor],
            [`event:${eventId}`, null, ev],
          ]
        },
      })
      results.push({ actorId: prop.actorId, committed: outcome.committed, ...(outcome.committed ? { eventId } : {}) })
    }
    return results
  }

  async stepResidentsOnce(options: {
    nowTick: number
    dayOfBook: number
    dayKey: string
    online: boolean
    signal: AbortSignal
    minIntervalTicks?: number
  }): Promise<Array<{ actorId: string; committed: boolean; eventId?: string }>> {
    const due = this.collectDue(options.nowTick, options.minIntervalTicks ?? 60)
    if (due.length === 0) {
      this.sqlite.advanceIdleCursor(options.nowTick)
      return []
    }
    const proposals = await this.proposeAsync(due, {
      nowTick: options.nowTick,
      dayOfBook: options.dayOfBook,
      online: options.online,
      signal: options.signal,
    })
    return this.adjudicateAndCommit(proposals, {
      nowTick: options.nowTick,
      dayOfBook: options.dayOfBook,
      dayKey: options.dayKey,
    })
  }

  /** Update Taozi's host-owned state (in-situ Pomodoro co-focus, attendance, location). */
  updateTaoziState(
    patch: Partial<Pick<WorldActorRecord, 'placeId' | 'occupation' | 'attendance' | 'lockAutonomousMove' | 'expectedReturnAtMs' | 'activitySummary'>>,
    options: { atTick: number; dayOfBook: number; dayKey: string; reason: string; recordEvent?: boolean },
  ): TaoziLiveStatus {
    const id = `taozi:${options.reason}:${options.atTick}:${this.sqlite.getLatestSeq() + 1}`
    this.commitAtomic({
      id,
      atTick: options.atTick,
      dayOfBook: options.dayOfBook,
      dayKey: options.dayKey,
      domain: 'taozi_state',
      actor: 'taozi',
      summary: options.reason,
      mutate: (state) => {
        const current = state.records.get('actor:taozi') as WorldActorRecord | undefined
        if (!current) return []
        const next: WorldActorRecord = {
          ...current,
          ...patch,
          id: 'taozi',
          dshManaged: true,
        }
        const changes: WorldJournalChange[] = [['actor:taozi', current, next]]
        if (options.recordEvent) {
          const place = (state.records.get(`place:${next.placeId}`) as WorldPlaceRecord | undefined) ?? DEFAULT_PLACES[0]
          const ev: WorldEventRecord = {
            id: `ev:${id}`,
            atTick: options.atTick,
            dayOfBook: options.dayOfBook,
            dayKey: options.dayKey,
            kind: 'scene',
            placeId: place.id,
            placeLabel: place.label,
            summary: next.activitySummary,
            witnessIds: ['taozi', 'user'],
            actorId: 'taozi',
            visibility: 'public',
          }
          changes.push([`event:${ev.id}`, null, ev])
        }
        return changes
      },
    })
    return this.getTaoziStatus()
  }

  getTaoziStatus(tables?: ReconstructedWorldTables): TaoziLiveStatus {
    const state = tables ?? this.getCurrentTables()
    const taozi = state.records.get('actor:taozi') as WorldActorRecord | undefined
    const placeId = taozi?.placeId ?? 'room'
    const place = state.records.get(`place:${placeId}`) as WorldPlaceRecord | undefined
    return {
      placeId,
      placeLabel: place?.label ?? placeId,
      inRoom: placeId === 'room',
      expectedReturnAtMs: taozi?.expectedReturnAtMs ?? null,
      occupation: taozi?.occupation ?? 'idle',
      attendance: taozi?.attendance ?? 'none',
      activitySummary: taozi?.activitySummary ?? '在书桌边安静陪着你',
    }
  }

  /** Observer-relative appellation update (e.g. Day 13 '那位女生' -> Day 68 '晴汐'). */
  setAppellation(input: {
    observerId: string
    actorId: string
    label: string
    atTick: number
    dayOfBook: number
    dayKey: string
    sourceEventId?: string
  }): void {
    const key = `appellation:${input.observerId}:${input.actorId}`
    this.commitAtomic({
      id: `appellation:${input.observerId}:${input.actorId}:${input.atTick}:${this.sqlite.getLatestSeq() + 1}`,
      atTick: input.atTick,
      dayOfBook: input.dayOfBook,
      dayKey: input.dayKey,
      domain: 'appellation',
      actor: input.observerId,
      summary: `记住称呼：${input.label}`,
      mutate: (state) => {
        const prior = (state.records.get(key) as WorldAppellationRecord | undefined) ?? {
          observerId: input.observerId,
          actorId: input.actorId,
          history: [],
        }
        const history = [...prior.history, {
          atTick: input.atTick,
          dayOfBook: input.dayOfBook,
          label: input.label,
          ...(input.sourceEventId ? { sourceEventId: input.sourceEventId } : {}),
        }].sort((a, b) => a.atTick - b.atTick)
        const next: WorldAppellationRecord = { ...prior, history }
        const changes: WorldJournalChange[] = [[key, prior, next]]
        const actorKey = `actor:${input.actorId}`
        const actor = state.records.get(actorKey) as WorldActorRecord | undefined
        if (actor && actor.firstMetDay === null) {
          changes.push([actorKey, actor, { ...actor, firstMetDay: input.dayOfBook }])
        }
        return changes
      },
    })
  }

  resolveAppellationAt(
    observerId: string,
    actorId: string,
    atTick: number,
    headTables?: ReconstructedWorldTables,
  ): { appellationAtPage: string; todayMarginalia?: { recognizedLabel: string; recognizedDay: number } } {
    const latestState = headTables ?? this.getCurrentTables()
    const record = latestState.records.get(`appellation:${observerId}:${actorId}`) as WorldAppellationRecord | undefined
    const actor = latestState.records.get(`actor:${actorId}`) as WorldActorRecord | undefined
    const fallbackLabel = actor?.defaultLabel ?? actorId
    if (!record || record.history.length === 0) {
      return { appellationAtPage: fallbackLabel }
    }
    const validAtPage = record.history.filter(entry => entry.atTick <= atTick)
    const atPage = validAtPage.at(-1)
    const latest = record.history.at(-1)!
    const appellationAtPage = atPage?.label ?? record.history[0].label ?? fallbackLabel
    const todayMarginalia = latest.atTick > atTick && latest.label !== appellationAtPage
      ? { recognizedLabel: latest.label, recognizedDay: latest.dayOfBook }
      : undefined
    return { appellationAtPage, ...(todayMarginalia ? { todayMarginalia } : {}) }
  }

  /** Record or update an entity/specimen with strict revision history & epistemic visibility. */
  recordSpecimenRevision(input: {
    entityId: string
    label: string
    placeId: string
    atTick: number
    dayOfBook: number
    dayKey: string
    variant: string
    note?: string
    visibility?: 'public' | 'private_container'
    containerLabel?: string
    witnessedBy: readonly string[]
  }): WorldEntityRecord {
    const key = `entity:${input.entityId}`
    this.commitAtomic({
      id: `entity:${input.entityId}:rev:${input.atTick}:${this.sqlite.getLatestSeq() + 1}`,
      atTick: input.atTick,
      dayOfBook: input.dayOfBook,
      dayKey: input.dayKey,
      domain: 'entity',
      actor: input.witnessedBy[0] ?? 'system',
      summary: input.note ?? `${input.label}（${input.variant}）`,
      mutate: (state) => {
        const place = state.records.get(`place:${input.placeId}`) as WorldPlaceRecord | undefined
        const placeLabel = place?.label ?? input.placeId
        const prior = state.records.get(key) as WorldEntityRecord | undefined
        const nextRevision = (prior?.stateRevision ?? 0) + 1
        const revisionEntry: WorldEntityRevision = {
          revision: nextRevision,
          atTick: input.atTick,
          dayOfBook: input.dayOfBook,
          variant: input.variant,
          label: input.label,
          ...(input.note ? { note: input.note } : {}),
          witnessedBy: [...new Set(input.witnessedBy)],
        }
        const next: WorldEntityRecord = prior
          ? {
              ...prior,
              label: input.label,
              placeId: input.placeId,
              placeLabel,
              visibility: input.visibility ?? prior.visibility,
              ...(input.containerLabel !== undefined ? { containerLabel: input.containerLabel } : {}),
              witnessedBy: [...new Set([...prior.witnessedBy, ...input.witnessedBy])],
              stateRevision: nextRevision,
              artifactVariant: input.variant,
              revisions: [...prior.revisions, revisionEntry],
            }
          : {
              id: input.entityId,
              kind: 'artifact',
              label: input.label,
              placeId: input.placeId,
              placeLabel,
              acquiredTick: input.atTick,
              acquiredDay: input.dayOfBook,
              visibility: input.visibility ?? 'public',
              ...(input.containerLabel ? { containerLabel: input.containerLabel } : {}),
              witnessedBy: [...new Set(input.witnessedBy)],
              stateRevision: 1,
              artifactVariant: input.variant,
              originText: input.note ?? `${placeLabel}的${input.label}`,
              revisions: [revisionEntry],
            }
        return [[key, prior ?? null, next]]
      },
    })
    return this.getCurrentTables().records.get(key) as WorldEntityRecord
  }

  /** Record a narrative event on the timeline. */
  recordEvent(input: Omit<WorldEventRecord, 'placeLabel'> & { placeLabel?: string }): WorldEventRecord {
    const state = this.getCurrentTables()
    const place = state.records.get(`place:${input.placeId}`) as WorldPlaceRecord | undefined
    const event: WorldEventRecord = {
      ...input,
      placeLabel: input.placeLabel ?? place?.label ?? input.placeId,
    }
    this.commitAtomic({
      id: `event:${event.id}`,
      atTick: event.atTick,
      dayOfBook: event.dayOfBook,
      dayKey: event.dayKey,
      domain: 'event',
      actor: event.actorId ?? 'system',
      summary: event.summary,
      isInterlude: Boolean(event.isInterlude),
      mutate: () => [[`event:${event.id}`, null, event]],
    })
    return event
  }

  /** Interactive Pencil Draft 3-record contract: sketch -> erase -> commit -> surface trace. */
  sketchDraft(input: {
    draftId?: string
    placeId: string
    label: string
    note?: string
    atTick: number
    dayOfBook: number
    dayKey: string
  }): WorldDraftRecord {
    const draftId = input.draftId ?? `draft:${input.placeId}:${input.dayOfBook}`
    const key = `draft:${draftId}`
    const record: WorldDraftRecord = {
      draftId,
      placeId: input.placeId,
      label: input.label,
      stage: 'pencil_draft',
      surfaceTraces: [],
      witnessedByObserver: false,
      ...(input.note ? { note: input.note } : {}),
      updatedAtTick: input.atTick,
    }
    this.commitAtomic({
      id: `draft:sketch:${draftId}:${input.atTick}:${this.sqlite.getLatestSeq() + 1}`,
      atTick: input.atTick,
      dayOfBook: input.dayOfBook,
      dayKey: input.dayKey,
      domain: 'world_draft',
      actor: 'user',
      summary: `铅笔起稿：${input.label}`,
      mutate: (state) => {
        const prior = state.records.get(key) ?? null
        const ev: WorldEventRecord = {
          id: `ev:draft:sketch:${draftId}:${input.atTick}`,
          atTick: input.atTick,
          dayOfBook: input.dayOfBook,
          dayKey: input.dayKey,
          kind: 'draft',
          placeId: input.placeId,
          placeLabel: (state.records.get(`place:${input.placeId}`) as WorldPlaceRecord | undefined)?.label ?? input.placeId,
          summary: `用铅笔在页边轻轻勾出「${input.label}」（草稿未定稿）。`,
          witnessIds: ['user'],
          visibility: 'public',
        }
        return [
          [key, prior, record],
          [`event:${ev.id}`, null, ev],
        ]
      },
    })
    return record
  }

  eraseDraft(input: { draftId: string; atTick: number; dayOfBook: number; dayKey: string }): WorldDraftRecord | null {
    const key = `draft:${input.draftId}`
    let updated: WorldDraftRecord | null = null
    this.commitAtomic({
      id: `draft:erase:${input.draftId}:${input.atTick}:${this.sqlite.getLatestSeq() + 1}`,
      atTick: input.atTick,
      dayOfBook: input.dayOfBook,
      dayKey: input.dayKey,
      domain: 'world_draft',
      actor: 'user',
      summary: `橡皮擦去草稿`,
      mutate: (state) => {
        const prior = state.records.get(key) as WorldDraftRecord | undefined
        if (!prior || prior.stage === 'committed') return []
        updated = {
          ...prior,
          stage: 'blank',
          surfaceTraces: [],
          witnessedByObserver: false,
          updatedAtTick: input.atTick,
        }
        return [[key, prior, updated]]
      },
    })
    return updated
  }

  commitDraft(input: {
    draftId: string
    atTick: number
    dayOfBook: number
    dayKey: string
    actorId?: string
  }): WorldDraftRecord | null {
    const key = `draft:${input.draftId}`
    let updated: WorldDraftRecord | null = null
    this.commitAtomic({
      id: `draft:commit:${input.draftId}:${input.atTick}:${this.sqlite.getLatestSeq() + 1}`,
      atTick: input.atTick,
      dayOfBook: input.dayOfBook,
      dayKey: input.dayKey,
      domain: 'world_draft',
      actor: input.actorId ?? 'user',
      summary: `定稿落笔`,
      mutate: (state) => {
        const prior = state.records.get(key) as WorldDraftRecord | undefined
        if (!prior || prior.stage !== 'pencil_draft') return []
        updated = {
          ...prior,
          stage: 'committed',
          committedDay: input.dayOfBook,
          committedTick: input.atTick,
          committedByActorId: input.actorId ?? 'user',
          updatedAtTick: input.atTick,
        }
        const placeLabel = (state.records.get(`place:${prior.placeId}`) as WorldPlaceRecord | undefined)?.label ?? prior.placeId
        const ev: WorldEventRecord = {
          id: `ev:draft:commit:${input.draftId}:${input.atTick}`,
          atTick: input.atTick,
          dayOfBook: input.dayOfBook,
          dayKey: input.dayKey,
          kind: 'draft',
          placeId: prior.placeId,
          placeLabel,
          summary: `「${prior.label}」在${placeLabel}正式定稿落成。`,
          witnessIds: ['user'],
          visibility: 'public',
        }
        return [
          [key, prior, updated],
          [`event:${ev.id}`, null, ev],
        ]
      },
    })
    return updated
  }

  recordDraftTrace(input: {
    draftId: string
    trace: WorldDraftSurfaceTrace
    witnessedByTaozi: boolean
    atTick: number
    dayOfBook: number
    dayKey: string
    summary?: string
  }): WorldDraftRecord | null {
    const key = `draft:${input.draftId}`
    let updated: WorldDraftRecord | null = null
    this.commitAtomic({
      id: `draft:trace:${input.draftId}:${input.trace}:${input.atTick}:${this.sqlite.getLatestSeq() + 1}`,
      atTick: input.atTick,
      dayOfBook: input.dayOfBook,
      dayKey: input.dayKey,
      domain: 'world_draft',
      actor: input.witnessedByTaozi ? 'taozi' : 'system',
      summary: input.summary ?? `小路留痕：${input.trace}`,
      mutate: (state) => {
        const prior = state.records.get(key) as WorldDraftRecord | undefined
        if (!prior || prior.stage !== 'committed') return []
        const nextTraces = [...new Set([...prior.surfaceTraces, input.trace])]
        updated = {
          ...prior,
          surfaceTraces: nextTraces,
          witnessedByObserver: Boolean(prior.witnessedByObserver || input.witnessedByTaozi),
          updatedAtTick: input.atTick,
        }
        const placeLabel = (state.records.get(`place:${prior.placeId}`) as WorldPlaceRecord | undefined)?.label ?? prior.placeId
        const traceText = input.summary ?? (input.trace === 'rain_puddle'
          ? `一场雨后，${prior.label}低洼处积了几汪水洼。`
          : `沿${prior.label}石阶留下了浅浅的脚印。`)
        const ev: WorldEventRecord = {
          id: `ev:draft:trace:${input.draftId}:${input.trace}:${input.atTick}`,
          atTick: input.atTick,
          dayOfBook: input.dayOfBook,
          dayKey: input.dayKey,
          kind: 'draft',
          placeId: prior.placeId,
          placeLabel,
          summary: traceText,
          witnessIds: input.witnessedByTaozi ? ['taozi'] : [],
          visibility: 'public',
        }
        return [
          [key, prior, updated],
          [`event:${ev.id}`, null, ev],
        ]
      },
    })
    return updated
  }

  /**
   * Single-pass zero-model offline interlude settlement (L1 macro ceiling).
   * Never invokes any LLM; explicitly supports quiet whitespace when nothing notable occurred.
   */
  settleOfflineInterlude(input: {
    fromWallMs: number
    toWallMs: number
    allowQuiet?: boolean
  }): WorldInterludeSummary | null {
    const gapMs = input.toWallMs - input.fromWallMs
    if (gapMs < 12 * 3_600_000) return null
    const cfg = this.getConfig()
    const fromTick = wallMsToTick(input.fromWallMs, cfg.bookStartMs)
    const untilTick = wallMsToTick(input.toWallMs, cfg.bookStartMs)
    const fromDayKey = calendarDayKey(this.clock, input.fromWallMs)
    const untilDayKey = calendarDayKey(this.clock, input.toWallMs)
    const gapDays = Math.max(1, Math.floor(gapMs / WORLD_DAY_MS))
    const seed = this.sqlite.getWorldSeed()
    const interludeId = `interlude:${fromDayKey}:${untilDayKey}:${untilTick}`

    const stateNow = this.getCurrentTables()
    if (stateNow.records.has(`interlude:${interludeId}`)) {
      return stateNow.records.get(`interlude:${interludeId}`) as WorldInterludeSummary
    }

    const roll = deterministicFloat(seed, `interlude:${fromDayKey}:${untilDayKey}`)
    const quiet = Boolean(input.allowQuiet !== false && gapDays <= 1 && roll < 0.35)
    const entries: WorldInterludeSummary['entries'] = quiet ? [] : (() => {
      const count = Math.min(3, Math.max(1, Math.ceil(gapDays / 2)))
      const places = DEFAULT_PLACES.filter(p => p.id !== 'room')
      const out: Array<WorldInterludeSummary['entries'][number]> = []
      for (let i = 0; i < count; i++) {
        const sliceMs = input.fromWallMs + Math.round(((i + 1) / (count + 1)) * gapMs)
        const dKey = calendarDayKey(this.clock, sliceMs)
        const dBook = dayOfBookForWallMs(sliceMs, cfg.bookStartMs)
        const place = places[Math.floor(deterministicFloat(seed, `interlude:${interludeId}:${i}`) * places.length) % places.length]
        out.push({
          id: `${interludeId}:entry:${i + 1}`,
          dayOfBook: dBook,
          dayKey: dKey,
          placeLabel: place.label,
          summary: `离席间某日，${place.label}风平浪静，留下一行简短见闻。`,
          witnessedByTaozi: true,
        })
      }
      return out
    })()

    const summary: WorldInterludeSummary = {
      id: interludeId,
      fromDayKey,
      untilDayKey,
      fromTick,
      untilTick,
      quiet,
      entries,
    }

    const endDay = dayOfBookForWallMs(input.toWallMs, cfg.bookStartMs)
    this.commitAtomic({
      id: `settle:${interludeId}`,
      atTick: untilTick,
      dayOfBook: endDay,
      dayKey: untilDayKey,
      domain: 'interlude',
      actor: 'system',
      summary: quiet ? '离席期间风平浪静，留白一页。' : `离席间册页简记（${entries.length} 条）`,
      isInterlude: true,
      mutate: () => {
        const changes: WorldJournalChange[] = [[`interlude:${interludeId}`, null, summary]]
        for (const item of entries) {
          const ev: WorldEventRecord = {
            id: item.id,
            atTick: Math.min(untilTick, Math.max(fromTick, (item.dayOfBook - 1) * WORLD_DAY_TICKS + 720)),
            dayOfBook: item.dayOfBook,
            dayKey: item.dayKey,
            kind: 'interlude',
            placeId: DEFAULT_PLACES.find(p => p.label === item.placeLabel)?.id ?? 'coast',
            placeLabel: item.placeLabel,
            summary: item.summary,
            witnessIds: item.witnessedByTaozi ? ['taozi'] : [],
            visibility: 'public',
            isInterlude: true,
          }
          changes.push([`event:${ev.id}`, null, ev])
        }
        return changes
      },
    })
    this.sqlite.setSettledWallMs(input.toWallMs)
    return summary
  }

  /** Export clean point-in-time facts for `readBookPage` and Phase 3's 4-gate `VisualCompiler`. */
  exportVisualFacts(query: BookPageQuery = {}): VisualMomentFacts {
    const scope = this.sqlite.getScope(query.branchId)
    const branchId = scope.branch
    const headTables = this.getCurrentTables(branchId)
    const cfg = this.getConfig(headTables)
    const indexRows = this.sqlite.listPageIndex(branchId)
    const headTick = Math.max(this.sqlite.getCursor(branchId), wallMsToTick(this.clock.nowMs(), cfg.bookStartMs))

    let targetTick = query.atTick
    let targetDay = query.dayOfBook
    let targetDayKey = query.dayKey
    let targetEventId: string | null = query.eventId ?? null

    if (targetEventId) {
      const ev = headTables.records.get(`event:${targetEventId}`) as WorldEventRecord | undefined
      if (ev) {
        targetTick = ev.atTick
        targetDay = ev.dayOfBook
        targetDayKey = ev.dayKey
      }
    }
    if (targetTick === undefined && targetDay !== undefined) {
      const idx = indexRows.find(row => row.dayOfBook === targetDay)
      targetTick = idx ? idx.maxTick : Math.min(headTick, targetDay * WORLD_DAY_TICKS - 1)
      targetDayKey = targetDayKey ?? idx?.dayKey
    }
    if (targetTick === undefined && targetDayKey !== undefined) {
      const idx = indexRows.find(row => row.dayKey === targetDayKey)
      targetTick = idx ? idx.maxTick : headTick
      targetDay = targetDay ?? idx?.dayOfBook
    }
    if (targetTick === undefined) {
      targetTick = headTick
    }

    const atTick = Math.max(0, Math.min(targetTick, headTick))
    const momentTables = atTick >= this.sqlite.getCursor(branchId)
      ? headTables
      : this.sqlite.reconstructTablesAt(atTick, branchId)
    const dayOfBook = targetDay ?? dayOfBookForTick(atTick)
    const dayKey = targetDayKey
      ?? indexRows.find(r => r.dayOfBook === dayOfBook)?.dayKey
      ?? calendarDayKey(this.clock, cfg.bookStartMs + (dayOfBook - 1) * WORLD_DAY_MS)
    const observerId = query.observerId ?? 'taozi'

    const taozi = (momentTables.records.get('actor:taozi') as WorldActorRecord | undefined)
      ?? (headTables.records.get('actor:taozi') as WorldActorRecord | undefined)
    const momentEvents = [...momentTables.records.entries()]
      .filter(([k]) => k.startsWith('event:'))
      .map(([, v]) => v as WorldEventRecord)
      .filter(ev => ev.atTick <= atTick && ev.dayOfBook === dayOfBook)
      .sort((a, b) => a.atTick - b.atTick)

    const anchorEvent = (targetEventId ? momentEvents.find(ev => ev.id === targetEventId) : momentEvents.at(-1)) ?? null
    const placeId = anchorEvent?.placeId ?? taozi?.placeId ?? 'room'
    const place = (momentTables.records.get(`place:${placeId}`) as WorldPlaceRecord | undefined) ?? DEFAULT_PLACES[0]

    const actors: VisualMomentFacts['actors'] = []
    for (const [k, v] of momentTables.records.entries()) {
      if (!k.startsWith('actor:')) continue
      const actor = v as WorldActorRecord
      const resolved = this.resolveAppellationAt(observerId, actor.id, atTick, headTables)
      actors.push({
        actorId: actor.id,
        appellationAtPage: actor.id === 'taozi' ? actor.defaultLabel : resolved.appellationAtPage,
        placeId: actor.placeId,
        visibleToObserver: actor.placeId === placeId && (actor.id !== observerId),
        activitySummary: actor.activitySummary,
      })
    }

    const entities: VisualMomentFacts['entities'] = []
    for (const [k, v] of momentTables.records.entries()) {
      if (!k.startsWith('entity:')) continue
      const entity = v as WorldEntityRecord
      const validRevs = (entity.revisions ?? []).filter(r => r.atTick <= atTick)
      if (validRevs.length === 0 && entity.acquiredTick > atTick) continue
      const rev = validRevs.at(-1)
      entities.push({
        entityId: entity.id,
        labelAtPage: rev?.label ?? entity.label,
        stateRevision: rev?.revision ?? entity.stateRevision,
        artifactVariant: rev?.variant ?? entity.artifactVariant,
        descriptionAtPage: rev?.note ?? entity.originText,
        visibility: entity.visibility ?? 'public',
        ...(entity.containerLabel ? { containerLabel: entity.containerLabel } : {}),
        witnessedBy: rev?.witnessedBy ?? entity.witnessedBy ?? ['taozi'],
        establishedAtTick: rev?.atTick ?? entity.acquiredTick ?? 0,
      })
    }

    const drafts = [...momentTables.records.entries()]
      .filter(([k]) => k.startsWith('draft:'))
      .map(([, v]) => v as WorldDraftRecord)
      .filter(d => d.updatedAtTick <= atTick && (d.placeId === placeId || d.stage !== 'blank'))
      .sort((a, b) => b.updatedAtTick - a.updatedAtTick)

    const approxWallMs = cfg.bookStartMs + atTick * WORLD_TICK_MS
    const daypart = deriveDaypart(approxWallMs)

    return {
      worldId: scope.world,
      branchId,
      epoch: scope.epoch,
      dayOfBook,
      dayKey,
      atTick,
      eventId: anchorEvent?.id ?? null,
      sceneId: `scene:${placeId}:d${dayOfBook}:${anchorEvent?.id ?? 'ambient'}`,
      sceneRevision: Math.max(1, momentTables.atSeq),
      observerId,
      perspective: observerId === 'taozi' ? 'first_person' : 'third_person',
      placeId,
      placeLabel: place.label,
      daypart,
      weather: cfg.weather,
      actors,
      entities,
      entries: momentEvents,
      worldDraft: drafts[0] ?? null,
    }
  }

  /** Build a dual-time `BookPageView` with observer-relative appellations & non-spoiling artifact revisions. */
  buildBookPage(
    query: BookPageQuery = {},
    buildVisualSlot?: (facts: VisualMomentFacts) => import('../../../shared').PageVisualSlot | undefined,
  ): BookPageView {
    const facts = this.exportVisualFacts(query)
    const headTables = this.getCurrentTables(facts.branchId)
    const headTick = Math.max(this.sqlite.getCursor(facts.branchId), this.getCurrentTick())
    const indexRows = this.sqlite.listPageIndex(facts.branchId)
    const availableDays: BookPageDayIndex[] = indexRows.length > 0
      ? indexRows.map(row => ({
          dayOfBook: row.dayOfBook,
          dayKey: row.dayKey,
          hasVisual: row.hasVisual,
          isInterlude: row.isInterlude,
        }))
      : [{ dayOfBook: facts.dayOfBook, dayKey: facts.dayKey, hasVisual: false, isInterlude: false }]

    const sortedDays = availableDays.map(d => d.dayOfBook).sort((a, b) => a - b)
    const pos = sortedDays.indexOf(facts.dayOfBook)
    const previousDay = pos > 0 ? sortedDays[pos - 1] : (facts.dayOfBook > 1 ? facts.dayOfBook - 1 : null)
    const nextDay = pos >= 0 && pos < sortedDays.length - 1 ? sortedDays[pos + 1] : null

    const actors: PageActorCardView[] = facts.actors
      .filter(a => a.actorId !== 'taozi')
      .map(a => {
        const resolved = this.resolveAppellationAt(facts.observerId, a.actorId, facts.atTick, headTables)
        return {
          actorId: a.actorId,
          appellationAtPage: resolved.appellationAtPage,
          roleNote: a.activitySummary,
          ...(resolved.todayMarginalia ? { todayMarginalia: resolved.todayMarginalia } : {}),
        }
      })

    const artifacts: PageArtifactCardView[] = facts.entities
      .filter(e => e.visibility === 'public' || e.witnessedBy.includes(facts.observerId))
      .map(e => {
        const headEntity = headTables.records.get(`entity:${e.entityId}`) as WorldEntityRecord | undefined
        const latestRev = headEntity?.revisions?.at(-1)
        const todayMarginalia = latestRev && latestRev.revision > e.stateRevision
          ? { laterLabel: latestRev.label, laterDay: latestRev.dayOfBook, laterRevision: latestRev.revision }
          : undefined
        return {
          entityId: e.entityId,
          labelAtPage: e.labelAtPage,
          stateRevision: e.stateRevision,
          artifactVariant: e.artifactVariant,
          descriptionAtPage: e.descriptionAtPage,
          citable: true,
          ...(todayMarginalia ? { todayMarginalia } : {}),
        }
      })

    const entries: PageNarrativeEntry[] = facts.entries
      .filter(ev => ev.visibility !== 'private' || ev.witnessIds.includes(facts.observerId))
      .map(ev => ({
        id: ev.id,
        atTick: ev.atTick,
        kind: ev.kind,
        summary: ev.summary,
        placeId: ev.placeId,
        placeLabel: ev.placeLabel,
        witnessIds: [...ev.witnessIds],
      }))

    const visualSlot = buildVisualSlot?.(facts)

    return {
      moment: {
        bookId: facts.worldId,
        branchId: facts.branchId,
        dayOfBook: facts.dayOfBook,
        dayKey: facts.dayKey,
        atTick: facts.atTick,
        eventId: facts.eventId,
        observerId: facts.observerId,
        isLiveHead: facts.atTick >= headTick && facts.dayOfBook >= (sortedDays.at(-1) ?? 1),
      },
      placeId: facts.placeId,
      placeLabel: facts.placeLabel,
      daypart: facts.daypart,
      weather: facts.weather,
      actors,
      artifacts,
      entries,
      worldDraft: facts.worldDraft,
      ...(visualSlot ? { visualSlot } : {}),
      previousDay,
      nextDay,
      availableDays,
    }
  }

  /** Build the 4-facet cross-wall dossiers, interludes, and specimen shelf (zero affection meters). */
  buildChronicle(branchId?: string): ScheduleChronicleView {
    const state = this.getCurrentTables(branchId)
    const headTick = Math.max(this.sqlite.getCursor(branchId), this.getCurrentTick())

    const interludes: WorldInterludeSummary[] = [...state.records.entries()]
      .filter(([k]) => k.startsWith('interlude:'))
      .map(([, v]) => v as WorldInterludeSummary)
      .sort((a, b) => a.fromTick - b.fromTick)

    const residents: ResidentCrossWallDossier[] = []
    for (const [k, v] of state.records.entries()) {
      if (!k.startsWith('actor:')) continue
      const actor = v as WorldActorRecord
      if (actor.dshManaged || actor.id === 'taozi') continue
      const resolved = this.resolveAppellationAt('taozi', actor.id, headTick, state)
      const appRec = state.records.get(`appellation:taozi:${actor.id}`) as WorldAppellationRecord | undefined
      residents.push({
        actorId: actor.id,
        currentAppellation: resolved.appellationAtPage,
        firstMetDay: actor.firstMetDay,
        ...(appRec?.history[0]?.label ? { firstMetAppellation: appRec.history[0].label } : {}),
        whoFacet: actor.whoFacet,
        familiarPlacesFacet: [...actor.familiarPlacesFacet],
        recentTraceFacet: actor.recentTraceFacet,
        sharedHistoryFacet: actor.sharedHistoryFacet.map(h => ({ ...h })),
        canBorrowTerminal: actor.canBorrowTerminal,
      })
    }

    const specimens: SpecimenShelfEntry[] = []
    for (const [k, v] of state.records.entries()) {
      if (!k.startsWith('entity:')) continue
      const entity = v as WorldEntityRecord
      if (entity.visibility === 'private_container' && !entity.witnessedBy.includes('taozi')) continue
      const revisions: SpecimenRevisionEntry[] = (entity.revisions ?? []).map(r => ({
        revision: r.revision,
        dayOfBook: r.dayOfBook,
        variant: r.variant,
        label: r.label,
        ...(r.note ? { note: r.note } : {}),
      }))
      specimens.push({
        entityId: entity.id,
        label: entity.label,
        placeLabel: entity.placeLabel,
        acquiredDay: entity.acquiredDay,
        currentRevision: entity.stateRevision,
        currentVariant: entity.artifactVariant,
        revisions,
      })
    }

    return { interludes, residents, specimens }
  }

  /** Witnessed day highlights fed into Taozi's encrypted subjective diary (`createDiary.dayWorldHighlights`). */
  dayWorldHighlights(dayKey: string, branchId?: string): Array<{ id: string; text: string }> {
    const state = this.getCurrentTables(branchId)
    const out: Array<{ id: string; text: string }> = []
    for (const [k, v] of state.records.entries()) {
      if (!k.startsWith('event:')) continue
      const ev = v as WorldEventRecord
      if (ev.dayKey !== dayKey) continue
      if (ev.visibility === 'private' && !ev.witnessIds.includes('taozi')) continue
      if (!ev.witnessIds.includes('taozi') && !ev.witnessIds.includes('user')) continue
      out.push({ id: ev.id, text: `${ev.placeLabel}：${ev.summary}` })
    }
    return out.sort((a, b) => a.id.localeCompare(b.id)).slice(-8)
  }

  listDrafts(branchId?: string): WorldDraftRecord[] {
    const state = this.getCurrentTables(branchId)
    return [...state.records.entries()]
      .filter(([k]) => k.startsWith('draft:'))
      .map(([, v]) => v as WorldDraftRecord)
      .sort((a, b) => b.updatedAtTick - a.updatedAtTick)
  }

  getResident(actorId: string, branchId?: string): WorldActorRecord | null {
    const state = this.getCurrentTables(branchId)
    const actor = state.records.get(`actor:${actorId}`) as WorldActorRecord | undefined
    return actor && !actor.dshManaged ? actor : null
  }
}
