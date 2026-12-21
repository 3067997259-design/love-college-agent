import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import {
  advanceMessageDelivery,
  createRiverBendHanaikadaWorld,
  exportVisualSnapshotV2,
  HANAIKADA_DAY13_1300,
  queryObservationsAt,
  resolveTablesAtTick,
  saveDraftMessage,
  sliceForSpeech,
  submitMessage,
  TICKS_PER_DAY,
  type WorldPersistenceAdapter as CoreWorldPersistenceAdapter,
} from 'lca-entelecheia'
import { systemClock } from '../../src/main/clock'
import { createErrorDetailStore } from '../../src/main/errors/detail-store'
import { createAtelierService } from '../../src/main/world/atelier/service'
import { verifyAtelierInstallRoot } from '../../src/main/world/atelier/render-cli'
import type { VisualMomentFacts } from '../../src/main/world/engine/entelecheia-bridge'
import { BetterSqliteWorldAdapter } from '../../src/main/world/storage/world-sqlite'

const repoRoot = process.argv[2]
const atelierInstallRoot = process.argv[3]
const ATELIER_PRODUCT_DIR = join(atelierInstallRoot, 'v2-p07', 'v2')
const ATELIER_PYTHON = join(atelierInstallRoot, 'v2-p07', '.local', 'atelier-v2', 'runtime', 'python', 'python.exe')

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
      return sqlite.listRows(fromSeq, toSeq).map((r) => ({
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

function crc32(bytes: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    c ^= bytes[i]
    for (let j = 0; j < 8; j++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBytes = Buffer.from(type, 'ascii')
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0)
  return Buffer.concat([len, typeBytes, data, crcBuf])
}

function makeSwatchPng(rgb: readonly [number, number, number]): Buffer {
  const w = 128
  const h = 96
  const rows: Buffer[] = []
  for (let y = 0; y < h; y++) {
    const row = Buffer.alloc(1 + w * 3)
    const c = y < 80 ? rgb : ([rgb[2], rgb[1], rgb[0]] as const)
    for (let x = 0; x < w; x++) {
      row[1 + x * 3] = c[0]
      row[2 + x * 3] = c[1]
      row[3 + x * 3] = c[2]
    }
    rows.push(row)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(Buffer.concat(rows))),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

function findFreePort(start = 19260, end = 19295): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    let candidate = start
    const tryNext = () => {
      if (candidate > end) {
        rejectPort(new Error(`No free port in ${start}..${end}`))
        return
      }
      const p = candidate++
      const srv = createServer()
      srv.once('error', () => tryNext())
      srv.listen(p, '127.0.0.1', () => {
        srv.close(() => resolvePort(p))
      })
    }
    tryNext()
  })
}

function minimalAtelierEnv(atelierHome: string, atelierTmp: string, port: number, extra: Record<string, string> = {}) {
  const env: Record<string, string> = {}
  for (const key of [
    'SystemRoot',
    'WINDIR',
    'SystemDrive',
    'ComSpec',
    'NUMBER_OF_PROCESSORS',
    'PROCESSOR_ARCHITECTURE',
  ]) {
    const val = process.env[key]
    if (val) env[key] = val
  }
  return {
    ...env,
    TEMP: atelierTmp,
    TMP: atelierTmp,
    NO_PROXY: '*',
    ATELIER_V2_HOME: atelierHome,
    ATELIER_V2_PORT: String(port),
    ...extra,
  }
}

function runAtelierPy(
  script: 'atelier.py' | 'render.py',
  args: string[],
  env: Record<string, string>,
  stdinJson?: unknown,
  timeoutMs = 120_000,
): Record<string, unknown> {
  const res = spawnSync(
    ATELIER_PYTHON,
    ['-I', '-B', '-X', 'utf8', join(ATELIER_PRODUCT_DIR, script), ...args],
    {
      cwd: ATELIER_PRODUCT_DIR,
      env,
      input: stdinJson !== undefined ? JSON.stringify(stdinJson) : undefined,
      encoding: 'utf8',
      windowsHide: true,
      shell: false,
      timeout: timeoutMs,
    },
  )
  if (res.error) {
    throw new Error(`${script} ${args.slice(0, 2).join(' ')} spawn failed: ${res.error.message}`)
  }
  const stdout = (res.stdout ?? '').trim()
  let parsed: Record<string, unknown> = {}
  if (stdout) {
    parsed = JSON.parse(stdout) as Record<string, unknown>
  }
  if (res.status !== 0) {
    throw new Error(
      `${script} ${args.slice(0, 3).join(' ')} exited ${res.status}: ${JSON.stringify(parsed)} stderr=${(res.stderr ?? '').slice(0, 240)}`,
    )
  }
  return parsed
}

function verifySnapshotsInPython(snapshots: unknown[]): { count: number; validated: number } {
  const pyCode = [
    'import json, sys',
    `sys.path.insert(0, ${JSON.stringify(ATELIER_PRODUCT_DIR)})`,
    'from atelier2.scenelab_exchange import import_project',
    'payload = json.loads(sys.stdin.read())',
    'results = []',
    'for item in payload:',
    '    out = import_project(item)',
    '    results.append({"ok": True, "format": item.get("format"), "entities": len(out.get("entities", [])), "shot": bool(out.get("shot"))})',
    'print(json.dumps({"count": len(payload), "validated": len(results), "results": results}))',
  ].join('\n')
  const res = spawnSync(ATELIER_PYTHON, ['-I', '-B', '-X', 'utf8', '-c', pyCode], {
    cwd: ATELIER_PRODUCT_DIR,
    input: JSON.stringify(snapshots),
    encoding: 'utf8',
    windowsHide: true,
    shell: false,
    timeout: 30_000,
  })
  if (res.status !== 0) {
    throw new Error(`Python visual-snapshot/2 import check failed (exit ${res.status}): ${res.stderr || res.stdout}`)
  }
  return JSON.parse((res.stdout ?? '').trim()) as { count: number; validated: number }
}

async function waitFor<T>(
  fn: () => T | null | undefined | false,
  label: string,
  timeoutMs = 20_000,
  intervalMs = 80,
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const val = fn()
    if (val) return val
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  throw new Error(`Timed out waiting for: ${label}`)
}

async function runH01Sequence(dbPath?: string, opts?: { raftOnly?: boolean }) {
  const seed = createRiverBendHanaikadaWorld({ worldId: 'river-bend-hanaikada', branchId: 'main' })
  const initialTables = seed.tables.toSnapshot()
  const sqlite = dbPath
    ? BetterSqliteWorldAdapter.open(dbPath, {
        worldId: 'river-bend-hanaikada',
        initialBranchId: 'main',
        initialAt: HANAIKADA_DAY13_1300,
        initialTables,
      })
    : undefined
  const h = createRiverBendHanaikadaWorld({
    worldId: 'river-bend-hanaikada',
    branchId: 'main',
    ...(sqlite ? { store: wrapSqliteForCore(sqlite) } : {}),
  })

  // 13:00 -> 13:10: sakura petals flow into slow-bend and form a raft
  await h.world.advance(HANAIKADA_DAY13_1300 + 10)
  const bendAt1310 = h.tables.getRecord<{ v: { raftFormed: boolean; petals: number } }>('e:slow-bend')
  assert.equal(bendAt1310?.v.raftFormed, true, 'H01 13:10 raft must form in slow-bend')

  // 13:12: Qingxi walks to slow-bend and observes raft (first_person)
  await h.world.advance(HANAIKADA_DAY13_1300 + 12)
  h.world.mutate('h01-1312-qingxi-sees-raft', (d) => {
    d.unlink('at', 'qingxi', null)
    d.link('at', 'qingxi', 'slow-bend')
    d.notice({
      id: 'obs-qingxi-raft-1312',
      who: 'qingxi',
      at: h.world.now,
      placeId: 'slow-bend',
      mode: 'seen',
      topic: 'petal_raft',
      subject: 'slow-bend',
      aspect: 'petal_raft',
      salience: 2,
    })
  })
  const tick1312 = h.world.now
  const snap1312Qingxi = exportVisualSnapshotV2(h.tables, {
    scope: h.scope,
    at: tick1312,
    placeId: 'slow-bend',
    viewMode: 'first_person',
    observer: 'qingxi',
    intent: 'event',
    event: 'hanaikada_1312',
    step: 1,
  })
  assert.equal(snap1312Qingxi.format, 'visual-snapshot/2')
  assert.equal(snap1312Qingxi.view.observer, 'qingxi')
  assert.ok(snap1312Qingxi.entities.some((e) => e.role === 'phenomenon' && e.archetype === 'petal_raft'))

  // 13:14: Qingxi scoops one petal into opaque paper-bag (H08)
  await h.world.advance(HANAIKADA_DAY13_1300 + 14)
  const scoop = h.scoopPetalIntoBag('qingxi')
  assert.equal(scoop.ok, true, 'H01 13:14 scoop must succeed')
  const petalId = scoop.petalId!
  assert.ok(petalId)

  // 13:16: Qingxi sends DM to Taozi, delivered & read -> Taozi gains `heard`
  await h.world.advance(HANAIKADA_DAY13_1300 + 16)
  h.world.mutate('h01-1316-dm-taozi', (d) => {
    const draftMsg = saveDraftMessage(d, {
      id: 'dm-hanaikada-1316',
      book: h.scope.world,
      branch: h.scope.branch,
      channel: 'dm',
      from: 'qingxi',
      to: 'taozi',
      body: '回水弯聚起了一整片花筏，快过来看。',
    })
    submitMessage(d, draftMsg.id)
    advanceMessageDelivery(d, draftMsg.id, 'sent')
    advanceMessageDelivery(d, draftMsg.id, 'delivered')
    advanceMessageDelivery(d, draftMsg.id, 'read', {
      readerId: 'taozi',
      topic: 'petal_raft',
      subject: 'slow-bend',
    })
  })

  // 13:20: Ferry wake disperses raft downstream to wood-bridge
  await h.world.advance(HANAIKADA_DAY13_1300 + 20)
  const wake = h.runFerryPassage()
  assert.equal(wake.passed, true, 'H01 13:20 ferry must pass')
  assert.equal(wake.raftFormedAfter, false, 'H01 13:20 raft must disperse')
  assert.ok(wake.downstreamScattered > 0, 'H01 13:20 scattered petals must reach wood-bridge')

  // 13:25: Taozi arrives at wood-bridge and sees scattered petals only
  await h.world.advance(HANAIKADA_DAY13_1300 + 25)
  h.world.mutate('h01-1325-taozi-sees-scattered', (d) => {
    d.unlink('at', 'taozi', null)
    d.link('at', 'taozi', 'wood-bridge')
    d.notice({
      id: 'obs-taozi-scattered-1325',
      who: 'taozi',
      at: h.world.now,
      placeId: 'wood-bridge',
      mode: 'seen',
      topic: 'scattered_petals',
      subject: 'wood-bridge',
      aspect: 'scattered_petals',
      salience: 2,
    })
  })
  const tick1325 = h.world.now
  const snap1325Taozi = exportVisualSnapshotV2(h.tables, {
    scope: h.scope,
    at: tick1325,
    placeId: 'wood-bridge',
    viewMode: 'first_person',
    observer: 'taozi',
    intent: 'event',
    event: 'hanaikada_1325',
    step: 2,
  })
  const snap1325Json = JSON.stringify(snap1325Taozi)
  assert.equal(snap1325Json.includes(petalId), false, 'H08: petalId must not leak into Taozi snapshot')
  assert.equal(snap1325Json.includes('paper-bag'), false, 'H08: opaque paper-bag must not leak into Taozi snapshot')
  assert.equal(snap1325Json.includes('捞起的樱花瓣'), false, 'H08: petal label must not leak into Taozi snapshot')

  // 13:30: Taozi speech slice contains heard + scattered seen, zero paper-bag/petal leak
  await h.world.advance(HANAIKADA_DAY13_1300 + 30)
  const taoziObs = queryObservationsAt(h.tables, 'taozi', h.world.now)
  assert.ok(taoziObs.some((o) => o.mode === 'heard' && o.subject === 'slow-bend'), 'H01: Taozi must have heard DM')
  assert.ok(
    taoziObs.some((o) => o.mode === 'seen' && o.subject === 'wood-bridge' && o.topic === 'scattered_petals'),
    'H01: Taozi must have seen scattered petals',
  )
  assert.equal(
    taoziObs.some((o) => o.mode === 'seen' && o.subject === 'slow-bend' && o.topic === 'petal_raft'),
    false,
    'H01: Taozi never directly saw intact raft',
  )
  const speech = sliceForSpeech(h.tables, 'taozi', ['qingxi'], 'dm', h.world.now)
  const speechJson = JSON.stringify(speech)
  assert.equal(speechJson.includes(petalId), false, 'H08: petalId must not leak in sliceForSpeech')
  assert.equal(speechJson.includes('paper-bag'), false, 'H08: paper-bag must not leak in sliceForSpeech')
  assert.equal(speechJson.includes('捞起的樱花瓣'), false, 'H08: petal label must not leak in sliceForSpeech')

  const eventSummaryDigest = sqlite
    ? sqlite.listRows(1).map((r) => ({ seq: r.seq, id: r.id, domain: r.domain, summary: r.summary ?? '' }))
    : []

  if (!opts?.raftOnly && sqlite) {
    // H11: CoW branch fork isolation from day-13 tick
    const branchB = sqlite.forkBranch('branch-b', { at: tick1325, setActive: false })
    const bRowsBefore = branchB.listRows(1).length
    assert.ok(bRowsBefore > 0, 'H11: branch-b inherits ancestor rows')

    // H10 & H13: Advance main to Day 64 (specimen dries), look back to Day 13 (still fresh), advance to next spring
    await h.world.advance(tick1325 + 60 * TICKS_PER_DAY)
    const driedNow = h.tables.getRecord<{ v: { state?: string; water?: number }; stateRevision?: number }>(`e:${petalId}`)
    assert.equal(driedNow?.v.state, 'dried', 'H10: Day 64+ enclosed petal must be dried')
    assert.equal(driedNow?.v.water, 0, 'H10: Day 64+ enclosed petal water must be 0')

    const day13Tables = resolveTablesAtTick(h.tables, tick1325)
    const freshAt13 = day13Tables.getRecord<{ v: { state?: string; water?: number } }>(`e:${petalId}`)
    assert.equal(freshAt13?.v.state, 'fresh', 'H10: Historical lookback to Day 13 must remain fresh')

    const nextSpringTick = tick1325 + 365 * TICKS_PER_DAY
    await h.world.advance(nextSpringTick)
    const day13AfterYear = resolveTablesAtTick(h.tables, tick1325)
    const freshAfterYear = day13AfterYear.getRecord<{ v: { state?: string } }>(`e:${petalId}`)
    assert.equal(freshAfterYear?.v.state, 'fresh', 'H13: Next spring must not rewrite prior year Day 13 page')

    // Confirm branch-b stayed frozen at fork point (no Day 64 / next spring pollution)
    const bCursor = branchB.getCursor()
    assert.equal(bCursor, tick1325, 'H11: branch-b cursor must stay isolated from main advances')
  }

  return {
    h,
    sqlite,
    petalId,
    tick1312,
    tick1325,
    snap1312Qingxi,
    snap1325Taozi,
    speechJson,
    eventSummaryDigest,
  }
}

async function runStageA(tmpRoot: string) {
  const stageADir = join(tmpRoot, 'stage-a')
  mkdirSync(stageADir, { recursive: true })
  const mainDb = join(stageADir, 'hanaikada-main.sqlite')
  const h01 = await runH01Sequence(mainDb)
  const h01Epoch = h01.sqlite!.epoch
  h01.sqlite?.close()

  // H02: rapid current prevents raft
  const h02 = createRiverBendHanaikadaWorld({ rapidCurrent: true })
  await h02.world.advance(HANAIKADA_DAY13_1300 + 12)
  assert.equal(h02.tables.getRecord<{ v: { raftFormed: boolean } }>('e:slow-bend')?.v.raftFormed, false, 'H02 rapid current')

  // H03: ferry rerouted preserves raft for Taozi
  const h03 = createRiverBendHanaikadaWorld({ ferryRerouted: true })
  await h03.world.advance(HANAIKADA_DAY13_1300 + 20)
  const h03Wake = h03.runFerryPassage()
  assert.equal(h03Wake.passed, false)
  assert.equal(h03Wake.reason, 'rerouted')
  assert.equal(h03Wake.raftFormedAfter, true, 'H03 raft preserved when ferry rerouted')

  // H04: unobserved raft forms & disperses naturally
  const h04 = createRiverBendHanaikadaWorld()
  await h04.world.advance(HANAIKADA_DAY13_1300 + 10)
  assert.equal(h04.tables.getRecord<{ v: { raftFormed: boolean } }>('e:slow-bend')?.v.raftFormed, true, 'H04 unobserved raft forms')
  await h04.world.advance(HANAIKADA_DAY13_1300 + 20)
  const h04Wake = h04.runFerryPassage()
  assert.equal(h04Wake.raftFormedAfter, false, 'H04 unobserved raft disperses')

  // H05: draft message never produces `heard`
  const h05 = createRiverBendHanaikadaWorld()
  await h05.world.advance(HANAIKADA_DAY13_1300 + 16)
  h05.world.mutate('h05-draft-only', (d) => {
    saveDraftMessage(d, {
      id: 'dm-draft-unsent',
      book: h05.scope.world,
      branch: h05.scope.branch,
      channel: 'dm',
      from: 'qingxi',
      to: 'taozi',
      body: '还没发出的草稿：回水弯有花筏。',
    })
  })
  const h05Obs = queryObservationsAt(h05.tables, 'taozi', h05.world.now)
  assert.equal(h05Obs.some((o) => o.mode === 'heard'), false, 'H05 unsent draft must not create heard observation')

  // H06: empty scoop blocked
  const h06 = createRiverBendHanaikadaWorld({ initialTreePetals: 0 })
  await h06.world.advance(HANAIKADA_DAY13_1300 + 10)
  assert.equal(h06.scoopPetalIntoBag('qingxi').ok, false, 'H06 empty stock scoop must fail')

  return {
    passed: true,
    cases: ['H01', 'H02', 'H03', 'H04', 'H05', 'H06', 'H08', 'H10', 'H11', 'H13'],
    h01Epoch,
    snap1312Qingxi: h01.snap1312Qingxi,
    snap1325Taozi: h01.snap1325Taozi,
    eventSummaryDigest: h01.eventSummaryDigest,
    speechJson: h01.speechJson,
    petalId: h01.petalId,
    tick1312: h01.tick1312,
    tick1325: h01.tick1325,
  }
}

function provisionLocalSceneRelease(atelierHome: string, atelierTmp: string, env: Record<string, string>) {
  const swatchesDir = join(atelierTmp, 'swatches')
  mkdirSync(swatchesDir, { recursive: true })

  const fixtures: Array<{
    suffix: string
    label: string
    map: string
    kind: 'character' | 'place'
    purpose: 'actor' | 'wide'
    rgb: readonly [number, number, number]
  }> = [
    { suffix: 'Q', label: '晴汐', map: 'qingxi', kind: 'character', purpose: 'actor', rgb: [42, 151, 192] },
    { suffix: 'T', label: '桃子', map: 'taozi', kind: 'character', purpose: 'actor', rgb: [207, 101, 56] },
    { suffix: 'K', label: '画材店主', map: 'shopkeeper', kind: 'character', purpose: 'actor', rgb: [120, 120, 160] },
    { suffix: 'W', label: '林湾', map: 'linwan', kind: 'character', purpose: 'actor', rgb: [155, 130, 90] },
    { suffix: 'S', label: '缓流回水弯', map: 'slow-bend', kind: 'place', purpose: 'wide', rgb: [92, 178, 196] },
    { suffix: 'B', label: '下游木桥', map: 'wood-bridge', kind: 'place', purpose: 'wide', rgb: [164, 132, 98] },
    { suffix: 'A', label: '河湾西岸', map: 'west-bank', kind: 'place', purpose: 'wide', rgb: [130, 195, 128] },
    { suffix: 'R', label: '临河茶室', map: 'tea-room', kind: 'place', purpose: 'wide', rgb: [188, 156, 122] },
    { suffix: 'P', label: '街角画材铺', map: 'art-shop', kind: 'place', purpose: 'wide', rgb: [176, 146, 140] },
  ]

  const entityIds: string[] = []
  const bindingIds: string[] = []
  for (const f of fixtures) {
    const picPath = join(swatchesDir, `swatch-${f.suffix}.png`)
    writeFileSync(picPath, makeSwatchPng(f.rgb))
    const eid = `e${f.suffix}`
    const mid = `m${f.suffix}`
    const bid = `b${f.suffix}`
    entityIds.push(eid)
    bindingIds.push(bid)
    runAtelierPy(
      'atelier.py',
      [
        'entity',
        'create',
        '--kind',
        f.kind,
        '--id',
        eid,
        '--world',
        'river-bend-hanaikada',
        '--name',
        f.label,
        '--map',
        f.map,
        '--private-notes',
        'triparty-local-fixture',
        '--json',
      ],
      env,
    )
    runAtelierPy(
      'atelier.py',
      ['material', 'import', mid, '--file', picPath, '--expect', '0', '--label', `local-${f.suffix}`, '--purpose', f.purpose, '--json'],
      env,
    )
    runAtelierPy(
      'atelier.py',
      [
        'binding',
        'create',
        '--id',
        bid,
        '--entity',
        eid,
        '--material',
        mid,
        '--version',
        '1',
        '--purpose',
        f.purpose,
        '--status',
        'default',
        '--json',
      ],
      env,
    )
  }

  const previewBody = {
    schema: 'lca.scene/1',
    workflow: 'lca-scene',
    request: '晴汐在缓流回水弯俯身观察粉白花瓣聚成的花筏。',
    scene: {
      world_id: 'river-bend-hanaikada',
      branch_id: 'main',
      event_id: 'ev-hanaikada-1312',
      id: 'hanaikada-1312',
      revision: 1,
      place: 'slow-bend',
      time: '白昼晴光',
    },
    camera: { perspective: 'first_person', observer: 'qingxi' },
    characters: [{ id: 'qingxi', visible: false }],
  }
  const preview = runAtelierPy(
    'atelier.py',
    ['run', 'preview', 'scene_local', '--expect', '1', '--scene-stdin', '--wait', '30', '--json'],
    env,
    previewBody,
  )
  assert.equal(preview.state, 'delivered', 'scene_local preview must deliver locally')

  const scopeArgs = [
    '--scope-worlds',
    'river-bend-hanaikada',
    '--scope-branches',
    'main,branch-b',
    '--scope-entities',
    entityIds.join(','),
    '--scope-bindings',
    bindingIds.join(','),
  ]
  const publishOpts = ['--probe-run', String(preview.id), ...scopeArgs]
  const plan = runAtelierPy('atelier.py', ['flow', 'plan', 'scene_local', '--expect', '1', ...publishOpts, '--json'], env)
  assert.equal(plan.canPublish, true, `flow plan cannot publish: ${JSON.stringify(plan)}`)
  assert.equal(plan.mode, 'local', `flow plan mode not local: ${JSON.stringify(plan)}`)
  assert.ok(!plan.external, `flow plan must have no external target: ${JSON.stringify(plan)}`)
  assert.ok(!plan.outbound, `flow plan must have no outbound traffic: ${JSON.stringify(plan)}`)

  runAtelierPy(
    'atelier.py',
    [
      'release',
      'publish',
      'scene_local',
      '--expect',
      '1',
      '--approval',
      String(plan.approval),
      '--epoch',
      String(plan.epoch),
      ...publishOpts,
      '--json',
    ],
    env,
  )

  const caps = runAtelierPy('render.py', ['--capabilities', '--json'], env)
  const capBody = caps.capabilities as { protocol: string; schemas: string[]; target: { mode: string } }
  assert.equal(capBody.protocol, 'atelier.render/1')
  assert.equal(capBody.target.mode, 'local')
  assert.ok(capBody.schemas.includes('lca.scene/1'), 'Published release must expose lca.scene/1')
  return { atelierHome, capBody }
}

function makeFacts(params: {
  branchId: string
  epoch: number
  atTick: number
  eventId: string
  sceneId: string
  sceneRevision: number
  observerId: string
  placeId: string
  placeLabel: string
  summary: string
}): VisualMomentFacts {
  return {
    worldId: 'river-bend-hanaikada',
    branchId: params.branchId,
    epoch: params.epoch,
    dayOfBook: 13,
    dayKey: '2026-04-13',
    atTick: params.atTick,
    eventId: params.eventId,
    sceneId: params.sceneId,
    sceneRevision: params.sceneRevision,
    observerId: params.observerId,
    perspective: 'first_person',
    placeId: params.placeId,
    placeLabel: params.placeLabel,
    daypart: 'day',
    weather: 'breeze',
    actors: [
      {
        actorId: params.observerId,
        appellationAtPage: params.observerId === 'qingxi' ? '晴汐' : '桃子',
        placeId: params.placeId,
        visibleToObserver: false,
        activitySummary: params.summary,
      },
    ],
    entities: [],
    entries: [
      {
        id: params.eventId,
        atTick: params.atTick,
        dayOfBook: 13,
        dayKey: '2026-04-13',
        kind: 'world_event',
        placeId: params.placeId,
        placeLabel: params.placeLabel,
        summary: params.summary,
        witnessIds: [params.observerId],
        visibility: 'public',
      },
    ],
    worldDraft: null,
  }
}

async function runStageB(tmpRoot: string, stageA: Awaited<ReturnType<typeof runStageA>>) {
  // 1. Validate Core v1 visual-snapshot/2 payloads directly in Atelier Python scenelab_exchange
  const v2Import = verifySnapshotsInPython([stageA.snap1312Qingxi, stageA.snap1325Taozi])
  assert.equal(v2Import.validated, 2, 'Both H01 13:12 and 13:25 visual-snapshot/2 payloads must pass Python import_project')

  // 2. Verify atelier-edition.json auto-drill from d:\LCA-Atelier root
  const rootVerify = verifyAtelierInstallRoot(atelierInstallRoot)
  assert.equal(rootVerify.ok, true, `verifyAtelierInstallRoot failed: ${rootVerify.ok ? '' : rootVerify.cause}`)
  if (rootVerify.ok) {
    assert.ok(rootVerify.root.rootPath.toLowerCase().endsWith('\\v2-p07'), `Expected auto-drill to v2-p07, got ${rootVerify.root.rootPath}`)
  }

  // 3. Spin up isolated real v2-p07 service outside d:\LCA-Atelier
  const atelierHome = join(tmpRoot, 'atelier-home')
  const atelierTmp = join(tmpRoot, 'atelier-tmp')
  const lcaAtelierDir = join(tmpRoot, 'lca-atelier-state')
  const stageBDbPath = join(tmpRoot, 'stage-b-world.sqlite')
  mkdirSync(atelierHome, { recursive: true })
  mkdirSync(atelierTmp, { recursive: true })
  mkdirSync(lcaAtelierDir, { recursive: true })

  const port = await findFreePort(19260, 19295)
  const baseEnv = minimalAtelierEnv(atelierHome, atelierTmp, port)
  const slowEnv = minimalAtelierEnv(atelierHome, atelierTmp, port, { ATELIER_TEST_SLOW_MS: '2500' })
  let started = false
  let db: BetterSqliteWorldAdapter | null = null
  let activeSvc: ReturnType<typeof createAtelierService> | null = null

  try {
    runAtelierPy('atelier.py', ['start', '--no-browser', '--json'], baseEnv)
    started = true
    provisionLocalSceneRelease(atelierHome, atelierTmp, baseEnv)

    // Open LCA world.sqlite to track epoch+1 across simulated restart
    db = BetterSqliteWorldAdapter.open(stageBDbPath, {
      worldId: 'river-bend-hanaikada',
      initialBranchId: 'main',
      initialAt: stageA.tick1312,
    })
    const facts1312 = makeFacts({
      branchId: 'main',
      epoch: db.epoch,
      atTick: stageA.tick1312,
      eventId: 'ev-hanaikada-1312',
      sceneId: 'hanaikada-1312',
      sceneRevision: 1,
      observerId: 'qingxi',
      placeId: 'slow-bend',
      placeLabel: '缓流回水弯',
      summary: '晴汐在缓流回水弯俯身看见粉瓣聚成的花筏。',
    })
    const facts1325 = makeFacts({
      branchId: 'main',
      epoch: db.epoch,
      atTick: stageA.tick1325,
      eventId: 'ev-hanaikada-1325',
      sceneId: 'hanaikada-1325',
      sceneRevision: 1,
      observerId: 'taozi',
      placeId: 'wood-bridge',
      placeLabel: '下游木桥',
      summary: '桃子赶到下游木桥，只看到随波漂散的花瓣。',
    })
    let liveFacts = facts1312

    const svc1 = createAtelierService({
      root: lcaAtelierDir,
      clock: systemClock,
      atelierHomePath: atelierHome,
      pollIntervalMs: 120,
      maxPollAttempts: 120,
      readLiveFacts: () => liveFacts,
      readFactsForQuery: () => liveFacts,
      errorDetails: createErrorDetailStore({ clock: systemClock }),
      changed: () => {},
    })
    activeSvc = svc1
    const conn1 = await svc1.connectWorkspace(atelierInstallRoot)
    assert.equal(conn1.ok, true, 'LCA AtelierService must connect via d:\\LCA-Atelier + atelier-edition.json')
    assert.equal(svc1.view().status, 'ready_local')
    assert.equal(svc1.view().targetMode, 'local')
    svc1.dispatch({ type: 'atelier.mode.set', mode: 'manual_stamp', dailyCap: 10 })

    // Submit & adopt H01 13:12
    const sub1312 = await svc1.requestRenderForFacts(facts1312)
    assert.equal(sub1312.ok, true, `13:12 submit failed: ${JSON.stringify(sub1312)}`)
    const cand1312 = await waitFor(
      () => svc1.buildVisualSlot(facts1312).tier1Atelier.pendingCandidates[0],
      'H01 13:12 PNG delivered',
      25_000,
    )
    const asset1312 = svc1.readAsset(cand1312.viewToken)
    assert.ok(asset1312 && asset1312.mime === 'image/png' && asset1312.dataUrl.startsWith('data:image/png;base64,'))
    const slot1312Id = svc1.buildVisualSlot(facts1312).slotId
    svc1.dispatch({ type: 'atelier.candidate.decide', slotId: slot1312Id, candidateId: cand1312.candidateId, decision: 'adopt' })
    assert.equal(svc1.buildVisualSlot(facts1312).tier1Atelier.status, 'adopted')

    // Submit & deliver H01 13:25
    liveFacts = facts1325
    const sub1325 = await svc1.requestRenderForFacts(facts1325)
    assert.equal(sub1325.ok, true, `13:25 submit failed: ${JSON.stringify(sub1325)}`)
    const cand1325 = await waitFor(
      () => svc1.buildVisualSlot(facts1325).tier1Atelier.pendingCandidates[0],
      'H01 13:25 PNG delivered',
      25_000,
    )
    assert.equal(cand1325.placement, 'current-candidate')
    svc1.close()

    // Restart v2-p07 with ATELIER_TEST_SLOW_MS=2500 on same workspace to test H09 lookup recovery & historical-late
    runAtelierPy('atelier.py', ['stop', '--json'], baseEnv)
    started = false
    runAtelierPy('atelier.py', ['start', '--no-browser', '--json'], slowEnv)
    started = true

    const factsLate = makeFacts({
      branchId: 'main',
      epoch: db.epoch,
      atTick: stageA.tick1312,
      eventId: 'ev-hanaikada-late-1312',
      sceneId: 'hanaikada-late-1312',
      sceneRevision: 1,
      observerId: 'qingxi',
      placeId: 'slow-bend',
      placeLabel: '缓流回水弯',
      summary: '延迟返回的花筏旧页插画。',
    })
    liveFacts = factsLate

    const svcSlow = createAtelierService({
      root: lcaAtelierDir,
      clock: systemClock,
      atelierHomePath: atelierHome,
      pollIntervalMs: 150,
      maxPollAttempts: 120,
      readLiveFacts: () => liveFacts,
      readFactsForQuery: () => liveFacts,
      errorDetails: createErrorDetailStore({ clock: systemClock }),
      changed: () => {},
    })
    activeSvc = svcSlow
    assert.equal((await svcSlow.connectWorkspace(atelierInstallRoot)).ok, true)
    const subLate = await svcSlow.requestRenderForFacts(factsLate)
    assert.equal(subLate.ok, true, `slow order submit failed: ${JSON.stringify(subLate)}`)
    assert.ok(subLate.status === 'queued' || subLate.status === 'rendering', `Expected in-flight state, got ${subLate.status}`)

    const ordersDir = join(lcaAtelierDir, 'orders')
    const inFlightBeforeRestart = readdirSync(ordersDir).filter((f) => {
      if (!f.endsWith('.json')) return false
      const j = JSON.parse(readFileSync(join(ordersDir, f), 'utf8')) as { state?: string }
      return j.state === 'queued' || j.state === 'running'
    })
    assert.equal(inFlightBeforeRestart.length, 1, 'Expected exactly 1 persisted in-flight order before simulated crash')

    const totalRunsBeforeRestart = Number((runAtelierPy('atelier.py', ['run', 'list', '--json'], slowEnv)).total)

    // Simulate LCA crash + DB reopen with epoch+1 + live world moved ahead
    svcSlow.close()
    const prevEpoch = db.epoch
    db.close()
    db = BetterSqliteWorldAdapter.open(stageBDbPath, {
      worldId: 'river-bend-hanaikada',
      initialBranchId: 'main',
      initialAt: stageA.tick1325,
      minEpoch: prevEpoch + 1,
    })
    assert.ok(db.epoch >= prevEpoch + 1, 'epoch must increment across simulated restart')

    const factsLiveAfterRestart = makeFacts({
      branchId: 'main',
      epoch: db.epoch,
      atTick: stageA.tick1325 + 5,
      eventId: 'ev-after-restart',
      sceneId: 'hanaikada-after-restart',
      sceneRevision: 2,
      observerId: 'taozi',
      placeId: 'wood-bridge',
      placeLabel: '下游木桥',
      summary: '重启后桃子停留在木桥当前页。',
    })
    liveFacts = factsLiveAfterRestart

    const svcRecovered = createAtelierService({
      root: lcaAtelierDir,
      clock: systemClock,
      atelierHomePath: atelierHome,
      pollIntervalMs: 150,
      maxPollAttempts: 120,
      readLiveFacts: () => liveFacts,
      readFactsForQuery: () => liveFacts,
      errorDetails: createErrorDetailStore({ clock: systemClock }),
      changed: () => {},
    })
    activeSvc = svcRecovered
    // H10: previously adopted 13:12 illustration survives epoch+1 BEFORE reconnect even happens
    const adoptedAfterEpoch = svcRecovered.buildVisualSlot({ ...facts1312, epoch: db.epoch })
    assert.equal(adoptedAfterEpoch.tier1Atelier.status, 'adopted', 'H10: adopted illustration must survive epoch+1')
    assert.equal(svcRecovered.view().unreconciledOrderCount, 1, 'H09: pending order must be loaded for reconciliation')

    // Reconnect triggers real render.py --lookup --body-stdin (zero resubmission!)
    assert.equal((await svcRecovered.connectWorkspace(atelierInstallRoot)).ok, true)
    assert.equal(svcRecovered.view().recoveredOrderCount, 1, 'H09: real render.py --lookup must recover in-flight order')
    const totalRunsAfterRecovery = Number((runAtelierPy('atelier.py', ['run', 'list', '--json'], slowEnv)).total)
    assert.equal(totalRunsAfterRecovery, totalRunsBeforeRestart, 'H09: lookup recovery must never resubmit a duplicate order')

    // Wait for late image delivery -> archived as historical-late, live page untouched
    const lateCand = await waitFor(
      () => svcRecovered.buildVisualSlot({ ...factsLate, epoch: db.epoch }).tier1Atelier.pendingCandidates[0],
      'H09 late PNG delivered after lookup recovery',
      25_000,
    )
    assert.equal(lateCand.placement, 'historical-late', 'Late order must be classified historical-late')
    const liveSlotAfterLate = svcRecovered.buildVisualSlot(factsLiveAfterRestart)
    assert.equal(liveSlotAfterLate.tier1Atelier.adoptedCandidate, null, 'Late delivery must not hijack live page')
    assert.equal(liveSlotAfterLate.tier1Atelier.pendingCandidates.length, 0, 'Late delivery must not enter live page pending list')

    // H11: cross-branch rejected-scope clears transient queued/rendering slotState
    const factsMainToReject = makeFacts({
      branchId: 'main',
      epoch: db.epoch,
      atTick: stageA.tick1325 + 6,
      eventId: 'ev-cross-branch',
      sceneId: 'hanaikada-cross-branch',
      sceneRevision: 1,
      observerId: 'taozi',
      placeId: 'wood-bridge',
      placeLabel: '下游木桥',
      summary: '跨分支测试在途冲印单。',
    })
    liveFacts = factsMainToReject
    const subCross = await svcRecovered.requestRenderForFacts(factsMainToReject)
    assert.equal(subCross.ok, true)

    // Switch live world to branch-b before slow render completes
    const factsBranchB = { ...factsMainToReject, branchId: 'branch-b' }
    liveFacts = factsBranchB
    await waitFor(() => {
      const files = readdirSync(ordersDir).filter((f) => f.endsWith('.json'))
      return files.some((f) => {
        const rec = JSON.parse(readFileSync(join(ordersDir, f), 'utf8')) as { facts?: { eventId?: string }; state?: string }
        return rec.facts?.eventId === 'ev-cross-branch' && rec.state === 'rejected_scope'
      })
    }, 'H11 cross-branch rejected_scope persisted', 25_000)
    const crossSlotAfter = svcRecovered.buildVisualSlot(factsMainToReject)
    assert.notEqual(crossSlotAfter.tier1Atelier.status, 'queued', 'H11: rejected-scope must clear queued slotState')
    assert.notEqual(crossSlotAfter.tier1Atelier.status, 'rendering', 'H11: rejected-scope must clear rendering slotState')
    assert.equal(crossSlotAfter.tier1Atelier.pendingCandidates.length, 0, 'H11: rejected-scope must not save candidate')
    assert.equal(svcRecovered.buildVisualSlot(factsBranchB).tier1Atelier.pendingCandidates.length, 0, 'H11: branch-b must stay clean')

    svcRecovered.close()
    activeSvc = null
    db.close()
    db = null

    // H12: Atelier-off parity run produces identical event ledger & Taozi speech slice
    const offDbPath = join(tmpRoot, 'stage-b-atelier-off.sqlite')
    const offRun = await runH01Sequence(offDbPath, { raftOnly: true })
    offRun.sqlite?.close()
    assert.deepEqual(
      offRun.eventSummaryDigest,
      stageA.eventSummaryDigest,
      'H12: Atelier-off world event digest must match exactly',
    )
    assert.equal(offRun.speechJson, stageA.speechJson, 'H12: Atelier-off speech slice must match exactly')

    return {
      passed: true,
      port,
      editionAutoDrill: rootVerify.ok ? rootVerify.root.rootPath : null,
      v2ImportValidated: v2Import.validated,
      recoveredOrderCount: 1,
      duplicateSubmissions: totalRunsAfterRecovery - totalRunsBeforeRestart,
      crossBranchCleared: true,
      atelierOffParity: true,
      cases: ['visual-snapshot/2', 'lca.scene/1', 'atelier-edition.json', 'H09', 'H10-epoch+1', 'H11', 'H12'],
    }
  } finally {
    activeSvc?.close()
    db?.close()
    if (started) {
      try {
        runAtelierPy('atelier.py', ['stop', '--json'], baseEnv, undefined, 60_000)
      } catch {
        /* ignore stop failure during cleanup */
      }
    }
  }
}

async function main() {
  assert.ok(repoRoot && existsSync(repoRoot), `Missing repoRoot: ${repoRoot}`)
  assert.ok(existsSync(ATELIER_PYTHON), `Missing Atelier Python: ${ATELIER_PYTHON}`)
  const tmpRoot = join(realpathSync.native(tmpdir()), `lca-triparty-hanaikada-${randomUUID()}`)
  mkdirSync(tmpRoot, { recursive: true })
  try {
    const stageA = await runStageA(tmpRoot)
    const stageB = await runStageB(tmpRoot, stageA)
    console.log(
      `TRIPARTY_HANAIKADA_JOINT_PASS:${JSON.stringify({
        ok: true,
        stageA: { passed: stageA.passed, cases: stageA.cases },
        stageB,
      })}`,
    )
  } finally {
    try {
      rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
    } catch (cleanupErr) {
      console.warn('WARN: temp cleanup skipped:', cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr))
    }
  }
}

main().catch((err) => {
  console.error('TRIPARTY_HANAIKADA_JOINT_FAIL:', err instanceof Error ? err.stack || err.message : String(err))
  process.exit(1)
})
