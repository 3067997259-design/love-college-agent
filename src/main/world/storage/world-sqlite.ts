import Database from 'better-sqlite3'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, unlinkSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

export type WorldJournalChange = [key: string, before: unknown, after: unknown]
export type WorldJournalRead = [key: string, version: number]

export interface WorldJournalRow {
  seq: number
  id: string
  at: number
  domain: string
  actor?: string | null
  summary?: string
  reads: WorldJournalRead[]
  changes: WorldJournalChange[]
  meta?: Record<string, unknown>
}

export interface SerializedWorldTables {
  records: Array<[string, unknown]>
  versions: Array<[string, number]>
}

export interface WorldEngineScope {
  world: string
  branch: string
  epoch: number
  rulesVersion: string
  policyVersion: number
}

export interface WorldBranchMeta {
  branchId: string
  parentBranchId: string | null
  forkSeq: number
  forkTick: number
  headSeq: number
  cursorTick: number
  status: 'active' | 'archived'
  createdAtMs: number
}

export interface WorldPageIndexRow {
  branchId: string
  dayOfBook: number
  dayKey: string
  minSeq: number
  maxSeq: number
  minTick: number
  maxTick: number
  hasVisual: boolean
  isInterlude: boolean
}

export interface ReconstructedWorldTables {
  branchId: string
  atSeq: number
  atTick: number
  records: Map<string, unknown>
  versions: Map<string, number>
}

/**
 * Matches LCA-Entelecheia Core v1 `WorldPersistenceAdapter` contract
 * while running natively on LCA's Electron-ABI `better-sqlite3`.
 */
export interface WorldPersistenceAdapter {
  readonly epoch: number
  readonly checkpointInterval?: number
  appendRow(row: WorldJournalRow, tablesAfter?: SerializedWorldTables | null): void
  advanceIdleCursor(at: number): void
  loadSnapshotAt(at: number): { checkpointSeq: number; snapshot: SerializedWorldTables; tailRows: WorldJournalRow[] }
  loadSnapshotAtSeq(seq: number): { checkpointSeq: number; snapshot: SerializedWorldTables; tailRows: WorldJournalRow[] }
  getCursor(): number
  getLatestSeq(): number
  listRows(fromSeq?: number, toSeq?: number): WorldJournalRow[]
  getWorldSeed(): string
  setWorldSeed(seed: string | number): void
  forkBranch(
    newBranchId: string,
    options?: { at?: number; seq?: number; scope?: Partial<WorldEngineScope>; setActive?: boolean },
  ): BetterSqliteWorldAdapter
  close(): void
}

export interface OpenWorldSqliteOptions {
  worldId?: string
  initialBranchId?: string
  initialAt?: number
  initialWallMs?: number
  checkpointInterval?: number
  worldSeed?: string | number
  rulesVersion?: string
  policyVersion?: number
  minEpoch?: number
  initialTables?: SerializedWorldTables
}

interface MetaDbRow {
  world_id: string
  world_seed: string
  active_branch_id: string
  epoch: number
  rules_version: string
  policy_version: number
  checkpoint_interval: number
  created_at_ms: number
  settled_wall_ms: number
}

interface BranchDbRow {
  branch_id: string
  parent_branch_id: string | null
  fork_seq: number
  fork_tick: number
  head_seq: number
  cursor_tick: number
  status: string
  created_at_ms: number
}

interface ChainSegment {
  branchId: string
  minSeqExclusive: number
  maxSeqInclusive: number
}

function stableDigest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value) ?? 'null').digest('hex')
}

function normalizeSeed(seed?: string | number): string {
  if (typeof seed === 'string' && seed.trim().length > 0) return seed.trim()
  if (typeof seed === 'number' && Number.isFinite(seed)) return String(seed)
  return randomBytes(32).toString('hex')
}

function toBranchMeta(row: BranchDbRow): WorldBranchMeta {
  return {
    branchId: row.branch_id,
    parentBranchId: row.parent_branch_id,
    forkSeq: row.fork_seq,
    forkTick: row.fork_tick,
    headSeq: row.head_seq,
    cursorTick: row.cursor_tick,
    status: row.status === 'archived' ? 'archived' : 'active',
    createdAtMs: row.created_at_ms,
  }
}

