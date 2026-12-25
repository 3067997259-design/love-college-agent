import { createHash } from 'node:crypto'
import {
  advanceBlindClimateSoil,
  connectPlaces,
  Draft,
  ECOLOGY_HEARTBEAT_INTERVAL,
  ECOLOGY_HEARTBEAT_KEY,
  ensurePlace,
  exportVisualSnapshotV2 as coreExportVisualSnapshotV2,
  initActorScarcities,
  LcaHostBridge,
  MINIMAL_FRONTIER_SEEDS,
  PotentialCompiler,
  setBondEdge,
  setConsequencePolicy,
  setWeather,
  sliceForSpeech as coreSliceForSpeech,
  stepAutonomousEcology as coreStepAutonomousEcology,
  syncLivingAppellation,
  Tables,
  TAOZI_BASELINE_ANCHOR,
  upgradeBondBySharedExperience,
  WallClockMapper,
  World,
  type AppellationRecord as CoreAppellationRecord,
  type AutonomousEcologyOptions,
  type AutonomousEcologyStepReport,
  type CompilerModelGateway,
  type EntityId,
  type EntityState,
  type HostGrantV2,
  type HostRequestV2,
  type HostResultV2,
  type MessageChannel,
  type VisualSnapshotV2,
  type WorldPersistenceAdapter as CoreWorldPersistenceAdapter,
  type WorldScope,
} from 'lca-entelecheia'
import { materializeEligibleBuiltinResidentSeeds } from './builtin-resident-seeds'
import {
  normalizeWorldEntityId,
  type BookPageDayIndex,
  type BookPageQuery,
  type BookPageView,
  type Daypart,
  type PageActorCardView,
  type PageArtifactCardView,
  type PageNarrativeEntry,
  type PageVisualSlot,
  type ResidentCrossWallDossier,
  type ScheduleChronicleView,
  type SpecimenRevisionEntry,
  type SpecimenShelfEntry,
  type TaoziAttendanceState,
  type TaoziLiveStatus,
  type TaoziOccupation,
  type WorldDraftSurfaceTrace,
  type WorldDraftView,
  type WorldInterludeSummary,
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

export type WorldScenarioCartridge = 'minimal' | 'hanaikada'

export interface WorldConfigRecord {
  bookStartMs: number
  season: string
  weather: string
  builtinResidentSeedsEnabled?: boolean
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
  terminalGrantedAtTick?: number | null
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

const MINIMAL_PLACES: readonly WorldPlaceRecord[] = [
  { id: 'room', label: '房间', kind: 'room', description: '书桌、窗台与一盏暖黄台灯。' },
  { id: 'coast', label: '海堤', kind: 'outdoor', description: '风里带着潮气，石阶一直延伸到防波堤。' },
  { id: 'swing', label: '河湾秋千', kind: 'outdoor', description: '沿河绿树荫下有一架漆色微旧的木秋千。' },
]

const HANAIKADA_EXTRA_PLACES: readonly WorldPlaceRecord[] = [
  { id: 'shop', label: '旧书店', kind: 'shop', description: '木门推开会响起清脆铃声，架上码着旧画册。' },
  { id: 'bookstore', label: '旧书店', kind: 'shop', description: '靠窗长桌边常摆着图鉴与硫酸纸。' },
  { id: 'cafe', label: '街角咖啡馆', kind: 'cafe', description: '靠窗有两张小木桌，常能闻到焙豆香。' },
  { id: 'west-bank', label: '河湾西岸', kind: 'outdoor', description: '西岸临水，春樱斜枝垂到回水弯上方。' },
  { id: 'slow-bend', label: '缓流回水弯', kind: 'outdoor', description: '河水在此处打了个缓旋，落花容易汇聚。' },
  { id: 'wood-bridge', label: '下游木桥', kind: 'outdoor', description: '木栏高 105 cm，桥面干燥平整。' },
  { id: 'art-shop', label: '街角画材铺', kind: 'shop', description: '陈列画布、纸袋与写生用具。' },
  { id: 'tea-room', label: '临河茶室', kind: 'cafe', description: '北窗望向木桥一角，桌上红茶温热。' },
]

const DEFAULT_PLACES: readonly WorldPlaceRecord[] = [
  ...MINIMAL_PLACES,
  ...HANAIKADA_EXTRA_PLACES,
]

function listLivePlaces(state: ReconstructedWorldTables): WorldPlaceRecord[] {
  const live: WorldPlaceRecord[] = []
  for (const [k, v] of state.records.entries()) {
    if (!k.startsWith('place:')) continue
    const rec = v as WorldPlaceRecord | undefined
    if (rec && typeof rec.id === 'string') live.push(rec)
  }
  return live.length > 0 ? live : [...MINIMAL_PLACES]
}

function listOutdoorPlaceIds(state: ReconstructedWorldTables): string[] {
  const outdoor = listLivePlaces(state)
    .filter(p => p.id !== 'room')
    .map(p => p.id)
  return outdoor.length > 0 ? outdoor : ['coast', 'swing']
}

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
 * Adapts LCA's Electron-ABI `better-sqlite3` multi-branch CoW adapter to
 * `lca-entelecheia` Core v1's `WorldPersistenceAdapter` contract.
 * Guarantees single-source persistence with zero experimental `node:sqlite` files.
 */
function wrapSqliteForCore(sqlite: BetterSqliteWorldAdapter): CoreWorldPersistenceAdapter {
  return {
    get epoch() {
      return sqlite.epoch
    },
    get checkpointInterval() {
      return sqlite.checkpointInterval
    },
    appendRow(row, tablesAfter) {
      sqlite.appendRow(
        {
          seq: row.seq,
          id: row.id,
          at: row.at,
          domain: row.domain,
          actor: row.actor ?? null,
          summary: row.summary,
          reads: row.reads,
          changes: row.changes,
        },
        tablesAfter ?? null,
      )
    },
    advanceIdleCursor(at) {
      sqlite.advanceIdleCursor(at)
    },
    loadSnapshotAt(at) {
      return sqlite.loadSnapshotAt(at)
    },
    loadSnapshotAtSeq(seq) {
      return sqlite.loadSnapshotAtSeq(seq)
    },
    getCursor() {
      return sqlite.getCursor()
    },
    getLatestSeq() {
      return sqlite.getLatestSeq()
    },
    listRows(fromSeq, toSeq) {
      return sqlite.listRows(fromSeq, toSeq).map(r => ({
        seq: r.seq,
        id: r.id,
        at: r.at,
        domain: r.domain,
        actor: r.actor ?? null,
        ...(r.summary !== undefined ? { summary: r.summary } : {}),
        reads: r.reads,
        changes: r.changes,
      }))
    },
    getWorldSeed() {
      return sqlite.getWorldSeed()
    },
    setWorldSeed(seed) {
      sqlite.setWorldSeed(seed)
    },
    forkBranch(newBranchId, options) {
      return wrapSqliteForCore(sqlite.forkBranch(newBranchId, options))
    },
    close() {
      sqlite.close()
    },
  }
}

/**
 * Normalizes legacy colon-delimited records inside a reconstructed table snapshot
 * so every entity, actor, and appellation key conforms to Entelecheia Core v1's
 * colon-free entity ID invariant.
 */
function normalizeLegacySnapshot(tables: ReconstructedWorldTables): SerializedWorldTables {
  const records: Array<[string, unknown]> = []
  const versions: Array<[string, number]> = []
  for (const [key, val] of tables.records.entries()) {
    let nextKey = key
    if (key.startsWith('actor:')) {
      nextKey = `actor:${normalizeWorldEntityId(key.slice('actor:'.length))}`
    } else if (key.startsWith('appellation:')) {
      const rest = key.slice('appellation:'.length)
      const splitIdx = rest.indexOf(':')
      if (splitIdx > 0) {
        const obs = normalizeWorldEntityId(rest.slice(0, splitIdx))
        const act = normalizeWorldEntityId(rest.slice(splitIdx + 1))
        nextKey = `appellation:${obs}:${act}`
      }
    } else if (key.startsWith('entity:')) {
      nextKey = `entity:${normalizeWorldEntityId(key.slice('entity:'.length))}`
    }
    records.push([nextKey, structuredClone(val)])
    versions.push([nextKey, tables.versions.get(key) ?? 1])
  }
  return { records, versions }
}

/**
 * Host facade embedding the real `lca-entelecheia` Core v1 engine (`World`, `Tables`,
 * `LcaHostBridge`, `WallClockMapper`) directly inside Electron's main process over
 * `BetterSqliteWorldAdapter` (`better-sqlite3`, Electron ABI 149, O(1) CoW branches).
 *
 * Single Source of Truth:
 * - Zero parallel homegrown simulation loop.
 * - All Core v1 entities use canonical colon-free IDs (`taozi`, `qingxi`, `linwan`, `shopkeeper`).
 * - Taozi (`dshManaged: true`) stays in DSH for foreground conversation & real work,
 *   receiving zero-leak `sliceForSpeech` context from `LcaHostBridge`.
 */
export class WorldKernelEngine {
  private readonly sqlite: BetterSqliteWorldAdapter
  private readonly coreStore: CoreWorldPersistenceAdapter
  private readonly clock: Clock
  private readonly getResidentMind: () => ResidentMindPort | null
  private readonly getCompilerMind: () => ResidentMindPort | null
  private readonly compiler: PotentialCompiler
  readonly scenarioCartridge: WorldScenarioCartridge
  readonly coreTables: Tables
  readonly coreWorld: World
  readonly hostBridge: LcaHostBridge
  readonly clockMapper: WallClockMapper
  readonly scope: WorldScope

  constructor(options: {
    sqlite: BetterSqliteWorldAdapter
    clock: Clock
    getResidentMind?: () => ResidentMindPort | null
    getCompilerMind?: () => ResidentMindPort | null
    scenarioCartridge?: WorldScenarioCartridge
  }) {
    this.sqlite = options.sqlite
    this.clock = options.clock
    this.getResidentMind = options.getResidentMind ?? (() => null)
    this.getCompilerMind = options.getCompilerMind ?? this.getResidentMind
    const compilerGateway: CompilerModelGateway = {
      mode: 'delegate',
      callJson: async <T = Record<string, unknown>>(req: Parameters<CompilerModelGateway['callJson']>[0]) => {
        const mind = this.getCompilerMind() ?? this.getResidentMind()
        if (!mind) throw new Error('COMPILER_MIND_UNAVAILABLE')
        const startedAt = this.clock.nowMs()
        const raw = await mind.completeJson({
          actorId: 'compiler',
          // Meter spontaneous ecology compilation under autonomous budget unless user-confirmed
          bucket: req.confirmedByUser ? 'work' : 'autonomous',
          maxOutputTokens: req.maxOutputTokens ?? 4096,
          signal: req.signal ?? new AbortController().signal,
          systemPrompt: req.systemPrompt,
          userInput: typeof req.userPayload === 'string'
            ? req.userPayload
            : (req.userPayload && typeof req.userPayload === 'object'
              ? (req.userPayload as Record<string, unknown>)
              : { payload: req.userPayload }),
        })
        return {
          data: raw as T,
          receipt: {
            task: 'COMPILE',
            mode: 'delegate',
            model: 'lca-host-delegate',
            inputTokens: null,
            outputTokens: null,
            totalTokens: null,
            reasoningTokens: null,
            latencyMs: Math.max(0, this.clock.nowMs() - startedAt),
            fallbackUsed: false,
          },
        }
      },
    }
    this.compiler = new PotentialCompiler({ gateway: compilerGateway })
    this.scenarioCartridge = options.scenarioCartridge
      ?? (process.env.LCA_WORLD_CARTRIDGE === 'hanaikada' || process.env.LCA_WORLD_DEMO_SEED === '1'
        ? 'hanaikada'
        : 'minimal')
    this.coreStore = wrapSqliteForCore(this.sqlite)

    const branchId = this.sqlite.getActiveBranchId()
    const headSeq = this.sqlite.getLatestSeq(branchId)
    const reconstructed = this.sqlite.reconstructTablesAtSeq(headSeq, branchId)
    const normalized = normalizeLegacySnapshot(reconstructed)
    this.coreTables = Tables.fromSnapshot(normalized)

    const rawScope = this.sqlite.getScope(branchId)
    this.scope = {
      world: rawScope.world,
      branch: rawScope.branch,
      epoch: rawScope.epoch,
      rulesVersion: rawScope.rulesVersion || '2.0.0',
      policyVersion: Math.max(1, rawScope.policyVersion || 1),
    }

    this.coreWorld = new World({
      scope: this.scope,
      tables: this.coreTables,
      store: this.coreStore,
      seed: this.sqlite.getWorldSeed(),
      initialAt: this.sqlite.getCursor(branchId),
    })

    this.clockMapper = new WallClockMapper({
      anchorWallMs: this.clock.nowMs(),
      anchorTick: this.sqlite.getCursor(branchId),
    })

    this.hostBridge = new LcaHostBridge({
      scope: this.scope,
      tables: this.coreTables,
      store: this.coreStore,
      clockMapper: this.clockMapper,
      externalExportAllowed: true,
    })

    this.ensureGenesis()
  }

  get store(): BetterSqliteWorldAdapter {
    return this.sqlite
  }

  /** Executes a trusted host request through Entelecheia Core v1 `LcaHostBridge` (contracts/v2). */
  executeHostRequest(grant: HostGrantV2, request: HostRequestV2): HostResultV2 {
    return this.hostBridge.execute(grant, request)
  }

  /** Produces a zero-leakage `sliceForSpeech` projection for Taozi's DSH `liveContexts` or resident turns. */
  speechSliceFor(
    speakerId: string,
    audienceIds: readonly string[],
    channel: MessageChannel = 'dm',
    atTick?: number,
  ) {
    const cleanSpeaker = normalizeWorldEntityId(speakerId)
    const cleanAudience = audienceIds.map(normalizeWorldEntityId)
    const tick = atTick ?? this.getCurrentTick()
    return coreSliceForSpeech(this.coreTables, cleanSpeaker, cleanAudience, channel, tick)
  }

  /** Reloads Core v1 `coreTables` from the currently active SQLite branch after CoW fork/switch. */
  syncFromActiveBranch(): void {
    const branchId = this.sqlite.getActiveBranchId()
    const headSeq = this.sqlite.getLatestSeq(branchId)
    const state = this.sqlite.reconstructTablesAtSeq(headSeq, branchId)
    const normalized = normalizeLegacySnapshot(state)
    const reloaded = Tables.fromSnapshot(normalized)
    // Diff against live `coreTables` so `before` values satisfy Core v1 MVCC and rolled-back keys are deleted.
    const snap = reloaded.toSnapshot()
    const currentSnap = this.coreTables.toSnapshot()
    const targetMap = new Map(snap.records)
    const syncChanges: Array<[string, unknown, unknown]> = []
    for (const [k] of currentSnap.records) {
      if (!targetMap.has(k)) {
        syncChanges.push([k, this.coreTables.getRecord(k), undefined])
      }
    }
    for (const [k, v] of snap.records) {
      syncChanges.push([k, this.coreTables.getRecord(k), v])
    }
    if (syncChanges.length > 0) {
      this.coreTables.apply({
        seq: Math.max(1, headSeq),
        id: `sync.${branchId}.${headSeq}`,
        at: this.sqlite.getCursor(branchId),
        domain: 'sync',
        actor: 'host',
        reads: [],
        changes: syncChanges,
      })
    }
  }

  private ensureGenesis(): void {
    const branchId = this.sqlite.getActiveBranchId()
    const headSeq = this.sqlite.getLatestSeq(branchId)
    const state = this.sqlite.reconstructTablesAtSeq(headSeq, branchId)
    const isHanaikada = this.scenarioCartridge === 'hanaikada'
    const hasCoreEntities = isHanaikada
      ? Boolean(this.coreTables.getRecord('e:taozi') && this.coreTables.getRecord('e:qingxi'))
      : Boolean(this.coreTables.getRecord('e:taozi'))
    if (state.records.has('world:config') && state.records.has('actor:taozi') && hasCoreEntities) return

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

    put('world:config', {
      bookStartMs: nowMs,
      season: 'spring',
      weather: 'clear',
      builtinResidentSeedsEnabled: true,
    } satisfies WorldConfigRecord)

    const genesisPlaces = isHanaikada ? DEFAULT_PLACES : MINIMAL_PLACES
    for (const place of genesisPlaces) {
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
      familiarPlacesFacet: isHanaikada ? ['房间', '海堤', '旧书店'] : ['房间', '海堤', '河湾秋千'],
      recentTraceFacet: '刚翻开这一册的新页。',
      sharedHistoryFacet: [],
      firstMetDay: 1,
      canBorrowTerminal: false,
      lastStepTick: atTick,
    }
    put('actor:taozi', taozi)

    const demoSeed = process.env.LCA_WORLD_DEMO_SEED === '1'

    if (isHanaikada) {
      const linwan: WorldActorRecord = {
        id: 'linwan',
        defaultLabel: '那位女生',
        dshManaged: false,
        placeId: 'coast',
        occupation: 'idle',
        attendance: 'none',
        lockAutonomousMove: false,
        expectedReturnAtMs: null,
        activitySummary: '沿着海堤石阶慢慢走，手里夹着一本速写本',
        whoFacet: '在海堤一带遇见的写生女生，说话很轻。',
        familiarPlacesFacet: ['海堤', '旧书店'],
        recentTraceFacet: '上午曾路过海堤防波堤。',
        sharedHistoryFacet: [],
        firstMetDay: demoSeed ? 1 : null,
        canBorrowTerminal: demoSeed,
        terminalGrantedAtTick: demoSeed ? atTick : null,
        lastStepTick: atTick,
      }
      put('actor:linwan', linwan)

      const qingxi: WorldActorRecord = {
        id: 'qingxi',
        defaultLabel: '那位写生的女生',
        dshManaged: false,
        placeId: 'west-bank',
        occupation: 'idle',
        attendance: 'none',
        lockAutonomousMove: false,
        expectedReturnAtMs: null,
        activitySummary: '在河湾西岸安静写生',
        whoFacet: '在河湾一带写生的居民，画夹从不离手。',
        familiarPlacesFacet: ['河湾西岸', '街角画材铺'],
        recentTraceFacet: '上午曾在西岸看水光。',
        sharedHistoryFacet: [],
        firstMetDay: demoSeed ? 1 : null,
        canBorrowTerminal: demoSeed,
        terminalGrantedAtTick: demoSeed ? atTick : null,
        lastStepTick: atTick,
      }
      put('actor:qingxi', qingxi)

      const shopkeeper: WorldActorRecord = {
        id: 'shopkeeper',
        defaultLabel: '旧书店店主',
        dshManaged: false,
        placeId: 'shop',
        occupation: 'idle',
        attendance: 'none',
        lockAutonomousMove: false,
        expectedReturnAtMs: null,
        activitySummary: '在旧书店柜台后整理刚拆封的画册',
        whoFacet: '守着街角旧书店的老掌柜，记得架上每一册旧书。',
        familiarPlacesFacet: ['旧书店'],
        recentTraceFacet: '整理了一箱刚到的旧书与画片。',
        sharedHistoryFacet: [],
        firstMetDay: null,
        canBorrowTerminal: false,
        terminalGrantedAtTick: null,
        lastStepTick: atTick,
      }
      put('actor:shopkeeper', shopkeeper)

      put('appellation:taozi:linwan', {
        observerId: 'taozi',
        actorId: 'linwan',
        history: [{ atTick: 0, dayOfBook: 1, label: '那位女生' }],
      } satisfies WorldAppellationRecord)

      put('appellation:taozi:qingxi', {
        observerId: 'taozi',
        actorId: 'qingxi',
        history: [{ atTick: 0, dayOfBook: 1, label: '那位写生的女生' }],
      } satisfies WorldAppellationRecord)

      put('appellation:taozi:shopkeeper', {
        observerId: 'taozi',
        actorId: 'shopkeeper',
        history: [{ atTick: 0, dayOfBook: 1, label: '旧书店店主' }],
      } satisfies WorldAppellationRecord)
    }

    // Seed native Core v1 entities (`e:*`) & placement links (`r:at:*`) via Draft
    const d = new Draft(this.coreTables, atTick, `genesis-core:${branchId}`)
    if (!isHanaikada) {
      setWeather(d, { startSeason: 'spring', season: 'spring' })
      if (!d.entity('room')) {
        ensurePlace(d, {
          id: 'room',
          label: '房间',
          kind: 'room',
          caps: ['place', 'anchor', 'surface', 'shelter'],
          traits: { outdoor: false, indoor: true, haven: true, stateRevision: 1 },
          crowdDensity: 0,
        })
      }
      if (!d.entity('coast')) {
        ensurePlace(d, {
          id: 'coast',
          label: '海堤',
          kind: 'coastal_seawall',
          caps: ['place', 'anchor', 'surface'],
          traits: { outdoor: true, water: true, coastal: true, stateRevision: 1 },
          crowdDensity: 4,
        })
      }
      if (!d.entity('swing')) {
        ensurePlace(d, {
          id: 'swing',
          label: '河湾秋千',
          kind: 'river_swing',
          caps: ['place', 'anchor', 'surface'],
          traits: { outdoor: true, water: true, river: true, stateRevision: 1 },
          crowdDensity: 3,
        })
      }
      if (!d.entity('room_desk')) {
        d.spawnEntity({
          id: 'room_desk',
          label: '窗边书桌',
          kind: 'desk',
          caps: ['surface', 'anchor', 'rigid'],
          precision: 'P2',
          v: { seat: 'flat', area: 6, limit: 30, stateRevision: 1 },
          limits: { load: 30 },
        })
        d.link('at', 'room_desk', 'room')
      }
      connectPlaces(d, { from: 'room', to: 'coast', travelTicks: 8, bidirectional: true, mode: 'walk' })
      connectPlaces(d, { from: 'coast', to: 'swing', travelTicks: 6, bidirectional: true, mode: 'walk' })
      connectPlaces(d, { from: 'room', to: 'swing', travelTicks: 10, bidirectional: true, mode: 'walk' })

      for (const f of MINIMAL_FRONTIER_SEEDS) {
        if (!d.entity(f.id)) {
          d.spawnEntity({
            id: f.id,
            label: f.label,
            kind: 'frontier_anchor',
            caps: ['anchor', 'landmark'],
            precision: 'P1',
            tags: ['frontier_anchor'],
            v: {
              expanded: false,
              discoveryFootfall: 0,
              discoveryThreshold: f.discoveryThreshold,
              terrainHint: f.terrainHint,
              candidateDesc: f.candidateDesc,
              travelTicks: f.travelTicks,
              placeKind: f.placeKind,
              placeLabel: f.placeLabel,
            },
            meta: { placeTraits: structuredClone(f.placeTraits) },
          })
          d.link('at', f.id, f.anchorPlaceId)
        }
      }

      const worldSeed = this.sqlite.getWorldSeed()
      const taoziInit = initActorScarcities(worldSeed, 'taozi', TAOZI_BASELINE_ANCHOR)
      if (!d.entity('taozi')) {
        d.spawnEntity({
          id: 'taozi',
          label: '桃子',
          kind: 'resident',
          caps: ['person', 'routine'],
          precision: 'P3',
          tags: ['bonded'],
          v: {
            stateRevision: 1,
            dshManaged: true,
            mood: '平静',
            time_slack: taoziInit.scarcities.timeSlack,
            money: taoziInit.scarcities.money,
            stamina: taoziInit.scarcities.stamina,
            mental_energy: taoziInit.scarcities.mentalEnergy,
            currentActivity: taoziInit.currentActivity,
          },
          limits: { time_slack: 100, money: 500, stamina: 100, mental_energy: 100 },
          profile: { standingHeightCm: 161, reachCm: 196 },
          identityAnchor: structuredClone(TAOZI_BASELINE_ANCHOR),
        })
        d.link('at', 'taozi', 'room')
      }
      setBondEdge(d, 'taozi', 'room', { tier: 'R3', targetKind: 'place', weight: 95, note: '日常起居房间' })
      setBondEdge(d, 'taozi', 'coast', { tier: 'R1', targetKind: 'place', weight: 32, note: '常去散步的海堤' })
      setBondEdge(d, 'taozi', 'swing', { tier: 'R1', targetKind: 'place', weight: 28, note: '河湾秋千' })
      advanceBlindClimateSoil(d, worldSeed, { at: atTick })
      setConsequencePolicy(d, {
        ceiling: 'L2',
        bondedEntities: ['taozi'],
        havenPlaces: ['room'],
        offlineCatchupSafe: true,
        l4Confirmed: false,
      })
      d.write('meta:ecologyMode', 'living_v2')
      d.write('meta:ecologyLastSeason', 'spring')
      d.write('meta:ecologyCycleCount', 0)
      d.write('meta:scenarioCartridge', 'minimal')
      d.schedule(ECOLOGY_HEARTBEAT_KEY, atTick + ECOLOGY_HEARTBEAT_INTERVAL, [], {
        kind: 'ecology_heartbeat',
        subject: 'world',
        params: { intervalTicks: ECOLOGY_HEARTBEAT_INTERVAL },
      })
    } else {
      for (const place of DEFAULT_PLACES) {
        if (!d.entity(place.id)) {
          d.spawnEntity({
            id: place.id,
            label: place.label,
            kind: 'place',
            caps: ['place', 'anchor', 'surface'],
            precision: 'P3',
            v: { stateRevision: 1, ...(place.id === 'wood-bridge' ? { railingHeightCm: 105 } : {}) },
          })
        }
      }
      const coreActors: Array<{ id: string; label: string; place: string; height: number; reach: number }> = [
        { id: 'taozi', label: '桃子', place: 'room', height: 161, reach: 196 },
        { id: 'qingxi', label: '晴汐', place: 'west-bank', height: 155, reach: 189 },
        { id: 'linwan', label: '林湾', place: 'coast', height: 165, reach: 200 },
        { id: 'shopkeeper', label: '旧书店店主', place: 'shop', height: 174, reach: 212 },
      ]
      for (const act of coreActors) {
        if (!d.entity(act.id)) {
          d.spawnEntity({
            id: act.id,
            label: act.label,
            kind: 'resident',
            caps: ['person'],
            precision: 'P3',
            v: { stateRevision: 1 },
            profile: { standingHeightCm: act.height, reachCm: act.reach },
          })
          d.link('at', act.id, act.place)
        }
      }
      d.write('meta:scenarioCartridge', 'hanaikada')
    }
    const coreRow = d.toJournalRow(headSeq + 1, 'genesis-core', 'host', '初始化 Entelecheia Core v1 实体')
    for (const [k, before, after] of coreRow.changes) {
      if (after === undefined || after === null) {
        state.records.delete(k)
      } else {
        state.records.set(k, structuredClone(after))
      }
      state.versions.set(k, (state.versions.get(k) ?? 0) + 1)
      changes.push([k, before, after])
    }

    if (changes.length > 0) {
      const nextSeq = headSeq + 1
      const snapAfter = serializeTables(state)
      const genesisRow = {
        seq: nextSeq,
        id: `world.genesis.${branchId}`,
        at: atTick,
        domain: 'world',
        actor: 'host',
        summary: '世界册页与 Entelecheia Core v1 初始化完成',
        reads: [],
        changes,
      }
      this.sqlite.appendRow(genesisRow, snapAfter)
      // Apply the COMPLETE genesis row (`world:config`, `place:*`, `actor:*`, `appellation:*`, `e:*`, `r:*`)
      // so `coreTables` matches `world.sqlite` byte-for-byte.
      this.coreTables.apply(genesisRow)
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
    return cfg ?? { bookStartMs: this.clock.nowMs(), season: 'spring', weather: 'clear', builtinResidentSeedsEnabled: true }
  }

  isBuiltinResidentSeedsEnabled(tables?: ReconstructedWorldTables): boolean {
    const cfg = this.getConfig(tables)
    return cfg.builtinResidentSeedsEnabled !== false
  }

  setBuiltinResidentSeedsEnabled(
    enabled: boolean,
    options?: { atTick?: number; dayOfBook?: number; dayKey?: string },
  ): boolean {
    const nowMs = this.clock.nowMs()
    const atTick = options?.atTick ?? this.getCurrentTick(nowMs)
    const dayOfBook = options?.dayOfBook ?? this.getCurrentDayOfBook(nowMs)
    const dayKey = options?.dayKey ?? calendarDayKey(this.clock, nowMs)
    this.commitAtomic({
      id: `world.config.builtin_seeds.${atTick}.${this.sqlite.getLatestSeq() + 1}`,
      atTick,
      dayOfBook,
      dayKey,
      domain: 'world_config',
      actor: 'user',
      summary: enabled ? '启用内置常驻角色种子' : '关闭内置常驻角色种子',
      mutate: (state) => {
        const cur = (state.records.get('world:config') as WorldConfigRecord | undefined) ?? this.getConfig(state)
        if ((cur.builtinResidentSeedsEnabled !== false) === enabled) return []
        const next: WorldConfigRecord = { ...cur, builtinResidentSeedsEnabled: enabled }
        return [['world:config', cur, next]]
      },
    })
    if (enabled && this.scenarioCartridge === 'minimal') {
      this.syncCoreEmergenceToHostRecords({ atTick, dayOfBook, dayKey })
    }
    return this.isBuiltinResidentSeedsEnabled()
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

    for (const [key, , after] of changes) {
      if (after === undefined || after === null) {
        state.records.delete(key)
      } else {
        state.records.set(key, structuredClone(after))
      }
      state.versions.set(key, (state.versions.get(key) ?? 0) + 1)
    }

    const nextSeq = headSeq + 1
    const snapAfter = serializeTables(state)
    // Ensure `before` values come straight from `coreTables` when applying incrementally to preserve MVCC replay invariant.
    const row = {
      seq: nextSeq,
      id: options.id,
      at: options.atTick,
      domain: options.domain,
      actor: options.actor ?? 'host',
      summary: options.summary,
      reads: options.reads ?? [],
      changes,
    }
    this.sqlite.appendRow(row, snapAfter)
    this.coreTables.apply({
      ...row,
      reads: (options.reads ?? []).map(([k]) => [k, this.coreTables.rev(k)]),
      changes: changes.map(([k, , after]) => [k, this.coreTables.getRecord(k), after]),
    })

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

  /** Stage 1: Collect non-Taozi resident windows due to step at `nowTick`. */
  collectDue(nowTick: number, minIntervalTicks = 60, branchId?: string): DueResidentWindow[] {
    const state = this.getCurrentTables(branchId)
    const due: DueResidentWindow[] = []
    for (const [key, value] of state.records.entries()) {
      if (!key.startsWith('actor:')) continue
      const actor = value as WorldActorRecord
      if (actor.dshManaged || actor.id === 'taozi') continue
      if (nowTick - actor.lastStepTick < minIntervalTicks) continue
      const place = (state.records.get(`place:${actor.placeId}`) as WorldPlaceRecord | undefined) ?? MINIMAL_PLACES[0]
      due.push({
        actorId: actor.id,
        actor: structuredClone(actor),
        place: structuredClone(place),
        preReads: [[key, state.versions.get(key) ?? 0]],
      })
    }
    return due
  }

  /** Stage 2: Propose resident actions outside any SQLite write lock. */
  async proposeAsync(
    windows: readonly DueResidentWindow[],
    options: { nowTick: number; dayOfBook: number; online: boolean; signal: AbortSignal },
  ): Promise<ResidentStepProposal[]> {
    const proposals: ResidentStepProposal[] = []
    const seed = this.sqlite.getWorldSeed()
    const mind = options.online ? this.getResidentMind() : null
    const liveState = this.getCurrentTables()
    const livePlaces = listLivePlaces(liveState)
    const outdoorPlaces = listOutdoorPlaceIds(liveState)
    const outdoorEnum = outdoorPlaces.join('|')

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
              `只输出严格 JSON：{"nextPlaceId":"${outdoorEnum}","summary":"一句不超过48字的当刻动作","traceNote":"一句不超过36字的近期痕迹"}。`,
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
          // Graceful fallback to deterministic seed-based motion when model/quota fails.
        }
      }

      if (!proposal) {
        const roll = deterministicFloat(seed, `${win.actorId}:${options.dayOfBook}:${options.nowTick}`)
        const nextPlaceId = win.actorId === 'shopkeeper' && outdoorPlaces.includes('shop')
          ? 'shop'
          : outdoorPlaces[Math.floor(roll * outdoorPlaces.length) % outdoorPlaces.length]
        const placeLabel = livePlaces.find(p => p.id === nextPlaceId)?.label ?? nextPlaceId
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

  /** Stage 3: Adjudicate proposals with OCC version checks and commit atomically into Core v1 + SQLite. */
  adjudicateAndCommit(
    proposals: readonly ResidentStepProposal[],
    options: { nowTick: number; dayOfBook: number; dayKey: string },
  ): Array<{ actorId: string; committed: boolean; eventId?: string }> {
    const results: Array<{ actorId: string; committed: boolean; eventId?: string }> = []
    for (const prop of proposals) {
      const cleanActorId = normalizeWorldEntityId(prop.actorId)
      const eventId = `ev.resident.${cleanActorId}.${options.nowTick}`
      const outcome = this.commitAtomic({
        id: eventId,
        atTick: options.nowTick,
        dayOfBook: options.dayOfBook,
        dayKey: options.dayKey,
        domain: 'resident_step',
        actor: cleanActorId,
        summary: prop.summary,
        reads: prop.preReads,
        mutate: (state) => {
          const actorKey = `actor:${cleanActorId}`
          const current = state.records.get(actorKey) as WorldActorRecord | undefined
          if (!current || current.dshManaged) return []
          const place = (state.records.get(`place:${prop.nextPlaceId}`) as WorldPlaceRecord | undefined) ?? MINIMAL_PLACES[0]
          const taozi = state.records.get('actor:taozi') as WorldActorRecord | undefined
          const taoziCoPresent = Boolean(taozi && taozi.placeId === prop.nextPlaceId)
          const witnessIds = [...new Set([...prop.witnessIds.map(normalizeWorldEntityId), ...(taoziCoPresent ? ['taozi'] : [])])]
          const nextActor: WorldActorRecord = {
            ...current,
            id: cleanActorId,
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
            actorId: cleanActorId,
            visibility: 'public',
          }
          const changes: WorldJournalChange[] = [
            [actorKey, current, nextActor],
            [`event:${eventId}`, null, ev],
          ]
          // Keep Core v1 spatial edge (`r:at:*`) and living_v2 relational appellation growth aligned.
          const d = new Draft(this.coreTables, options.nowTick, eventId)
          if (d.entity(cleanActorId) && d.entity(place.id)) {
            d.unlink('at', cleanActorId, null)
            d.link('at', cleanActorId, place.id)
            if (taoziCoPresent && this.coreTables.getRecord<string>('meta:ecologyMode') === 'living_v2') {
              const cfgNow = (state.records.get('world:config') as WorldConfigRecord | undefined) ?? this.getConfig(state)
              if (current.firstMetDay === null) {
                syncLivingAppellation(d, 'taozi', cleanActorId, {
                  eventBasis: eventId,
                  placeId: place.id,
                  weather: cfgNow.weather,
                })
              } else {
                upgradeBondBySharedExperience(d, 'taozi', cleanActorId, 'person', 14, 'shared_town_encounter')
                syncLivingAppellation(d, 'taozi', cleanActorId, {
                  eventBasis: eventId,
                  placeId: place.id,
                  weather: cfgNow.weather,
                })
              }
            }
            const edgeRow = d.toJournalRow(this.sqlite.getLatestSeq() + 1, 'resident_step', cleanActorId, prop.summary)
            for (const c of edgeRow.changes) changes.push(c)
          }
          return changes
        },
      })
      results.push({ actorId: cleanActorId, committed: outcome.committed, ...(outcome.committed ? { eventId } : {}) })
    }
    return results
  }

  /**
   * Projects newly discovered Core v1 `place` entities and active orthogonal `person` entities
   * into host `place:*`, `actor:*`, and `appellation:taozi:*` SQLite records without pre-exposing unmet residents.
   */
  syncCoreEmergenceToHostRecords(options?: {
    atTick?: number
    dayOfBook?: number
    dayKey?: string
  }): { syncedPlaces: string[]; syncedActors: string[] } {
    const nowMs = this.clock.nowMs()
    const atTick = options?.atTick ?? this.getCurrentTick(nowMs)
    const dayOfBook = options?.dayOfBook ?? this.getCurrentDayOfBook(nowMs)
    const dayKey = options?.dayKey ?? calendarDayKey(this.clock, nowMs)
    const syncedPlaces: string[] = []
    const syncedActors: string[] = []

    let coreEntities = this.coreTables.listGroup<EntityState>('entities:all')
    if (coreEntities.length === 0) return { syncedPlaces, syncedActors }

    // Materialize eligible built-in resident seeds (e.g. Qingxi far-neighbor seed) once matching town venues expand
    if (
      this.scenarioCartridge === 'minimal'
      && this.isBuiltinResidentSeedsEnabled()
    ) {
      const activePlaces = coreEntities.filter((e) => e.lifecycle === 'active' && e.caps.includes('place'))
      const seedDraft = new Draft(this.coreTables, atTick, `builtin-seeds:${atTick}`)
      const newlySpawned = materializeEligibleBuiltinResidentSeeds({
        draft: seedDraft,
        worldSeed: this.sqlite.getWorldSeed(),
        places: activePlaces,
      })
      if (newlySpawned.length > 0) {
        this.commitAtomic({
          id: `sync.builtin_seeds.${atTick}.${this.sqlite.getLatestSeq() + 1}`,
          atTick,
          dayOfBook,
          dayKey,
          domain: 'ecology_builtin_seed',
          actor: 'ecology',
          summary: `远邻自然入驻：${newlySpawned.map((s) => `${s.firstSightLabel} @ ${s.place.label}`).join('、')}`,
          mutate: (state) => {
            const changes: WorldJournalChange[] = []
            const draftRow = seedDraft.toJournalRow(
              this.sqlite.getLatestSeq() + 1,
              'ecology_builtin_seed',
              'ecology',
              '内置常驻角色种子自然入驻',
            )
            for (const c of draftRow.changes) changes.push(c)
            for (const item of newlySpawned) {
              const aKey = `actor:${item.seed.id}`
              if (!state.records.has(aKey)) {
                const actorRec: WorldActorRecord = {
                  id: item.seed.id,
                  defaultLabel: item.firstSightLabel,
                  dshManaged: false,
                  placeId: item.place.id,
                  occupation: 'idle',
                  attendance: 'none',
                  lockAutonomousMove: false,
                  expectedReturnAtMs: null,
                  activitySummary: item.seed.initialActivitySummary(item.place),
                  whoFacet: item.seed.initialWhoFacet(item.place),
                  familiarPlacesFacet: [item.place.label],
                  recentTraceFacet: `曾在${item.place.label}安静翻看速写本与图鉴。`,
                  sharedHistoryFacet: [],
                  firstMetDay: null,
                  canBorrowTerminal: false,
                  terminalGrantedAtTick: null,
                  lastStepTick: atTick,
                }
                changes.push([aKey, null, actorRec])
                syncedActors.push(item.seed.id)
              }
            }
            return changes
          },
        })
        coreEntities = this.coreTables.listGroup<EntityState>('entities:all')
      }
    }

    const probe = new Draft(this.coreTables, atTick, `sync-emergence-probe:${atTick}`)

    this.commitAtomic({
      id: `sync.emergence.${atTick}.${this.sqlite.getLatestSeq() + 1}`,
      atTick,
      dayOfBook,
      dayKey,
      domain: 'ecology_sync',
      actor: 'ecology',
      summary: '同步核心涌现地点与居民至宿主账本',
      mutate: (state) => {
        const changes: WorldJournalChange[] = []
        for (const ent of coreEntities) {
          if (ent.lifecycle !== 'active') continue
          if (ent.caps.includes('place')) {
            const pKey = `place:${ent.id}`
            if (!state.records.has(pKey)) {
              const kind: WorldPlaceRecord['kind'] = ent.id === 'room'
                ? 'room'
                : /shop|book|market|stall/.test(ent.kind)
                  ? 'shop'
                  : /cafe|tea/.test(ent.kind)
                    ? 'cafe'
                    : 'outdoor'
              const rec: WorldPlaceRecord = {
                id: ent.id,
                label: ent.label,
                kind,
                description: `${ent.label}（由探索与生态演化自然展开）。`,
              }
              changes.push([pKey, null, rec])
              syncedPlaces.push(ent.id)
            }
          }
        }

        for (const ent of coreEntities) {
          if (ent.lifecycle !== 'active') continue
          if (!ent.caps.includes('person') || ent.id === 'taozi' || ent.id === 't') continue
          const aKey = `actor:${ent.id}`
          if (state.records.has(aKey)) continue
          const locEdge = probe.links('at', ent.id, null)[0]
          const placeId = locEdge?.to ?? 'coast'
          const placeEnt = probe.entity(placeId)
          const coreAppRec = state.records.get(`appellation:taozi:${ent.id}`) as
            | WorldAppellationRecord
            | CoreAppellationRecord
            | undefined
          const extractedHist = this.extractAppellationHistory(coreAppRec)
          const coreFirstLabel = extractedHist[0]?.label
          const neutralLabel = coreFirstLabel ?? ent.identityAnchor?.livelihoodLabel ?? ent.label
          const actorRec: WorldActorRecord = {
            id: ent.id,
            defaultLabel: neutralLabel,
            dshManaged: false,
            placeId,
            occupation: 'idle',
            attendance: 'none',
            lockAutonomousMove: false,
            expectedReturnAtMs: null,
            activitySummary: `${neutralLabel}在${placeEnt?.label ?? '街区'}一带忙碌。`,
            whoFacet: ent.identityAnchor?.appearanceReason ?? `在${placeEnt?.label ?? '街区'}一带出现的本地居民。`,
            familiarPlacesFacet: placeEnt ? [placeEnt.label] : ['海堤'],
            recentTraceFacet: `曾在${placeEnt?.label ?? '街区'}停留。`,
            sharedHistoryFacet: [],
            firstMetDay: null,
            canBorrowTerminal: false,
            terminalGrantedAtTick: null,
            lastStepTick: atTick,
          }
          changes.push([aKey, null, actorRec])
          const appKey = `appellation:taozi:${ent.id}`
          if (!state.records.has(appKey)) {
            changes.push([
              appKey,
              null,
              {
                observerId: 'taozi',
                actorId: ent.id,
                history: [{ atTick, dayOfBook, label: neutralLabel }],
              } satisfies WorldAppellationRecord,
            ])
          }
          syncedActors.push(ent.id)
        }
        return changes
      },
    })

    return { syncedPlaces, syncedActors }
  }

  /**
   * Executes one active autonomous ecology step (`Phase 0.1`) on the embedded Entelecheia Core v1 `World`,
   * then projects any newly discovered places & orthogonal `P2` residents into host SQLite records.
   */
  async stepAutonomousEcology(options: AutonomousEcologyOptions = {}): Promise<AutonomousEcologyStepReport> {
    const nowMs = this.clock.nowMs()
    const nowTick = this.getCurrentTick(nowMs)
    if (nowTick > this.sqlite.getCursor()) {
      this.sqlite.advanceIdleCursor(nowTick)
    }
    const report = await coreStepAutonomousEcology(this.coreWorld, this.compiler, options)
    this.syncCoreEmergenceToHostRecords({
      atTick: this.getCurrentTick(nowMs),
      dayOfBook: this.getCurrentDayOfBook(nowMs),
      dayKey: calendarDayKey(this.clock, nowMs),
    })
    return report
  }

  /**
   * Drives due minimal-cartridge autonomous ecology heartbeats (`ECOLOGY_HEARTBEAT_KEY`)
   * and maintenance processes on `this.coreWorld` up to `nowTick`, then projects newly emerged
   * places and orthogonal `P2` residents into host SQLite records.
   */
  async advanceEcologyIfDue(options: {
    nowTick: number
    dayOfBook: number
    dayKey: string
    signal?: AbortSignal
  }): Promise<{ steppedCount: number; syncedPlaces: string[]; syncedActors: string[]; changed: boolean }> {
    const cartridge = this.coreTables.getRecord<string>('meta:scenarioCartridge')
    if (cartridge !== 'minimal') {
      return { steppedCount: 0, syncedPlaces: [], syncedActors: [], changed: false }
    }

    let steppedCount = 0
    const maxBeats = 24
    const canCompileWithLlm = Boolean(this.getCompilerMind() ?? this.getResidentMind())
    while (steppedCount < maxBeats && !options.signal?.aborted) {
      const pendingAt = this.coreTables.getRecord<number>('meta:ecologyHeartbeatPendingAt')
      if (typeof pendingAt === 'number') {
        await coreStepAutonomousEcology(this.coreWorld, this.compiler, {
          allowLlmCompile: canCompileWithLlm,
          fallbackToTemplateOnInvalid: true,
          signal: options.signal,
        })
        steppedCount++
        continue
      }
      const hb = this.coreTables.getRecord<{ due: number | null }>(ECOLOGY_HEARTBEAT_KEY)
      if (hb && typeof hb.due === 'number' && hb.due <= options.nowTick) {
        this.coreWorld.stepUntilDecision(Math.max(hb.due, this.coreWorld.now), {
          fastForwardQuietIntervals: true,
          isOfflineCatchup: true,
        })
        await coreStepAutonomousEcology(this.coreWorld, this.compiler, {
          allowLlmCompile: canCompileWithLlm,
          fallbackToTemplateOnInvalid: true,
          signal: options.signal,
        })
        steppedCount++
        continue
      }
      break
    }

    if (!options.signal?.aborted && options.nowTick > this.coreWorld.now) {
      this.coreWorld.stepUntilDecision(options.nowTick, {
        fastForwardQuietIntervals: true,
        isOfflineCatchup: true,
      })
    }

    const synced = steppedCount > 0
      ? this.syncCoreEmergenceToHostRecords({
          atTick: options.nowTick,
          dayOfBook: options.dayOfBook,
          dayKey: options.dayKey,
        })
      : { syncedPlaces: [], syncedActors: [] }

    return {
      steppedCount,
      syncedPlaces: synced.syncedPlaces,
      syncedActors: synced.syncedActors,
      changed: steppedCount > 0 || synced.syncedPlaces.length > 0 || synced.syncedActors.length > 0,
    }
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

  updateTaoziState(
    patch: Partial<Pick<WorldActorRecord, 'placeId' | 'occupation' | 'attendance' | 'lockAutonomousMove' | 'expectedReturnAtMs' | 'activitySummary'>>,
    options: { atTick: number; dayOfBook: number; dayKey: string; reason: string; recordEvent?: boolean },
  ): TaoziLiveStatus {
    const id = `taozi.${options.reason}.${options.atTick}.${this.sqlite.getLatestSeq() + 1}`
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
        const d = new Draft(this.coreTables, options.atTick, id)
        if (d.entity('taozi') && d.entity(next.placeId)) {
          d.unlink('at', 'taozi', null)
          d.link('at', 'taozi', next.placeId)
          for (const c of d.toJournalRow(this.sqlite.getLatestSeq() + 1, 'taozi_state', 'taozi', options.reason).changes) {
            changes.push(c)
          }
        }
        if (options.recordEvent) {
          const place = (state.records.get(`place:${next.placeId}`) as WorldPlaceRecord | undefined) ?? MINIMAL_PLACES[0]
          const ev: WorldEventRecord = {
            id: `ev.${id}`,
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

  setAppellation(input: {
    observerId: string
    actorId: string
    label: string
    atTick: number
    dayOfBook: number
    dayKey: string
    sourceEventId?: string
  }): void {
    const obsId = normalizeWorldEntityId(input.observerId)
    const actId = normalizeWorldEntityId(input.actorId)
    const key = `appellation:${obsId}:${actId}`
    this.commitAtomic({
      id: `appellation.${obsId}.${actId}.${input.atTick}.${this.sqlite.getLatestSeq() + 1}`,
      atTick: input.atTick,
      dayOfBook: input.dayOfBook,
      dayKey: input.dayKey,
      domain: 'appellation',
      actor: obsId,
      summary: `记住称呼：${input.label}`,
      mutate: (state) => {
        const rawPrior = state.records.get(key) as WorldAppellationRecord | CoreAppellationRecord | undefined
        const existingHistory = this.extractAppellationHistory(rawPrior)
        const history = [...existingHistory, {
          atTick: input.atTick,
          dayOfBook: input.dayOfBook,
          label: input.label,
          ...(input.sourceEventId ? { sourceEventId: input.sourceEventId } : {}),
        }].sort((a, b) => a.atTick - b.atTick)
        const next: WorldAppellationRecord = {
          observerId: obsId,
          actorId: actId,
          history,
        }
        const changes: WorldJournalChange[] = [[key, rawPrior ?? null, next]]
        const actorKey = `actor:${actId}`
        const actor = state.records.get(actorKey) as WorldActorRecord | undefined
        if (actor && actor.firstMetDay === null) {
          changes.push([actorKey, actor, { ...actor, firstMetDay: input.dayOfBook }])
        }
        return changes
      },
    })
  }

  private extractAppellationHistory(
    record: WorldAppellationRecord | CoreAppellationRecord | undefined,
  ): AppellationEntry[] {
    if (!record || typeof record !== 'object') return []
    const out: AppellationEntry[] = []
    const rawList = (record as { history?: unknown; entries?: unknown }).history
      ?? (record as { entries?: unknown }).entries
    if (Array.isArray(rawList)) {
      for (const item of rawList) {
        if (!item || typeof item !== 'object') continue
        const row = item as Record<string, unknown>
        if (typeof row.label === 'string' && typeof row.atTick === 'number') {
          out.push({
            atTick: row.atTick,
            dayOfBook: typeof row.dayOfBook === 'number' ? row.dayOfBook : dayOfBookForTick(row.atTick),
            label: row.label,
            ...(typeof row.sourceEventId === 'string' ? { sourceEventId: row.sourceEventId } : {}),
          })
        } else if (typeof row.appellation === 'string' && typeof row.sinceAt === 'number') {
          out.push({
            atTick: row.sinceAt,
            dayOfBook: dayOfBookForTick(row.sinceAt),
            label: row.appellation,
            ...(typeof row.basis === 'string' ? { sourceEventId: row.basis } : {}),
          })
        }
      }
    }
    out.sort((a, b) => a.atTick - b.atTick)
    const deduped: AppellationEntry[] = []
    for (const item of out) {
      if (deduped.length === 0 || deduped.at(-1)!.label !== item.label) {
        deduped.push(item)
      }
    }
    return deduped
  }

  resolveAppellationAt(
    observerId: string,
    actorId: string,
    atTick: number,
    headTables?: ReconstructedWorldTables,
  ): { appellationAtPage: string; todayMarginalia?: { recognizedLabel: string; recognizedDay: number } } {
    const obsId = normalizeWorldEntityId(observerId)
    const actId = normalizeWorldEntityId(actorId)
    const latestState = headTables ?? this.getCurrentTables()
    const record = latestState.records.get(`appellation:${obsId}:${actId}`) as
      | WorldAppellationRecord
      | CoreAppellationRecord
      | undefined
    const history = this.extractAppellationHistory(record)
    const actor = latestState.records.get(`actor:${actId}`) as WorldActorRecord | undefined
    const fallbackLabel = actor?.defaultLabel ?? actId
    if (history.length === 0) {
      return { appellationAtPage: fallbackLabel }
    }
    const validAtPage = history.filter(entry => entry.atTick <= atTick)
    const atPage = validAtPage.at(-1)
    const latest = history.at(-1)!
    const appellationAtPage = atPage?.label ?? history[0].label ?? fallbackLabel
    const todayMarginalia = latest.atTick > atTick && latest.label !== appellationAtPage
      ? { recognizedLabel: latest.label, recognizedDay: latest.dayOfBook }
      : undefined
    return { appellationAtPage, ...(todayMarginalia ? { todayMarginalia } : {}) }
  }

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
    const cleanId = normalizeWorldEntityId(input.entityId)
    const cleanWitnesses = [...new Set(input.witnessedBy.map(normalizeWorldEntityId))]
    const key = `entity:${cleanId}`
    this.commitAtomic({
      id: `entity.${cleanId}.rev.${input.atTick}.${this.sqlite.getLatestSeq() + 1}`,
      atTick: input.atTick,
      dayOfBook: input.dayOfBook,
      dayKey: input.dayKey,
      domain: 'entity',
      actor: cleanWitnesses[0] ?? 'host',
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
          witnessedBy: cleanWitnesses,
        }
        const next: WorldEntityRecord = prior
          ? {
              ...prior,
              id: cleanId,
              label: input.label,
              placeId: input.placeId,
              placeLabel,
              visibility: input.visibility ?? prior.visibility,
              ...(input.containerLabel !== undefined ? { containerLabel: input.containerLabel } : {}),
              witnessedBy: [...new Set([...prior.witnessedBy.map(normalizeWorldEntityId), ...cleanWitnesses])],
              stateRevision: nextRevision,
              artifactVariant: input.variant,
              revisions: [...prior.revisions, revisionEntry],
            }
          : {
              id: cleanId,
              kind: 'artifact',
              label: input.label,
              placeId: input.placeId,
              placeLabel,
              acquiredTick: input.atTick,
              acquiredDay: input.dayOfBook,
              visibility: input.visibility ?? 'public',
              ...(input.containerLabel ? { containerLabel: input.containerLabel } : {}),
              witnessedBy: cleanWitnesses,
              stateRevision: 1,
              artifactVariant: input.variant,
              originText: input.note ?? `${placeLabel}的${input.label}`,
              revisions: [revisionEntry],
            }
        const changes: WorldJournalChange[] = [[key, prior ?? null, next]]
        // Mirror into Core v1 native entity storage (`e:*`) for `exportVisualSnapshotV2`.
        const d = new Draft(this.coreTables, input.atTick, `specimen.${cleanId}.${nextRevision}`)
        const isPrivate = next.visibility === 'private_container'
        if (!d.entity(cleanId)) {
          d.spawnEntity({
            id: cleanId,
            label: next.label,
            kind: next.artifactVariant,
            caps: isPrivate ? ['portable', 'pouch'] : ['portable'],
            precision: 'P3',
            v: {
              stateRevision: next.stateRevision,
              appearance: next.originText,
              ...(isPrivate ? { privateTo: cleanWitnesses[0] ?? 'qingxi' } : {}),
            },
          })
          if (d.entity(input.placeId)) d.link('at', cleanId, input.placeId)
        } else {
          d.alter(cleanId, {
            stateRevision: next.stateRevision,
            appearance: input.note ?? next.originText,
            ...(isPrivate ? { privateTo: cleanWitnesses[0] ?? 'qingxi' } : {}),
          }, { label: next.label })
        }
        for (const c of d.toJournalRow(this.sqlite.getLatestSeq() + 1, 'entity', cleanWitnesses[0] ?? 'host').changes) {
          changes.push(c)
        }
        return changes
      },
    })
    return this.getCurrentTables().records.get(key) as WorldEntityRecord
  }

  recordEvent(input: Omit<WorldEventRecord, 'placeLabel'> & { placeLabel?: string }): WorldEventRecord {
    const cleanId = normalizeWorldEntityId(input.id)
    const cleanActor = input.actorId ? normalizeWorldEntityId(input.actorId) : undefined
    const state = this.getCurrentTables()
    const place = state.records.get(`place:${input.placeId}`) as WorldPlaceRecord | undefined
    const event: WorldEventRecord = {
      ...input,
      id: cleanId,
      ...(cleanActor ? { actorId: cleanActor } : {}),
      witnessIds: input.witnessIds.map(normalizeWorldEntityId),
      placeLabel: input.placeLabel ?? place?.label ?? input.placeId,
    }
    this.commitAtomic({
      id: `event.${event.id}`,
      atTick: event.atTick,
      dayOfBook: event.dayOfBook,
      dayKey: event.dayKey,
      domain: 'event',
      actor: event.actorId ?? 'host',
      summary: event.summary,
      isInterlude: Boolean(event.isInterlude),
      mutate: () => [[`event:${event.id}`, null, event]],
    })
    return event
  }

  sketchDraft(input: {
    draftId?: string
    placeId: string
    label: string
    note?: string
    atTick: number
    dayOfBook: number
    dayKey: string
  }): WorldDraftRecord {
    const draftId = normalizeWorldEntityId(input.draftId ?? `draft.${input.placeId}.${input.dayOfBook}`)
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
      id: `draft.sketch.${draftId}.${input.atTick}.${this.sqlite.getLatestSeq() + 1}`,
      atTick: input.atTick,
      dayOfBook: input.dayOfBook,
      dayKey: input.dayKey,
      domain: 'world_draft',
      actor: 'user',
      summary: `铅笔起稿：${input.label}`,
      mutate: (state) => {
        const prior = state.records.get(key) ?? null
        const evSeq = this.sqlite.getLatestSeq() + 1
        const ev: WorldEventRecord = {
          id: `ev.draft.sketch.${draftId}.${input.atTick}.${evSeq}`,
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
    const cleanId = normalizeWorldEntityId(input.draftId)
    const key = `draft:${cleanId}`
    let updated: WorldDraftRecord | null = null
    this.commitAtomic({
      id: `draft.erase.${cleanId}.${input.atTick}.${this.sqlite.getLatestSeq() + 1}`,
      atTick: input.atTick,
      dayOfBook: input.dayOfBook,
      dayKey: input.dayKey,
      domain: 'world_draft',
      actor: 'user',
      summary: '橡皮擦去草稿',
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
    const cleanId = normalizeWorldEntityId(input.draftId)
    const key = `draft:${cleanId}`
    let updated: WorldDraftRecord | null = null
    this.commitAtomic({
      id: `draft.commit.${cleanId}.${input.atTick}.${this.sqlite.getLatestSeq() + 1}`,
      atTick: input.atTick,
      dayOfBook: input.dayOfBook,
      dayKey: input.dayKey,
      domain: 'world_draft',
      actor: input.actorId ? normalizeWorldEntityId(input.actorId) : 'user',
      summary: '定稿落笔',
      mutate: (state) => {
        const prior = state.records.get(key) as WorldDraftRecord | undefined
        if (!prior || prior.stage !== 'pencil_draft') return []
        updated = {
          ...prior,
          stage: 'committed',
          committedDay: input.dayOfBook,
          committedTick: input.atTick,
          committedByActorId: input.actorId ? normalizeWorldEntityId(input.actorId) : 'user',
          updatedAtTick: input.atTick,
        }
        const placeLabel = (state.records.get(`place:${prior.placeId}`) as WorldPlaceRecord | undefined)?.label ?? prior.placeId
        const evSeq = this.sqlite.getLatestSeq() + 1
        const ev: WorldEventRecord = {
          id: `ev.draft.commit.${cleanId}.${input.atTick}.${evSeq}`,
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
    const cleanId = normalizeWorldEntityId(input.draftId)
    const key = `draft:${cleanId}`
    let updated: WorldDraftRecord | null = null
    this.commitAtomic({
      id: `draft.trace.${cleanId}.${input.trace}.${input.atTick}.${this.sqlite.getLatestSeq() + 1}`,
      atTick: input.atTick,
      dayOfBook: input.dayOfBook,
      dayKey: input.dayKey,
      domain: 'world_draft',
      actor: input.witnessedByTaozi ? 'taozi' : 'host',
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
        const evSeq = this.sqlite.getLatestSeq() + 1
        const ev: WorldEventRecord = {
          id: `ev.draft.trace.${cleanId}.${input.trace}.${input.atTick}.${evSeq}`,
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
    const interludeId = `interlude.${fromDayKey}.${untilDayKey}.${untilTick}`

    const stateNow = this.getCurrentTables()
    if (stateNow.records.has(`interlude:${interludeId}`)) {
      return stateNow.records.get(`interlude:${interludeId}`) as WorldInterludeSummary
    }

    const livePlaces = listLivePlaces(stateNow)
    const outdoorPlaces = livePlaces.filter(p => p.id !== 'room')
    const placePool = outdoorPlaces.length > 0 ? outdoorPlaces : MINIMAL_PLACES.filter(p => p.id !== 'room')

    const roll = deterministicFloat(seed, `interlude:${fromDayKey}:${untilDayKey}`)
    const quiet = Boolean(input.allowQuiet !== false && gapDays <= 1 && roll < 0.35)
    const entries: WorldInterludeSummary['entries'] = quiet ? [] : (() => {
      const count = Math.min(3, Math.max(1, Math.ceil(gapDays / 2)))
      const out: Array<WorldInterludeSummary['entries'][number]> = []
      for (let i = 0; i < count; i++) {
        const sliceMs = input.fromWallMs + Math.round(((i + 1) / (count + 1)) * gapMs)
        const dKey = calendarDayKey(this.clock, sliceMs)
        const dBook = dayOfBookForWallMs(sliceMs, cfg.bookStartMs)
        const place = placePool[Math.floor(deterministicFloat(seed, `interlude:${interludeId}:${i}`) * placePool.length) % placePool.length]
        out.push({
          id: `${interludeId}.entry.${i + 1}`,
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
      id: `settle.${interludeId}`,
      atTick: untilTick,
      dayOfBook: endDay,
      dayKey: untilDayKey,
      domain: 'interlude',
      actor: 'host',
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
            placeId: livePlaces.find(p => p.label === item.placeLabel)?.id ?? 'coast',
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

  /** Export clean point-in-time facts with multi-observer first-person / third-person support. */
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
    const targetEventId: string | null = query.eventId ? normalizeWorldEntityId(query.eventId) : null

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
    const rawObserver = query.observerId?.trim()
    const observerId = rawObserver ? normalizeWorldEntityId(rawObserver) : 'taozi'
    const isPublicCamera = observerId === '__public_camera__' || observerId === 'public'

    const taozi = (momentTables.records.get('actor:taozi') as WorldActorRecord | undefined)
      ?? (headTables.records.get('actor:taozi') as WorldActorRecord | undefined)
    const observerActor = !isPublicCamera
      ? (momentTables.records.get(`actor:${observerId}`) as WorldActorRecord | undefined)
      : undefined
    let coreObserverPlace: string | undefined
    if (!isPublicCamera) {
      const prefix = `r:at:${observerId}->`
      for (const [rk, rv] of momentTables.records.entries()) {
        if (rk.startsWith(prefix) && rv && typeof rv === 'object') {
          coreObserverPlace = rk.slice(prefix.length)
          break
        }
      }
    }
    const momentEvents = [...momentTables.records.entries()]
      .filter(([k]) => k.startsWith('event:'))
      .map(([, v]) => v as WorldEventRecord)
      .filter(ev => ev.atTick <= atTick && ev.dayOfBook === dayOfBook)
      .sort((a, b) => a.atTick - b.atTick)

    const explicitObserverPointQuery = Boolean(rawObserver && !isPublicCamera && query.atTick !== undefined && !targetEventId)
    const observerDirectPlace = coreObserverPlace ?? observerActor?.placeId
    const anchorEvent = targetEventId
      ? (momentEvents.find(ev => ev.id === targetEventId) ?? null)
      : explicitObserverPointQuery && observerDirectPlace
        ? ([...momentEvents].reverse().find(ev => ev.placeId === observerDirectPlace || ev.witnessIds.includes(observerId)) ?? null)
        : (momentEvents.at(-1) ?? null)
    const placeId = explicitObserverPointQuery && observerDirectPlace
      ? observerDirectPlace
      : (anchorEvent?.placeId ?? observerDirectPlace ?? taozi?.placeId ?? 'room')
    const placeCore = momentTables.records.get(`e:${placeId}`) as EntityState | undefined
    const place = (momentTables.records.get(`place:${placeId}`) as WorldPlaceRecord | undefined)
      ?? (placeCore ? { id: placeId, label: placeCore.label, kind: 'outdoor' as const, description: placeCore.label } : MINIMAL_PLACES[0])

    const actors: VisualMomentFacts['actors'] = []
    const seenActorIds = new Set<string>()
    for (const [k, v] of momentTables.records.entries()) {
      if (!k.startsWith('actor:')) continue
      const actor = v as WorldActorRecord
      seenActorIds.add(actor.id)
      let actorAtPlace = actor.placeId
      if (query.atTick !== undefined) {
        const atPrefix = `r:at:${actor.id}->`
        for (const [rk, rv] of momentTables.records.entries()) {
          if (rk.startsWith(atPrefix) && rv && typeof rv === 'object') {
            actorAtPlace = rk.slice(atPrefix.length)
            break
          }
        }
      }
      const resolved = this.resolveAppellationAt(observerId, actor.id, atTick, headTables)
      actors.push({
        actorId: actor.id,
        appellationAtPage: actor.id === 'taozi' ? actor.defaultLabel : resolved.appellationAtPage,
        placeId: actorAtPlace,
        visibleToObserver: actorAtPlace === placeId && (isPublicCamera || actor.id !== observerId),
        activitySummary: actor.activitySummary,
      })
    }
    for (const [k, v] of momentTables.records.entries()) {
      if (!k.startsWith('e:') || !v || typeof v !== 'object') continue
      const ent = v as EntityState
      if (!Array.isArray(ent.caps) || !ent.caps.includes('person') || ent.lifecycle === 'retired' || seenActorIds.has(ent.id)) continue
      let entPlace: string | undefined
      const atPrefix = `r:at:${ent.id}->`
      for (const [rk, rv] of momentTables.records.entries()) {
        if (rk.startsWith(atPrefix) && rv && typeof rv === 'object') {
          entPlace = rk.slice(atPrefix.length)
          break
        }
      }
      if (!entPlace) continue
      const resolved = this.resolveAppellationAt(observerId, ent.id, atTick, headTables)
      actors.push({
        actorId: ent.id,
        appellationAtPage: ent.id === 'taozi' ? ent.label : (resolved.appellationAtPage || ent.label),
        placeId: entPlace,
        visibleToObserver: entPlace === placeId && (isPublicCamera || ent.id !== observerId),
        activitySummary: typeof ent.v?.activitySummary === 'string' ? ent.v.activitySummary : ent.label,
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
        witnessedBy: (rev?.witnessedBy ?? entity.witnessedBy ?? ['taozi']).map(normalizeWorldEntityId),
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
    const obsSuffix = observerId !== 'taozi' ? `.obs_${observerId}` : ''
    const rawSceneId = `scene.${placeId}.d${dayOfBook}.${anchorEvent?.id ?? 'ambient'}${obsSuffix}`
    const safeSceneId = rawSceneId
      .replace(/[^A-Za-z0-9._:-]/g, '_')
      .replace(/^[^A-Za-z0-9]+/, 's')
      .slice(0, 96) || `scene_d${dayOfBook}`

    return {
      worldId: scope.world,
      branchId,
      epoch: scope.epoch,
      dayOfBook,
      dayKey,
      atTick,
      eventId: anchorEvent?.id ?? null,
      sceneId: safeSceneId,
      sceneRevision: Math.max(1, momentTables.atSeq),
      observerId,
      perspective: isPublicCamera ? 'third_person' : 'first_person',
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

  /** Export an open-world `visual-snapshot/2` payload directly from Entelecheia Core v1. */
  exportVisualSnapshotV2(query: BookPageQuery = {}): VisualSnapshotV2 {
    const facts = this.exportVisualFacts(query)
    const activeBranch = this.sqlite.getActiveBranchId()
    const branchCursor = this.sqlite.getCursor(facts.branchId)
    const tablesForMoment =
      facts.branchId === activeBranch && facts.atTick >= branchCursor
        ? this.coreTables
        : Tables.fromSnapshot(normalizeLegacySnapshot(this.sqlite.reconstructTablesAt(facts.atTick, facts.branchId)))
    const safeEventId = (facts.eventId ?? `day_${facts.dayOfBook}`)
      .replace(/[^A-Za-z0-9._:-]/g, '_')
      .replace(/^[^A-Za-z0-9]+/, 'ev')
      .slice(0, 96) || `day_${facts.dayOfBook}`
    return coreExportVisualSnapshotV2(tablesForMoment, {
      scope: {
        world: facts.worldId,
        branch: facts.branchId,
        epoch: facts.epoch,
      },
      at: facts.atTick,
      placeId: facts.placeId as EntityId,
      viewMode: facts.perspective,
      ...(facts.perspective === 'first_person' ? { observer: facts.observerId as EntityId } : {}),
      intent: 'event',
      event: safeEventId,
      step: Math.max(1, facts.sceneRevision),
      sceneId: facts.sceneId,
      sceneRevision: facts.sceneRevision,
      weather: facts.weather,
      daypart: facts.daypart,
    })
  }

  listAvailableBookDays(
    branchId?: string,
    buildVisualSlot?: (facts: VisualMomentFacts) => PageVisualSlot | undefined,
    summarizeDayVisual?: (worldId: string, branchId: string, dayOfBook: number) => { hasAdopted: boolean; hasLateCandidate: boolean } | undefined,
  ): BookPageDayIndex[] {
    const scope = this.sqlite.getScope(branchId)
    const targetBranch = scope.branch
    const nowMs = this.clock.nowMs()
    const todayOfBook = this.getCurrentDayOfBook(nowMs)
    const todayKey = calendarDayKey(this.clock, nowMs)
    const indexRows = this.sqlite.listPageIndex(targetBranch)

    const byDay = new Map<number, BookPageDayIndex>()
    for (const row of indexRows) {
      let hasVisual = row.hasVisual
      let hasLateCandidate = false
      if (buildVisualSlot) {
        const slot = buildVisualSlot(this.exportVisualFacts({ branchId: targetBranch, dayOfBook: row.dayOfBook }))
        if (slot) {
          hasVisual = hasVisual || Boolean(slot.tier1Atelier.adoptedCandidate)
          hasLateCandidate = slot.tier1Atelier.historicalLateCount > 0 || slot.tier1Atelier.pendingCandidates.length > 0
        }
      }
      const daySummary = summarizeDayVisual?.(scope.world, targetBranch, row.dayOfBook)
      if (daySummary) {
        hasVisual = hasVisual || daySummary.hasAdopted
        hasLateCandidate = hasLateCandidate || daySummary.hasLateCandidate
      }
      byDay.set(row.dayOfBook, {
        dayOfBook: row.dayOfBook,
        dayKey: row.dayKey,
        hasVisual,
        ...(hasLateCandidate ? { hasLateCandidate: true } : {}),
        isInterlude: row.isInterlude,
      })
    }
    if (!byDay.has(todayOfBook)) {
      const todaySlot = buildVisualSlot ? buildVisualSlot(this.exportVisualFacts({ branchId: targetBranch, dayOfBook: todayOfBook })) : undefined
      const todaySummary = summarizeDayVisual?.(scope.world, targetBranch, todayOfBook)
      const hasVisual = Boolean(todaySlot?.tier1Atelier.adoptedCandidate) || Boolean(todaySummary?.hasAdopted)
      const hasLate = Boolean(todaySlot && (todaySlot.tier1Atelier.historicalLateCount > 0 || todaySlot.tier1Atelier.pendingCandidates.length > 0)) || Boolean(todaySummary?.hasLateCandidate)
      byDay.set(todayOfBook, {
        dayOfBook: todayOfBook,
        dayKey: todayKey,
        hasVisual,
        ...(hasLate ? { hasLateCandidate: true } : {}),
        isInterlude: false,
      })
    }
    return [...byDay.values()].sort((a, b) => a.dayOfBook - b.dayOfBook)
  }

  buildBookPage(
    query: BookPageQuery = {},
    buildVisualSlot?: (facts: VisualMomentFacts) => PageVisualSlot | undefined,
    summarizeDayVisual?: (worldId: string, branchId: string, dayOfBook: number) => { hasAdopted: boolean; hasLateCandidate: boolean } | undefined,
  ): BookPageView {
    const facts = this.exportVisualFacts(query)
    const headTables = this.getCurrentTables(facts.branchId)
    const headTick = Math.max(this.sqlite.getCursor(facts.branchId), this.getCurrentTick())
    const availableDays = this.listAvailableBookDays(facts.branchId, buildVisualSlot, summarizeDayVisual)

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

  buildChronicle(branchId?: string): ScheduleChronicleView {
    const state = this.getCurrentTables(branchId)
    const headTick = Math.max(this.sqlite.getCursor(branchId), this.getCurrentTick())

    const interludes: WorldInterludeSummary[] = [...state.records.entries()]
      .filter(([k]) => k.startsWith('interlude:'))
      .map(([, v]) => v as WorldInterludeSummary)
      .sort((a, b) => a.fromTick - b.fromTick)

    const witnessedByActor = new Map<string, WorldEventRecord[]>()
    for (const [ek, evRaw] of state.records.entries()) {
      if (!ek.startsWith('event:')) continue
      const ev = evRaw as WorldEventRecord
      if (!ev.actorId) continue
      if (ev.visibility === 'private' && !ev.witnessIds.includes('taozi')) continue
      if (!ev.witnessIds.includes('taozi') && !ev.witnessIds.includes('user')) continue
      const cleanAct = normalizeWorldEntityId(ev.actorId)
      const bucket = witnessedByActor.get(cleanAct) ?? []
      bucket.push(ev)
      witnessedByActor.set(cleanAct, bucket)
    }

    const demoSeed = process.env.LCA_WORLD_DEMO_SEED === '1'
    const residents: ResidentCrossWallDossier[] = []
    for (const [k, v] of state.records.entries()) {
      if (!k.startsWith('actor:')) continue
      const actor = v as WorldActorRecord
      if (actor.dshManaged || actor.id === 'taozi') continue
      const witnessedEvents = (witnessedByActor.get(actor.id) ?? []).sort((a, b) => a.atTick - b.atTick)
      const hasMet = demoSeed
        ? Boolean(actor.firstMetDay !== null || actor.canBorrowTerminal || actor.sharedHistoryFacet.length > 0 || witnessedEvents.length > 0)
        : Boolean(actor.firstMetDay !== null || actor.sharedHistoryFacet.length > 0 || witnessedEvents.length > 0)
      if (!hasMet) continue

      const resolved = this.resolveAppellationAt('taozi', actor.id, headTick, state)
      const appRec = state.records.get(`appellation:taozi:${actor.id}`) as WorldAppellationRecord | undefined
      const witnessedPlaces = [...new Set(witnessedEvents.map(e => e.placeLabel).filter(Boolean))]
      const currentPlaceLabel = (state.records.get(`place:${actor.placeId}`) as WorldPlaceRecord | undefined)?.label
      const familiarPlaces = demoSeed
        ? [...actor.familiarPlacesFacet]
        : (witnessedPlaces.length > 0 ? witnessedPlaces : (currentPlaceLabel ? [currentPlaceLabel] : []))
      const latestShared = actor.sharedHistoryFacet.at(-1)?.summary ?? witnessedEvents.at(-1)?.summary
      const recentTrace = demoSeed
        ? actor.recentTraceFacet
        : (latestShared ?? '曾在外出时照过一面。')

      residents.push({
        actorId: actor.id,
        currentAppellation: resolved.appellationAtPage,
        firstMetDay: actor.firstMetDay ?? witnessedEvents[0]?.dayOfBook ?? null,
        ...(appRec?.history[0]?.label ? { firstMetAppellation: appRec.history[0].label } : {}),
        whoFacet: actor.whoFacet,
        familiarPlacesFacet: familiarPlaces,
        recentTraceFacet: recentTrace,
        sharedHistoryFacet: actor.sharedHistoryFacet.length > 0
          ? actor.sharedHistoryFacet.map(h => ({ ...h }))
          : witnessedEvents.slice(-3).map(e => ({ dayOfBook: e.dayOfBook, summary: e.summary })),
        canBorrowTerminal: this.canResidentBorrowTerminal(actor),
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

  canResidentBorrowTerminal(actor: WorldActorRecord | null | undefined): boolean {
    if (!actor || actor.dshManaged || !actor.canBorrowTerminal) return false
    if (process.env.LCA_WORLD_DEMO_SEED === '1') return true
    return actor.terminalGrantedAtTick != null && actor.firstMetDay !== null
  }

  grantTerminalBorrow(input: {
    actorId: string
    atTick?: number
    dayOfBook?: number
    dayKey?: string
    summary?: string
  }): boolean {
    const cleanId = normalizeWorldEntityId(input.actorId)
    const nowMs = this.clock.nowMs()
    const atTick = input.atTick ?? this.getCurrentTick(nowMs)
    const dayOfBook = input.dayOfBook ?? this.getCurrentDayOfBook(nowMs)
    const dayKey = input.dayKey ?? calendarDayKey(this.clock, nowMs)
    const summary = input.summary ?? '来房间借用了一会儿桌前终端。'
    const res = this.commitAtomic({
      id: `terminal.grant.${cleanId}.${atTick}.${this.sqlite.getLatestSeq() + 1}`,
      atTick,
      dayOfBook,
      dayKey,
      domain: 'terminal_grant',
      actor: cleanId,
      summary,
      mutate: (state) => {
        const key = `actor:${cleanId}`
        const prior = state.records.get(key) as WorldActorRecord | undefined
        if (!prior || prior.dshManaged) return []
        const next: WorldActorRecord = {
          ...prior,
          firstMetDay: prior.firstMetDay ?? dayOfBook,
          canBorrowTerminal: true,
          terminalGrantedAtTick: atTick,
          sharedHistoryFacet: [...prior.sharedHistoryFacet.slice(-11), { dayOfBook, summary }],
        }
        return [[key, prior, next]]
      },
    })
    return res.committed
  }

  getResident(actorId: string, branchId?: string): WorldActorRecord | null {
    const cleanId = normalizeWorldEntityId(actorId)
    const state = this.getCurrentTables(branchId)
    const actor = state.records.get(`actor:${cleanId}`) as WorldActorRecord | undefined
    return actor && !actor.dshManaged ? actor : null
  }
}