export function applyJournalRows(
  snapshot: SerializedWorldTables,
  tailRows: readonly WorldJournalRow[],
): { records: Map<string, unknown>; versions: Map<string, number>; lastSeq: number; lastTick: number } {
  const records = new Map<string, unknown>(snapshot.records.map(([k, v]) => [k, structuredClone(v)]))
  const versions = new Map<string, number>(snapshot.versions)
  let lastSeq = 0
  let lastTick = 0
  for (const row of tailRows) {
    lastSeq = Math.max(lastSeq, row.seq)
    lastTick = Math.max(lastTick, row.at)
    for (const [key, _before, after] of row.changes) {
      if (after === undefined || after === null) {
        records.delete(key)
      } else {
        records.set(key, structuredClone(after))
      }
      versions.set(key, (versions.get(key) ?? 0) + 1)
    }
  }
  return { records, versions, lastSeq, lastTick }
}

/**
 * Multi-branch Copy-on-Write SQLite world store backed by `better-sqlite3` (WAL).
 * - `forkBranch` is O(1): inserts one row into `world_branches` with zero journal copying.
 * - Reads stitch ancestor branch segments `<= fork_seq` transparently.
 * - Monotonic `epoch` fencing rejects stale writers and stale async renders across restores.
 */
export class BetterSqliteWorldAdapter implements WorldPersistenceAdapter {
  private readonly db: Database.Database
  private readonly ownsDb: boolean
  private closed = false
  private currentEpoch: number
  private boundBranchId: string | null
  readonly checkpointInterval: number

  private constructor(
    db: Database.Database,
    epoch: number,
    checkpointInterval: number,
    ownsDb: boolean,
    boundBranchId: string | null,
  ) {
    this.db = db
    this.currentEpoch = epoch
    this.checkpointInterval = checkpointInterval
    this.ownsDb = ownsDb
    this.boundBranchId = boundBranchId
  }

  static open(dbPath: string, options: OpenWorldSqliteOptions = {}): BetterSqliteWorldAdapter {
    const resolved = dbPath === ':memory:' ? dbPath : resolve(dbPath)
    if (resolved !== ':memory:') {
      mkdirSync(dirname(resolved), { recursive: true })
    }
    const db = new Database(resolved)
    db.pragma('journal_mode = WAL')
    db.pragma('synchronous = NORMAL')
    db.pragma('foreign_keys = ON')
    db.pragma('trusted_schema = OFF')

    db.exec(`
      CREATE TABLE IF NOT EXISTS world_meta (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        world_id TEXT NOT NULL,
        world_seed TEXT NOT NULL,
        active_branch_id TEXT NOT NULL,
        epoch INTEGER NOT NULL,
        rules_version TEXT NOT NULL,
        policy_version INTEGER NOT NULL,
        checkpoint_interval INTEGER NOT NULL,
        created_at_ms INTEGER NOT NULL,
        settled_wall_ms INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS world_branches (
        branch_id TEXT PRIMARY KEY,
        parent_branch_id TEXT,
        fork_seq INTEGER NOT NULL,
        fork_tick INTEGER NOT NULL,
        head_seq INTEGER NOT NULL,
        cursor_tick INTEGER NOT NULL,
        status TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS world_journal (
        branch_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        decision_id TEXT NOT NULL,
        at_tick INTEGER NOT NULL,
        domain TEXT NOT NULL,
        actor TEXT,
        summary TEXT,
        row_json TEXT NOT NULL,
        digest TEXT NOT NULL,
        PRIMARY KEY (branch_id, seq),
        UNIQUE (branch_id, decision_id)
      );
      CREATE INDEX IF NOT EXISTS idx_world_journal_branch_tick ON world_journal (branch_id, at_tick, seq);
      CREATE TABLE IF NOT EXISTS world_checkpoints (
        branch_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        at_tick INTEGER NOT NULL,
        tables_json TEXT NOT NULL,
        digest TEXT NOT NULL,
        PRIMARY KEY (branch_id, seq)
      );
      CREATE INDEX IF NOT EXISTS idx_world_checkpoints_branch_tick ON world_checkpoints (branch_id, at_tick, seq);
      CREATE TABLE IF NOT EXISTS world_page_index (
        branch_id TEXT NOT NULL,
        day_of_book INTEGER NOT NULL,
        day_key TEXT NOT NULL,
        min_seq INTEGER NOT NULL,
        max_seq INTEGER NOT NULL,
        min_tick INTEGER NOT NULL,
        max_tick INTEGER NOT NULL,
        has_visual INTEGER NOT NULL,
        is_interlude INTEGER NOT NULL,
        PRIMARY KEY (branch_id, day_of_book)
      );
      CREATE TABLE IF NOT EXISTS world_kv (
        k TEXT PRIMARY KEY,
        v TEXT NOT NULL
      );
    `)

    try {
      const meta = db.transaction(() => {
        const prior = db.prepare('SELECT * FROM world_meta WHERE id = 1').get() as MetaDbRow | undefined
        if (!prior) {
          const worldId = options.worldId ?? 'book-default'
          const branchId = options.initialBranchId ?? 'main'
          const seed = normalizeSeed(options.worldSeed)
          const initialAt = Math.max(0, Math.floor(options.initialAt ?? 0))
          const wallMs = Math.max(0, Math.floor(options.initialWallMs ?? 0))
          const interval = Math.max(1, Math.floor(options.checkpointInterval ?? 32))
          const epoch = Math.max(1, Math.floor(options.minEpoch ?? 1))
          const rulesVersion = options.rulesVersion ?? '2.0.0'
          const policyVersion = Math.max(1, Math.floor(options.policyVersion ?? 1))
          const initSnap: SerializedWorldTables = options.initialTables ?? { records: [], versions: [] }

          db.prepare(`
            INSERT INTO world_meta (id, world_id, world_seed, active_branch_id, epoch, rules_version, policy_version, checkpoint_interval, created_at_ms, settled_wall_ms)
            VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(worldId, seed, branchId, epoch, rulesVersion, policyVersion, interval, wallMs, wallMs)

          db.prepare(`
            INSERT INTO world_branches (branch_id, parent_branch_id, fork_seq, fork_tick, head_seq, cursor_tick, status, created_at_ms)
            VALUES (?, NULL, 0, ?, 0, ?, 'active', ?)
          `).run(branchId, initialAt, initialAt, wallMs)

          db.prepare(`
            INSERT INTO world_checkpoints (branch_id, seq, at_tick, tables_json, digest)
            VALUES (?, 0, ?, ?, ?)
          `).run(branchId, initialAt, JSON.stringify(initSnap), stableDigest(initSnap))
        } else {
          const nextEpoch = Math.max(prior.epoch + 1, Math.floor(options.minEpoch ?? 1))
          db.prepare('UPDATE world_meta SET epoch = ? WHERE id = 1').run(nextEpoch)
        }
        return db.prepare('SELECT * FROM world_meta WHERE id = 1').get() as MetaDbRow
      })()

      return new BetterSqliteWorldAdapter(
        db,
        meta.epoch,
        options.checkpointInterval ?? meta.checkpoint_interval,
        true,
        null,
      )
    } catch (error) {
      db.close()
      throw error
    }
  }

  get epoch(): number {
    return this.currentEpoch
  }

  private assertOpenAndFenced(): void {
    if (this.closed) throw new Error('WORLD_STORE_CLOSED')
    const row = this.db.prepare('SELECT epoch FROM world_meta WHERE id = 1').get() as { epoch: number } | undefined
    if (!row || row.epoch !== this.currentEpoch) {
      throw new Error('WORLD_STALE_WRITER')
    }
  }

  private readMeta(): MetaDbRow {
    if (this.closed) throw new Error('WORLD_STORE_CLOSED')
    const row = this.db.prepare('SELECT * FROM world_meta WHERE id = 1').get() as MetaDbRow | undefined
    if (!row) throw new Error('WORLD_META_MISSING')
    return row
  }

  private resolveTargetBranchId(branchId?: string): string {
    return branchId ?? this.boundBranchId ?? this.readMeta().active_branch_id
  }

  private resolveAncestorChain(branchId: string): ChainSegment[] {
    const raw: BranchDbRow[] = []
    const visited = new Set<string>()
    let cursor: string | null = branchId
    while (cursor) {
      if (visited.has(cursor)) throw new Error('WORLD_BRANCH_CYCLE')
      visited.add(cursor)
      const row = this.db.prepare('SELECT * FROM world_branches WHERE branch_id = ?').get(cursor) as BranchDbRow | undefined
      if (!row) throw new Error(`WORLD_BRANCH_NOT_FOUND:${cursor}`)
      raw.push(row)
      cursor = row.parent_branch_id
    }
    raw.reverse()
    const segments: ChainSegment[] = []
    for (let i = 0; i < raw.length; i++) {
      const current = raw[i]
      const child = raw[i + 1]
      segments.push({
        branchId: current.branch_id,
        minSeqExclusive: i === 0 ? 0 : current.fork_seq,
        maxSeqInclusive: child ? child.fork_seq : current.head_seq,
      })
    }
    return segments
  }

  getScope(branchId?: string): WorldEngineScope {
    const meta = this.readMeta()
    return {
      world: meta.world_id,
      branch: this.resolveTargetBranchId(branchId),
      epoch: meta.epoch,
      rulesVersion: meta.rules_version,
      policyVersion: meta.policy_version,
    }
  }

  getActiveBranchId(): string {
    return this.readMeta().active_branch_id
  }

  getWorldSeed(): string {
    return this.readMeta().world_seed
  }

  setWorldSeed(seed: string | number): void {
    const value = normalizeSeed(seed)
    this.db.transaction(() => {
      this.assertOpenAndFenced()
      this.db.prepare('UPDATE world_meta SET world_seed = ? WHERE id = 1').run(value)
    })()
  }

  getSettledWallMs(): number {
    return this.readMeta().settled_wall_ms
  }

  setSettledWallMs(atMs: number): void {
    const next = Math.max(0, Math.floor(atMs))
    this.db.transaction(() => {
      this.assertOpenAndFenced()
      this.db.prepare('UPDATE world_meta SET settled_wall_ms = MAX(settled_wall_ms, ?) WHERE id = 1').run(next)
    })()
  }

  getKv(key: string): string | null {
    if (this.closed) throw new Error('WORLD_STORE_CLOSED')
    const row = this.db.prepare('SELECT v FROM world_kv WHERE k = ?').get(key) as { v: string } | undefined
    return row?.v ?? null
  }

  setKv(key: string, value: string): void {
    this.db.transaction(() => {
      this.assertOpenAndFenced()
      this.db.prepare('INSERT OR REPLACE INTO world_kv (k, v) VALUES (?, ?)').run(key, value)
    })()
  }

  bumpEpoch(minNextEpoch?: number): number {
    return this.db.transaction(() => {
      if (this.closed) throw new Error('WORLD_STORE_CLOSED')
      const meta = this.readMeta()
      const next = Math.max(meta.epoch + 1, Math.floor(minNextEpoch ?? meta.epoch + 1))
      this.db.prepare('UPDATE world_meta SET epoch = ? WHERE id = 1').run(next)
      this.currentEpoch = next
      return next
    })()
  }

  getBranchMeta(branchId?: string): WorldBranchMeta | null {
    if (this.closed) throw new Error('WORLD_STORE_CLOSED')
    const target = this.resolveTargetBranchId(branchId)
    const row = this.db.prepare('SELECT * FROM world_branches WHERE branch_id = ?').get(target) as BranchDbRow | undefined
    return row ? toBranchMeta(row) : null
  }

  listBranches(): WorldBranchMeta[] {
    if (this.closed) throw new Error('WORLD_STORE_CLOSED')
    const rows = this.db.prepare('SELECT * FROM world_branches ORDER BY created_at_ms ASC, branch_id ASC').all() as BranchDbRow[]
    return rows.map(toBranchMeta)
  }

  switchBranch(branchId: string): WorldBranchMeta {
    return this.db.transaction(() => {
      this.assertOpenAndFenced()
      const row = this.db.prepare('SELECT * FROM world_branches WHERE branch_id = ?').get(branchId) as BranchDbRow | undefined
      if (!row) throw new Error(`WORLD_BRANCH_NOT_FOUND:${branchId}`)
      this.db.prepare('UPDATE world_meta SET active_branch_id = ? WHERE id = 1').run(branchId)
      return toBranchMeta(row)
    })()
  }

  forBranch(branchId: string): BetterSqliteWorldAdapter {
    const existing = this.getBranchMeta(branchId)
    if (!existing) throw new Error(`WORLD_BRANCH_NOT_FOUND:${branchId}`)
    return new BetterSqliteWorldAdapter(this.db, this.currentEpoch, this.checkpointInterval, false, branchId)
  }

  getCursor(branchId?: string): number {
    const meta = this.getBranchMeta(branchId)
    if (!meta) throw new Error('WORLD_BRANCH_NOT_FOUND')
    return meta.cursorTick
  }

  getLatestSeq(branchId?: string): number {
    const meta = this.getBranchMeta(branchId)
    if (!meta) throw new Error('WORLD_BRANCH_NOT_FOUND')
    return meta.headSeq
  }

  appendRow(row: WorldJournalRow, tablesAfter?: SerializedWorldTables | null): void {
    const branchId = this.resolveTargetBranchId()
    this.db.transaction(() => {
      this.assertOpenAndFenced()
      const branch = this.db.prepare('SELECT * FROM world_branches WHERE branch_id = ?').get(branchId) as BranchDbRow | undefined
      if (!branch) throw new Error(`WORLD_BRANCH_NOT_FOUND:${branchId}`)
      if (row.seq !== branch.head_seq + 1) {
        throw new Error(`WORLD_SEQ_CONFLICT:expected=${branch.head_seq + 1}:actual=${row.seq}`)
      }
      const digest = stableDigest(row)
      this.db.prepare(`
        INSERT INTO world_journal (branch_id, seq, decision_id, at_tick, domain, actor, summary, row_json, digest)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        branchId,
        row.seq,
        row.id,
        row.at,
        row.domain,
        row.actor ?? null,
        row.summary ?? null,
        JSON.stringify(row),
        digest,
      )

      const updated = this.db.prepare(`
        UPDATE world_branches
        SET head_seq = ?, cursor_tick = MAX(cursor_tick, ?)
        WHERE branch_id = ? AND head_seq = ?
      `).run(row.seq, row.at, branchId, branch.head_seq)
      if (updated.changes !== 1) throw new Error('WORLD_STALE_WRITER')

      const shouldCheckpoint = tablesAfter && (row.seq % this.checkpointInterval === 0 || row.seq === 1)
      if (shouldCheckpoint && tablesAfter) {
        this.db.prepare(`
          INSERT OR REPLACE INTO world_checkpoints (branch_id, seq, at_tick, tables_json, digest)
          VALUES (?, ?, ?, ?, ?)
        `).run(branchId, row.seq, row.at, JSON.stringify(tablesAfter), stableDigest(tablesAfter))
      }
    })()
  }

  writeCheckpoint(seq: number, atTick: number, tables: SerializedWorldTables, branchId?: string): void {
    const target = this.resolveTargetBranchId(branchId)
    this.db.transaction(() => {
      this.assertOpenAndFenced()
      this.db.prepare(`
        INSERT OR REPLACE INTO world_checkpoints (branch_id, seq, at_tick, tables_json, digest)
        VALUES (?, ?, ?, ?, ?)
      `).run(target, seq, atTick, JSON.stringify(tables), stableDigest(tables))
    })()
  }

  advanceIdleCursor(at: number): void {
    const branchId = this.resolveTargetBranchId()
    const target = Math.max(0, Math.floor(at))
    this.db.transaction(() => {
      this.assertOpenAndFenced()
      this.db.prepare(`
        UPDATE world_branches SET cursor_tick = MAX(cursor_tick, ?) WHERE branch_id = ?
      `).run(target, branchId)
    })()
  }

  listRows(fromSeq = 1, toSeq?: number, branchId?: string): WorldJournalRow[] {
    if (this.closed) throw new Error('WORLD_STORE_CLOSED')
    const target = this.resolveTargetBranchId(branchId)
    const chain = this.resolveAncestorChain(target)
    const upper = toSeq === undefined ? Number.MAX_SAFE_INTEGER : toSeq
    const rows: WorldJournalRow[] = []
    const stmt = this.db.prepare(`
      SELECT row_json FROM world_journal
      WHERE branch_id = ? AND seq > ? AND seq <= ? AND seq >= ?
      ORDER BY seq ASC
    `)
    for (const seg of chain) {
      const segUpper = Math.min(seg.maxSeqInclusive, upper)
      if (segUpper <= seg.minSeqExclusive || segUpper < fromSeq) continue
      const fetched = stmt.all(seg.branchId, seg.minSeqExclusive, segUpper, fromSeq) as Array<{ row_json: string }>
      for (const entry of fetched) {
        rows.push(JSON.parse(entry.row_json) as WorldJournalRow)
      }
    }
    return rows
  }

  loadSnapshotAtSeq(seq: number, branchId?: string): { checkpointSeq: number; snapshot: SerializedWorldTables; tailRows: WorldJournalRow[] } {
    if (this.closed) throw new Error('WORLD_STORE_CLOSED')
    const target = this.resolveTargetBranchId(branchId)
    const chain = this.resolveAncestorChain(target)
    const headSeq = chain.at(-1)?.maxSeqInclusive ?? 0
    const boundedSeq = Math.max(0, Math.min(seq, headSeq))

    let bestCp: { seq: number; tablesJson: string } | null = null
    const cpStmt = this.db.prepare(`
      SELECT seq, tables_json FROM world_checkpoints
      WHERE branch_id = ? AND seq >= ? AND seq <= ?
      ORDER BY seq DESC LIMIT 1
    `)
    for (const seg of chain) {
      const segUpper = Math.min(seg.maxSeqInclusive, boundedSeq)
      const segLower = seg.minSeqExclusive === 0 ? 0 : seg.minSeqExclusive + 1
      if (segUpper < segLower) continue
      const candidate = cpStmt.get(seg.branchId, segLower, segUpper) as { seq: number; tables_json: string } | undefined
      if (candidate && (!bestCp || candidate.seq >= bestCp.seq)) {
        bestCp = { seq: candidate.seq, tablesJson: candidate.tables_json }
      }
    }

    const checkpointSeq = bestCp?.seq ?? 0
    const snapshot: SerializedWorldTables = bestCp
      ? JSON.parse(bestCp.tablesJson) as SerializedWorldTables
      : { records: [], versions: [] }
    const tailRows = boundedSeq > checkpointSeq ? this.listRows(checkpointSeq + 1, boundedSeq, target) : []
    return { checkpointSeq, snapshot, tailRows }
  }

  loadSnapshotAt(at: number, branchId?: string): { checkpointSeq: number; snapshot: SerializedWorldTables; tailRows: WorldJournalRow[] } {
    if (this.closed) throw new Error('WORLD_STORE_CLOSED')
    const target = this.resolveTargetBranchId(branchId)
    const chain = this.resolveAncestorChain(target)
    let maxSeqAtTick = 0
    const maxStmt = this.db.prepare(`
      SELECT MAX(seq) AS max_seq FROM world_journal
      WHERE branch_id = ? AND seq > ? AND seq <= ? AND at_tick <= ?
    `)
    for (const seg of chain) {
      if (seg.maxSeqInclusive <= seg.minSeqExclusive) continue
      const row = maxStmt.get(seg.branchId, seg.minSeqExclusive, seg.maxSeqInclusive, at) as { max_seq: number | null } | undefined
      if (row?.max_seq != null && row.max_seq > maxSeqAtTick) {
        maxSeqAtTick = row.max_seq
      }
    }
    return this.loadSnapshotAtSeq(maxSeqAtTick, target)
  }

  reconstructTablesAtSeq(seq: number, branchId?: string): ReconstructedWorldTables {
    const target = this.resolveTargetBranchId(branchId)
    const { checkpointSeq, snapshot, tailRows } = this.loadSnapshotAtSeq(seq, target)
    const applied = applyJournalRows(snapshot, tailRows)
    const resolvedSeq = Math.max(checkpointSeq, applied.lastSeq)
    const resolvedTick = tailRows.length > 0 ? applied.lastTick : (this.getBranchMeta(target)?.forkTick ?? 0)
    return {
      branchId: target,
      atSeq: resolvedSeq,
      atTick: resolvedTick,
      records: applied.records,
      versions: applied.versions,
    }
  }

  reconstructTablesAt(atTick: number, branchId?: string): ReconstructedWorldTables {
    const target = this.resolveTargetBranchId(branchId)
    const { checkpointSeq, snapshot, tailRows } = this.loadSnapshotAt(atTick, target)
    const applied = applyJournalRows(snapshot, tailRows)
    const resolvedSeq = Math.max(checkpointSeq, applied.lastSeq)
    return {
      branchId: target,
      atSeq: resolvedSeq,
      atTick,
      records: applied.records,
      versions: applied.versions,
    }
  }

  /**
   * O(1) Copy-on-Write branch fork: inserts a single metadata row into `world_branches`
   * without duplicating any journal rows or checkpoints from the parent branch.
   */
  forkBranch(
    newBranchId: string,
    options: { at?: number; seq?: number; scope?: Partial<WorldEngineScope>; setActive?: boolean; createdAtMs?: number } = {},
  ): BetterSqliteWorldAdapter {
    const parentId = this.resolveTargetBranchId()
    if (!newBranchId || newBranchId.length > 160) throw new Error('WORLD_INVALID_BRANCH_ID')

    this.db.transaction(() => {
      this.assertOpenAndFenced()
      const existing = this.db.prepare('SELECT branch_id FROM world_branches WHERE branch_id = ?').get(newBranchId)
      if (existing) throw new Error(`WORLD_BRANCH_EXISTS:${newBranchId}`)
      const parent = this.db.prepare('SELECT * FROM world_branches WHERE branch_id = ?').get(parentId) as BranchDbRow | undefined
      if (!parent) throw new Error(`WORLD_BRANCH_NOT_FOUND:${parentId}`)

      let forkSeq = parent.head_seq
      let forkTick = parent.cursor_tick
      if (options.seq !== undefined) {
        forkSeq = Math.max(0, Math.min(Math.floor(options.seq), parent.head_seq))
        const rowAtSeq = this.listRows(forkSeq, forkSeq, parentId)[0]
        forkTick = rowAtSeq ? rowAtSeq.at : (forkSeq === 0 ? parent.fork_tick : Math.min(parent.cursor_tick, forkTick))
      } else if (options.at !== undefined) {
        const snap = this.loadSnapshotAt(options.at, parentId)
        forkSeq = snap.tailRows.at(-1)?.seq ?? snap.checkpointSeq
        forkTick = Math.max(0, Math.floor(options.at))
      }

      const createdAtMs = Math.max(0, Math.floor(options.createdAtMs ?? this.readMeta().settled_wall_ms))
      this.db.prepare(`
        INSERT INTO world_branches (branch_id, parent_branch_id, fork_seq, fork_tick, head_seq, cursor_tick, status, created_at_ms)
        VALUES (?, ?, ?, ?, ?, ?, 'active', ?)
      `).run(newBranchId, parentId, forkSeq, forkTick, forkSeq, forkTick, createdAtMs)

      if (options.setActive) {
        this.db.prepare('UPDATE world_meta SET active_branch_id = ? WHERE id = 1').run(newBranchId)
      }
    })()

    return new BetterSqliteWorldAdapter(this.db, this.currentEpoch, this.checkpointInterval, false, newBranchId)
  }

  upsertPageIndex(entry: WorldPageIndexRow): void {
    this.db.transaction(() => {
      this.assertOpenAndFenced()
      this.db.prepare(`
        INSERT INTO world_page_index (branch_id, day_of_book, day_key, min_seq, max_seq, min_tick, max_tick, has_visual, is_interlude)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (branch_id, day_of_book) DO UPDATE SET
          day_key = excluded.day_key,
          min_seq = MIN(world_page_index.min_seq, excluded.min_seq),
          max_seq = MAX(world_page_index.max_seq, excluded.max_seq),
          min_tick = MIN(world_page_index.min_tick, excluded.min_tick),
          max_tick = MAX(world_page_index.max_tick, excluded.max_tick),
          has_visual = MAX(world_page_index.has_visual, excluded.has_visual),
          is_interlude = MAX(world_page_index.is_interlude, excluded.is_interlude)
      `).run(
        entry.branchId,
        entry.dayOfBook,
        entry.dayKey,
        entry.minSeq,
        entry.maxSeq,
        entry.minTick,
        entry.maxTick,
        entry.hasVisual ? 1 : 0,
        entry.isInterlude ? 1 : 0,
      )
    })()
  }

  listPageIndex(branchId?: string): WorldPageIndexRow[] {
    if (this.closed) throw new Error('WORLD_STORE_CLOSED')
    const target = this.resolveTargetBranchId(branchId)
    const chain = this.resolveAncestorChain(target)
    const byDay = new Map<number, WorldPageIndexRow>()
    const stmt = this.db.prepare(`
      SELECT * FROM world_page_index
      WHERE branch_id = ? AND min_seq <= ?
      ORDER BY day_of_book ASC
    `)
    for (const seg of chain) {
      const rows = stmt.all(seg.branchId, seg.maxSeqInclusive) as Array<{
        branch_id: string
        day_of_book: number
        day_key: string
        min_seq: number
        max_seq: number
        min_tick: number
        max_tick: number
        has_visual: number
        is_interlude: number
      }>
      for (const row of rows) {
        const clampedMax = Math.min(row.max_seq, seg.maxSeqInclusive)
        if (clampedMax < seg.minSeqExclusive && seg.minSeqExclusive > 0) continue
        byDay.set(row.day_of_book, {
          branchId: row.branch_id,
          dayOfBook: row.day_of_book,
          dayKey: row.day_key,
          minSeq: row.min_seq,
          maxSeq: clampedMax,
          minTick: row.min_tick,
          maxTick: row.max_tick,
          hasVisual: row.has_visual === 1,
          isInterlude: row.is_interlude === 1,
        })
      }
    }
    return [...byDay.values()].sort((a, b) => a.dayOfBook - b.dayOfBook)
  }

  /**
   * Produces a clean single-file SQLite snapshot inside `destinationPath` via
   * `wal_checkpoint(TRUNCATE)` + `VACUUM INTO`, suitable for `.lca-save` export.
   */
  exportCleanSnapshot(destinationPath: string): void {
    this.assertOpenAndFenced()
    const resolved = resolve(destinationPath)
    mkdirSync(dirname(resolved), { recursive: true })
    if (existsSync(resolved)) unlinkSync(resolved)
    this.db.pragma('wal_checkpoint(TRUNCATE)')
    const escaped = resolved.replaceAll("'", "''")
    this.db.exec(`VACUUM INTO '${escaped}'`)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    if (this.ownsDb) {
      try { this.db.pragma('wal_checkpoint(PASSIVE)') } catch { /* ignore on close */ }
      this.db.close()
    }
  }
}

export function validateWorldSqliteFile(dbPath: string): {
  worldId: string
  epoch: number
  activeBranchId: string
  branchCount: number
} {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true })
  try {
    db.pragma('trusted_schema = OFF')
    if (db.pragma('quick_check', { simple: true }) !== 'ok') {
      throw new Error('WORLD_SQLITE_CORRUPT')
    }
    const tables = (db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>).map(r => r.name)
    for (const required of ['world_meta', 'world_branches', 'world_journal', 'world_checkpoints', 'world_page_index', 'world_kv']) {
      if (!tables.includes(required)) throw new Error(`WORLD_SQLITE_MISSING_TABLE:${required}`)
    }
    const meta = db.prepare('SELECT world_id, active_branch_id, epoch FROM world_meta WHERE id = 1').get() as {
      world_id: string
      active_branch_id: string
      epoch: number
    } | undefined
    if (!meta || !meta.world_id || !meta.active_branch_id || !Number.isSafeInteger(meta.epoch) || meta.epoch < 1) {
      throw new Error('WORLD_SQLITE_INVALID_META')
    }
    const countRow = db.prepare('SELECT COUNT(*) AS c FROM world_branches').get() as { c: number }
    return {
      worldId: meta.world_id,
      epoch: meta.epoch,
      activeBranchId: meta.active_branch_id,
      branchCount: countRow.c,
    }
  } finally {
    db.close()
  }
}
