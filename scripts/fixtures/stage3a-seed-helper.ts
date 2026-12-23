import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { deflateSync } from 'node:zlib'
import { join } from 'node:path'
import {
  advanceMessageDelivery,
  createRiverBendHanaikadaWorld,
  exportVisualSnapshotV2,
  HANAIKADA_DAY13_1300,
  saveDraftMessage,
  submitMessage,
  type EntityState,
  type WorldPersistenceAdapter as CoreWorldPersistenceAdapter,
} from 'lca-entelecheia'
import { createManualClock, systemClock } from '../../src/main/clock'
import {
  calendarDayKey,
  WorldKernelEngine,
  type WorldActorRecord,
  type WorldAppellationRecord,
  type WorldConfigRecord,
  type WorldEntityRecord,
  type WorldEventRecord,
  type WorldPlaceRecord,
} from '../../src/main/world/engine/entelecheia-bridge'
import { defaultWorldSqlitePath } from '../../src/main/world/runtime-service'
import { worldOwnerKey } from '../../src/main/world/storage/world-backup'
import { BetterSqliteWorldAdapter } from '../../src/main/world/storage/world-sqlite'

const DEFAULT_OWNER = { userId: 'local-user', characterId: 'default-character' } as const

function wrapSqliteForCore(sqlite: BetterSqliteWorldAdapter): CoreWorldPersistenceAdapter {
  return {
    get epoch() { return sqlite.epoch },
    get checkpointInterval() { return sqlite.checkpointInterval },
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
    advanceIdleCursor(at) { sqlite.advanceIdleCursor(at) },
    loadSnapshotAt(at) { return sqlite.loadSnapshotAt(at) },
    loadSnapshotAtSeq(seq) { return sqlite.loadSnapshotAtSeq(seq) },
    getCursor() { return sqlite.getCursor() },
    getLatestSeq() { return sqlite.getLatestSeq() },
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
    getWorldSeed() { return sqlite.getWorldSeed() },
    setWorldSeed(seed) { sqlite.setWorldSeed(seed) },
    forkBranch(newBranchId, options) { return wrapSqliteForCore(sqlite.forkBranch(newBranchId, options)) },
    close() { sqlite.close() },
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

function makeSwatchPngBase64(rgb: readonly [number, number, number]): string {
  const w = 96
  const h = 96
  const rows: Buffer[] = []
  for (let y = 0; y < h; y++) {
    const row = Buffer.alloc(1 + w * 3)
    const c = y < 72 ? rgb : ([rgb[2], rgb[1], rgb[0]] as const)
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
  const png = Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(Buffer.concat(rows))),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
  return png.toString('base64')
}

function cmdProvisionAtelier(atelierInstallRoot: string, atelierHome: string, worldId: string) {
  const productDir = join(atelierInstallRoot, 'v2-p07', 'v2')
  const pyExe = join(atelierInstallRoot, 'v2-p07', '.local', 'atelier-v2', 'runtime', 'python', 'python.exe')
  const probeWorld = createRiverBendHanaikadaWorld({ worldId, branchId: 'main' })
  const probeSnap = exportVisualSnapshotV2(probeWorld.tables, {
    scope: probeWorld.scope,
    at: HANAIKADA_DAY13_1300,
    placeId: 'wood-bridge',
    viewMode: 'first_person',
    observer: 'taozi',
    intent: 'event',
    event: 'probe_stage3a',
    step: 1,
  })
  const swatches = {
    taozi: makeSwatchPngBase64([240, 185, 175]),
    qingxi: makeSwatchPngBase64([175, 210, 240]),
    slowBend: makeSwatchPngBase64([150, 200, 185]),
    woodBridge: makeSwatchPngBase64([190, 165, 140]),
    coast: makeSwatchPngBase64([140, 185, 220]),
    swing: makeSwatchPngBase64([165, 205, 160]),
  }

  const pyScript = [
    'import json, os, sys, time',
    'from pathlib import Path',
    `sys.path.insert(0, ${JSON.stringify(productDir)})`,
    'from atelier2 import common, graph, identity, studio',
    'payload = json.loads(sys.stdin.read())',
    'home = Path(payload["home"])',
    'home.mkdir(parents=True, exist_ok=True)',
    'common.mark_edition(home)',
    'os.environ["ATELIER_V2_HOME"] = str(home)',
    'world_id = payload["worldId"]',
    'sw = payload["swatches"]',
    'auth = identity.Identity(home)',
    'app = studio.Studio(home, auth.stamp)',
    'try:',
    '    app.semantic.import_pack({',
    '        "world_id": world_id,',
    '        "materials": [',
    '            {"id": "mat_taozi_actor", "label": "桃子基准立绘", "purpose": "actor", "data": sw["taozi"]},',
    '            {"id": "mat_qingxi_actor", "label": "晴汐基准立绘", "purpose": "actor", "data": sw["qingxi"]},',
    '            {"id": "mat_slow_bend", "label": "缓流回水弯场景卡", "purpose": "wide", "data": sw["slowBend"]},',
    '            {"id": "mat_wood_bridge", "label": "下游木桥场景卡", "purpose": "wide", "data": sw["woodBridge"]},',
    '            {"id": "mat_coast", "label": "海堤场景卡", "purpose": "wide", "data": sw["coast"]},',
    '            {"id": "mat_swing", "label": "河湾秋千场景卡", "purpose": "wide", "data": sw["swing"]},',
    '        ],',
    '        "entities": [',
    '            {"id": "ent_taozi", "kind": "character", "name": "桃子", "externalMappings": [{"externalId": "taozi", "branchId": ""}], "bindings": [{"id": "bind_taozi", "material_id": "mat_taozi_actor", "purpose": "actor", "status": "default"}]},',
    '            {"id": "ent_qingxi", "kind": "character", "name": "晴汐", "externalMappings": [{"externalId": "qingxi", "branchId": ""}], "bindings": [{"id": "bind_qingxi", "material_id": "mat_qingxi_actor", "purpose": "actor", "status": "default"}]},',
    '            {"id": "ent_slow_bend", "kind": "place", "name": "缓流回水弯", "externalMappings": [{"externalId": "slow-bend", "branchId": ""}], "bindings": [{"id": "bind_slow_bend", "material_id": "mat_slow_bend", "purpose": "wide", "status": "default"}]},',
    '            {"id": "ent_wood_bridge", "kind": "place", "name": "下游木桥", "externalMappings": [{"externalId": "wood-bridge", "branchId": ""}], "bindings": [{"id": "bind_wood_bridge", "material_id": "mat_wood_bridge", "purpose": "wide", "status": "default"}]},',
    '            {"id": "ent_coast", "kind": "place", "name": "海堤", "externalMappings": [{"externalId": "coast", "branchId": ""}], "bindings": [{"id": "bind_coast", "material_id": "mat_coast", "purpose": "wide", "status": "default"}]},',
    '            {"id": "ent_swing", "kind": "place", "name": "河湾秋千", "externalMappings": [{"externalId": "swing", "branchId": ""}], "bindings": [{"id": "bind_swing", "material_id": "mat_swing", "purpose": "wide", "status": "default"}]},',
    '        ],',
    '    })',
    '    g = {',
    '        "nodes": [',
    '            graph.node("SceneInput", "scene_in", 0, 0, defaultWorld=world_id),',
    '            graph.node("IdentityResolve", "identity", 220, 0),',
    '            graph.node("AssetRetrieve", "retrieve", 440, 0, missingActor="describe", missingPlace="omit"),',
    '            graph.node("AssetCompose", "compose", 660, 0, order="actor-first", maxRefs=6, requireImageForEdit=False),',
    '            graph.node("ScenePreview", "preview", 880, 0),',
    '            graph.node("Output", "out", 1100, 0),',
    '        ],',
    '        "edges": [',
    '            graph.edge("e1", "scene_in", "scene", "identity", "scene"),',
    '            graph.edge("e2", "identity", "scene", "retrieve", "scene"),',
    '            graph.edge("e3", "retrieve", "scene", "compose", "scene"),',
    '            graph.edge("e4", "retrieve", "refs", "compose", "refs"),',
    '            graph.edge("e5", "compose", "text", "preview", "text"),',
    '            graph.edge("e6", "compose", "refs", "preview", "refs"),',
    '            graph.edge("e7", "preview", "image", "out", "image"),',
    '        ],',
    '    }',
    '    flow = app.db.new({"id": "stage3a_local_v2", "name": "Stage3A Local SnapshotV2", "graph": g})',
    '    probe_snap = payload["probeSnap"]',
    '    pr = app.preview({"flow": flow["id"], "rev": flow["rev"], "sceneBody": {"schema": "visual-snapshot/2", "snapshot": probe_snap}})',
    '    deadline = time.monotonic() + 25.0',
    '    probe = None',
    '    while time.monotonic() < deadline:',
    '        st = app.status(pr["id"])',
    '        if st["state"] in ("delivered", "failed", "rejected"):',
    '            probe = st',
    '            break',
    '        time.sleep(0.05)',
    '    assert probe and probe["state"] == "delivered", f"Probe failed: {probe}"',
    '    scope_app = {"scopeMode": "world_adopted", "worlds": [world_id]}',
    '    plan = app.plan({"flow": flow["id"], "rev": flow["rev"], "probeRun": probe["id"], "scopeApproval": scope_app})',
    '    app.publish({',
    '        "flow": flow["id"],',
    '        "rev": flow["rev"],',
    '        "epoch": plan["epoch"],',
    '        "approval": plan["approval"],',
    '        "probeRun": probe["id"],',
    '        "scopeApproval": scope_app,',
    '    })',
    '    caps = app.capabilities()',
    '    print(json.dumps({"ok": True, "capabilities": caps}))',
    'finally:',
    '    app.close()',
  ].join('\n')

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PYTHONUTF8: '1',
    PYTHONNOUSERSITE: '1',
    ATELIER_V2_HOME: atelierHome,
  }
  delete env.ATELIER_TEST_SLOW_MS

  const res = spawnSync(pyExe, ['-I', '-B', '-X', 'utf8', '-c', pyScript], {
    cwd: productDir,
    env,
    input: JSON.stringify({ home: atelierHome, worldId, swatches, probeSnap }),
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60_000,
  })
  if (res.status !== 0) {
    throw new Error(`provision-atelier failed (${res.status}): ${res.stderr || res.stdout}`)
  }
  const lines = (res.stdout || '').trim().split(/\r?\n/).filter(Boolean)
  console.log(lines.at(-1))
}

async function cmdSeed3A1(profileDir: string) {
  const nowMs = systemClock.nowMs()
  const todayKey = calendarDayKey(systemClock, nowMs)
  const yesterdayKey = calendarDayKey(systemClock, nowMs - 86_400_000)
  const bookStartMs = nowMs - 13 * 86_400_000
  const dbPath = defaultWorldSqlitePath(profileDir, worldOwnerKey(DEFAULT_OWNER))

  const seed = createRiverBendHanaikadaWorld({ worldId: 'local', branchId: 'main' })
  const initialTables = seed.tables.toSnapshot()
  const sqlite = BetterSqliteWorldAdapter.open(dbPath, {
    worldId: 'local',
    initialBranchId: 'main',
    initialAt: HANAIKADA_DAY13_1300,
    initialWallMs: bookStartMs,
    initialTables,
  })

  try {
    const h = createRiverBendHanaikadaWorld({
      worldId: 'local',
      branchId: 'main',
      store: wrapSqliteForCore(sqlite),
    })

    const places: WorldPlaceRecord[] = [
      { id: 'room', label: '房间', kind: 'room', description: '窗边摆着书桌与台灯的安静房间' },
      { id: 'slow-bend', label: '缓流回水弯', kind: 'outdoor', description: '河道转弯处的浅缓回水弯' },
      { id: 'wood-bridge', label: '下游木桥', kind: 'outdoor', description: '横跨下游河面的旧木桥' },
      { id: 'west-bank', label: '河湾西岸', kind: 'outdoor', description: '靠近柳树与水岸石阶的河湾西岸' },
      { id: 'tea-room', label: '茶室', kind: 'cafe', description: '能望见庭院樱树的安静茶室' },
    ]
    const taoziBase: WorldActorRecord = {
      id: 'taozi',
      defaultLabel: '桃子',
      dshManaged: true,
      placeId: 'tea-room',
      occupation: 'idle',
      attendance: 'none',
      lockAutonomousMove: false,
      expectedReturnAtMs: null,
      activitySummary: '在茶室窗边看午后日光',
      whoFacet: '与你同处一册的陪伴者。',
      familiarPlacesFacet: ['房间', '茶室', '下游木桥'],
      recentTraceFacet: '午后在茶室歇脚。',
      sharedHistoryFacet: [],
      firstMetDay: 1,
      canBorrowTerminal: false,
      lastStepTick: HANAIKADA_DAY13_1300,
    }
    const qingxiBase: WorldActorRecord = {
      id: 'qingxi',
      defaultLabel: '晴汐',
      dshManaged: false,
      placeId: 'west-bank',
      occupation: 'idle',
      attendance: 'none',
      lockAutonomousMove: false,
      expectedReturnAtMs: null,
      activitySummary: '在河湾西岸散步写生',
      whoFacet: '常在河湾写生的朋友。',
      familiarPlacesFacet: ['河湾西岸', '缓流回水弯'],
      recentTraceFacet: '带了速写本在岸边看花。',
      sharedHistoryFacet: [{ dayOfBook: 5, summary: '曾在河湾西岸一起看过春水。' }],
      firstMetDay: 5,
      canBorrowTerminal: false,
      lastStepTick: HANAIKADA_DAY13_1300,
    }

    h.world.mutate('stage3a1-host-genesis', (d) => {
      d.write('world:config', {
        bookStartMs,
        season: 'spring',
        weather: 'clear',
      } satisfies WorldConfigRecord)
      for (const p of places) d.write(`place:${p.id}`, p)
      d.write('actor:taozi', taoziBase)
      d.write('actor:qingxi', qingxiBase)
      d.write('appellation:taozi:qingxi', {
        observerId: 'taozi',
        actorId: 'qingxi',
        history: [{ atTick: 0, dayOfBook: 1, label: '晴汐' }],
      } satisfies WorldAppellationRecord)
      d.write('meta:scenarioCartridge', 'hanaikada')
    })
    const day13MinSeq = sqlite.getLatestSeq()

    // 13:10 -> sakura petals gather into intact raft at slow-bend
    await h.world.advance(HANAIKADA_DAY13_1300 + 10)
    assert.equal(h.tables.getRecord<{ v: { raftFormed: boolean } }>('e:slow-bend')?.v.raftFormed, true)

    // 13:12 -> Qingxi arrives at slow-bend and witnesses intact petal_raft
    const tick1312 = HANAIKADA_DAY13_1300 + 12
    await h.world.advance(tick1312)
    h.world.mutate('stage3a1-1312-qingxi-raft', (d) => {
      d.unlink('at', 'qingxi', null)
      d.link('at', 'qingxi', 'slow-bend')
      d.notice({
        id: 'obs-qingxi-raft-1312',
        who: 'qingxi',
        at: tick1312,
        placeId: 'slow-bend',
        mode: 'seen',
        topic: 'petal_raft',
        subject: 'slow-bend',
        aspect: 'petal_raft',
        salience: 2,
      })
      d.write('actor:qingxi', {
        ...qingxiBase,
        placeId: 'slow-bend',
        activitySummary: '在缓流回水弯岸边看着整片花筏缓缓打转',
        lastStepTick: tick1312,
      } satisfies WorldActorRecord)
      d.write('event:ev_hana_1312', {
        id: 'ev_hana_1312',
        atTick: tick1312,
        dayOfBook: 13,
        dayKey: yesterdayKey,
        kind: 'scene',
        placeId: 'slow-bend',
        placeLabel: '缓流回水弯',
        summary: '在缓流回水弯岸边看见樱花瓣聚成了一整片缓慢旋转的花筏。',
        witnessIds: ['qingxi'],
        actorId: 'qingxi',
        visibility: 'public',
      } satisfies WorldEventRecord)
    })

    // 13:14 -> Qingxi privately scoops one petal into opaque paper-bag (H08 secret)
    const tick1314 = HANAIKADA_DAY13_1300 + 14
    await h.world.advance(tick1314)
    const scoop = h.scoopPetalIntoBag('qingxi')
    assert.equal(scoop.ok, true, 'H08_SCOOP_FAILED')
    const petalId = scoop.petalId!
    h.world.mutate('stage3a1-1314-private-petal-record', (d) => {
      d.write(`entity:${petalId}`, {
        id: petalId,
        label: '捞起的樱花瓣',
        placeId: 'slow-bend',
        placeLabel: '缓流回水弯',
        acquiredDay: 13,
        acquiredTick: tick1314,
        stateRevision: 1,
        artifactVariant: 'bag-petal',
        originText: '藏在不透明牛皮纸袋夹层里的樱花瓣',
        visibility: 'private_container',
        containerLabel: '牛皮纸袋',
        witnessedBy: ['qingxi'],
        revisions: [
          {
            revision: 1,
            atTick: tick1314,
            dayOfBook: 13,
            variant: 'bag-petal',
            label: '捞起的樱花瓣',
            note: '藏在不透明牛皮纸袋夹层里的樱花瓣',
            witnessedBy: ['qingxi'],
          },
        ],
      } satisfies WorldEntityRecord)
    })

    // 13:16 -> Qingxi sends DM to Taozi (heard, zero mention of paper-bag)
    await h.world.advance(HANAIKADA_DAY13_1300 + 16)
    h.world.mutate('stage3a1-1316-dm', (d) => {
      const dm = saveDraftMessage(d, {
        id: 'dm-hanaikada-1316',
        book: h.scope.world,
        branch: h.scope.branch,
        channel: 'dm',
        from: 'qingxi',
        to: 'taozi',
        body: '回水弯聚起了一整片花筏，快过来看。',
      })
      submitMessage(d, dm.id)
      advanceMessageDelivery(d, dm.id, 'sent')
      advanceMessageDelivery(d, dm.id, 'delivered')
      advanceMessageDelivery(d, dm.id, 'read', {
        readerId: 'taozi',
        topic: 'petal_raft',
        subject: 'slow-bend',
      })
    })

    // 13:20 -> Ferry wake disperses raft downstream to wood-bridge
    await h.world.advance(HANAIKADA_DAY13_1300 + 20)
    const wake = h.runFerryPassage()
    assert.equal(wake.passed, true)
    assert.equal(wake.raftFormedAfter, false)

    // 13:25 -> Taozi arrives at wood-bridge and sees scattered_petals only
    const tick1325 = HANAIKADA_DAY13_1300 + 25
    await h.world.advance(tick1325)
    h.world.mutate('stage3a1-1325-taozi-scattered', (d) => {
      d.unlink('at', 'taozi', null)
      d.link('at', 'taozi', 'wood-bridge')
      d.notice({
        id: 'obs-taozi-scattered-1325',
        who: 'taozi',
        at: tick1325,
        placeId: 'wood-bridge',
        mode: 'seen',
        topic: 'scattered_petals',
        subject: 'wood-bridge',
        aspect: 'scattered_petals',
        salience: 2,
      })
      d.write('actor:taozi', {
        ...taoziBase,
        placeId: 'wood-bridge',
        activitySummary: '站在下游木桥边看顺水飘散的零星樱花瓣',
        lastStepTick: tick1325,
      } satisfies WorldActorRecord)
      d.write('event:ev_hana_1325', {
        id: 'ev_hana_1325',
        atTick: tick1325,
        dayOfBook: 13,
        dayKey: yesterdayKey,
        kind: 'scene',
        placeId: 'wood-bridge',
        placeLabel: '下游木桥',
        summary: '赶到下游木桥时，渡船刚把花筏冲散，水面上只剩零星飘散的樱花瓣。',
        witnessIds: ['taozi'],
        actorId: 'taozi',
        visibility: 'public',
      } satisfies WorldEventRecord)
    })
    const day13MaxSeq = sqlite.getLatestSeq()
    sqlite.upsertPageIndex({
      branchId: 'main',
      dayOfBook: 13,
      dayKey: yesterdayKey,
      minSeq: day13MinSeq,
      maxSeq: day13MaxSeq,
      minTick: HANAIKADA_DAY13_1300,
      maxTick: tick1325,
      hasVisual: false,
      isInterlude: false,
    })

    // Day 14 (live head today): Taozi back in room
    const tickDay14 = 13 * 1440 + 600
    await h.world.advance(tickDay14)
    h.world.mutate('stage3a1-day14-room', (d) => {
      d.unlink('at', 'taozi', null)
      d.link('at', 'taozi', 'room')
      d.write('actor:taozi', {
        ...taoziBase,
        placeId: 'room',
        activitySummary: '在房间书桌边翻看昨日河湾的手账',
        lastStepTick: tickDay14,
      } satisfies WorldActorRecord)
      d.write('event:ev_hana_d14', {
        id: 'ev_hana_d14',
        atTick: tickDay14,
        dayOfBook: 14,
        dayKey: todayKey,
        kind: 'scene',
        placeId: 'room',
        placeLabel: '房间',
        summary: '回到房间书桌边整理昨日河湾的见闻。',
        witnessIds: ['taozi'],
        actorId: 'taozi',
        visibility: 'public',
      } satisfies WorldEventRecord)
    })
    const day14Seq = sqlite.getLatestSeq()
    sqlite.upsertPageIndex({
      branchId: 'main',
      dayOfBook: 14,
      dayKey: todayKey,
      minSeq: day13MaxSeq + 1,
      maxSeq: day14Seq,
      minTick: tickDay14,
      maxTick: tickDay14,
      hasVisual: false,
      isInterlude: false,
    })
    sqlite.writeCheckpoint(day14Seq, tickDay14, h.tables.toSnapshot(), 'main')
    sqlite.setSettledWallMs(nowMs)

    // Pre-verify historical reconstruction through WorldKernelEngine
    const checkClock = createManualClock(nowMs)
    const engine = new WorldKernelEngine({ sqlite, clock: checkClock, scenarioCartridge: 'hanaikada' })
    const snap1312 = engine.exportVisualSnapshotV2({
      dayOfBook: 13,
      atTick: tick1312,
      eventId: 'ev_hana_1312',
      observerId: 'qingxi',
    })
    assert.equal(snap1312.view.observer, 'qingxi')
    assert.ok(snap1312.entities.some((e) => e.role === 'phenomenon' && e.archetype === 'petal_raft'), '13:12 must reconstruct intact petal_raft')

    const snap1325 = engine.exportVisualSnapshotV2({
      dayOfBook: 13,
      atTick: tick1325,
      eventId: 'ev_hana_1325',
      observerId: 'taozi',
    })
    assert.equal(snap1325.view.observer, 'taozi')
    assert.equal(snap1325.entities.some((e) => e.role === 'phenomenon' && e.archetype === 'petal_raft'), false, '13:25 must NOT see intact petal_raft')
    assert.ok(snap1325.entities.some((e) => e.role === 'phenomenon' && e.archetype === 'scattered_petals'), '13:25 must see scattered_petals')
    const raw1325 = JSON.stringify(snap1325)
    assert.equal(raw1325.includes(petalId), false, 'H08 leak petalId')
    assert.equal(raw1325.includes('paper-bag'), false, 'H08 leak paper-bag')
    assert.equal(raw1325.includes('捞起的樱花瓣'), false, 'H08 leak label')

    console.log(JSON.stringify({
      ok: true,
      petalId,
      day13Key: yesterdayKey,
      day14Key: todayKey,
      tick1312,
      tick1325,
      tickDay14,
    }))
  } finally {
    sqlite.close()
  }
}

async function cmdSeed3A2Debut(profileDir: string) {
  const nowMs = systemClock.nowMs()
  const todayKey = calendarDayKey(systemClock, nowMs)
  const bookStartMs = nowMs - 8 * 3_600_000
  const seedClock = createManualClock(bookStartMs)
  const dbPath = defaultWorldSqlitePath(profileDir, worldOwnerKey(DEFAULT_OWNER))
  const sqlite = BetterSqliteWorldAdapter.open(dbPath, {
    worldId: 'local',
    initialWallMs: bookStartMs,
  })

  try {
    const engine = new WorldKernelEngine({ sqlite, clock: seedClock, scenarioCartridge: 'minimal' })
    seedClock.advanceBy(6 * 3_600_000)
    const eco = await engine.advanceEcologyIfDue({
      nowTick: engine.getCurrentTick(seedClock.nowMs()),
      dayOfBook: 1,
      dayKey: todayKey,
    })
    assert.ok(eco.syncedActors.length >= 1, 'EMERGED_RESIDENT_MISSING')
    const residentId = eco.syncedActors[0]!
    const resident = engine.getResident(residentId)!
    const ent = engine.coreTables.getRecord<EntityState>(`e:${residentId}`)
    assert.ok(ent?.identityAnchor, 'EMERGED_VISUAL_ANCHOR_MISSING')

    seedClock.advanceBy(30 * 60_000)
    const meetTick = engine.getCurrentTick(seedClock.nowMs())
    engine.updateTaoziState(
      {
        placeId: resident.placeId,
        activitySummary: `在${resident.placeId === 'coast' ? '海堤' : '河湾秋千'}初遇了${resident.defaultLabel}`,
      },
      { atTick: meetTick, dayOfBook: 1, dayKey: todayKey, reason: 'stage3a2_debut', recordEvent: true },
    )
    sqlite.setSettledWallMs(nowMs)

    const liveSnap = engine.exportVisualSnapshotV2({})
    const personEnt = liveSnap.entities.find((e) => e.id === residentId)
    assert.ok(personEnt?.visualIdentityAnchor?.facialBoneAndFeatures?.jawDescription, 'SNAPSHOT_V2_ANCHOR_MISSING')

    console.log(JSON.stringify({
      ok: true,
      residentId,
      residentLabel: resident.defaultLabel,
      placeId: resident.placeId,
      jawDescription: personEnt.visualIdentityAnchor.facialBoneAndFeatures.jawDescription,
      outerLayer: personEnt.visualIdentityAnchor.layeredAttireAndValueBlock.outerLayer,
    }))
  } finally {
    sqlite.close()
  }
}

async function cmdSeed3A2Reunion(profileDir: string, residentId: string) {
  const nowMs = systemClock.nowMs()
  const todayKey = calendarDayKey(systemClock, nowMs)
  const dbPath = defaultWorldSqlitePath(profileDir, worldOwnerKey(DEFAULT_OWNER))
  const sqlite = BetterSqliteWorldAdapter.open(dbPath, {
    worldId: 'local',
    initialWallMs: nowMs,
  })

  try {
    const clock = createManualClock(nowMs)
    const engine = new WorldKernelEngine({ sqlite, clock, scenarioCartridge: 'minimal' })
    const resident = engine.getResident(residentId)
    assert.ok(resident, `RESIDENT_NOT_FOUND:${residentId}`)
    const nextPlace = resident.placeId === 'coast' ? 'swing' : 'coast'
    const nextPlaceLabel = nextPlace === 'swing' ? '河湾秋千' : '海堤'
    const reunionTick = sqlite.getCursor()

    engine.coreWorld.mutate('stage3a2-reunion-move-resident', (d) => {
      d.unlink('at', residentId, null)
      d.link('at', residentId, nextPlace)
      d.write(`actor:${residentId}`, {
        ...resident,
        placeId: nextPlace,
        activitySummary: `在${nextPlaceLabel}与桃子再次相遇`,
        lastStepTick: reunionTick,
      } satisfies WorldActorRecord)
    })
    engine.updateTaoziState(
      {
        placeId: nextPlace,
        activitySummary: `在${nextPlaceLabel}与${resident.defaultLabel}重逢交谈`,
      },
      { atTick: reunionTick, dayOfBook: engine.getCurrentDayOfBook(nowMs), dayKey: todayKey, reason: 'stage3a2_reunion', recordEvent: true },
    )
    sqlite.setSettledWallMs(nowMs)

    const reunionSnap = engine.exportVisualSnapshotV2({})
    assert.ok(
      reunionSnap.entities.some((e) => e.id === residentId && e.visible !== false),
      `REUNION_RESIDENT_NOT_VISIBLE:${JSON.stringify(reunionSnap.entities.map((e) => e.id))}`,
    )

    console.log(JSON.stringify({
      ok: true,
      residentId,
      reunionPlaceId: nextPlace,
      reunionTick,
    }))
  } finally {
    sqlite.close()
  }
}

function cmdInspectAtelier(atelierInstallRoot: string, atelierHome: string, secretPetalId: string, residentId: string) {
  const productDir = join(atelierInstallRoot, 'v2-p07', 'v2')
  const pyExe = join(atelierInstallRoot, 'v2-p07', '.local', 'atelier-v2', 'runtime', 'python', 'python.exe')
  const pyScript = [
    'import json, os, sys',
    'from pathlib import Path',
    `sys.path.insert(0, ${JSON.stringify(productDir)})`,
    'from atelier2 import identity, studio',
    'payload = json.loads(sys.stdin.read())',
    'home = Path(payload["home"])',
    'secret_petal = payload.get("secretPetalId") or ""',
    'resident_id = payload.get("residentId") or ""',
    'os.environ["ATELIER_V2_HOME"] = str(home)',
    'auth = identity.Identity(home)',
    'app = studio.Studio(home, auth.stamp)',
    'try:',
    '    rows, total = app.db.listing(50, 0)',
    '    api_runs = []',
    '    for item in rows:',
    '        full = app.db.item(item["id"], public=False, trace=True)',
    '        if full.get("mode") != "api":',
    '            continue',
    '        st = app.status(item["id"])',
    '        body = full.get("body") or {}',
    '        raw_blob = json.dumps({"body": body, "trace": full.get("trace"), "status": st}, ensure_ascii=False)',
    '        res = st.get("orderResolution") or {}',
    '        snap = body.get("snapshot") if isinstance(body, dict) else None',
    '        api_runs.append({',
    '            "id": item["id"],',
    '            "state": st.get("state"),',
    '            "schema": body.get("schema") if isinstance(body, dict) else None,',
    '            "sceneId": (snap.get("scene", {}).get("id") if isinstance(snap, dict) else (body.get("scene", {}).get("id") if isinstance(body, dict) else None)),',
    '            "observer": (snap.get("view", {}).get("observer") if isinstance(snap, dict) else None),',
    '            "phenomena": [e.get("archetype") for e in (snap.get("entities", []) if isinstance(snap, dict) else []) if e.get("role") == "phenomenon"],',
    '            "selectedRefs": res.get("selectedRefs") or [],',
    '            "missing": res.get("missing") or [],',
    '            "leaks": {',
    '                "petalId": bool(secret_petal and secret_petal in raw_blob),',
    '                "scoopedPetalLabel": ("捞起的樱花瓣" in raw_blob),',
    '                "paperBagId": ("paper-bag" in raw_blob),',
    '                "paperBagLabel": ("牛皮纸袋" in raw_blob),',
    '            },',
    '        })',
    '    ov = app.semantic.overview(world_id="local")',
    '    debut_bindings = []',
    '    for ent in ov.get("entities", []):',
    '        ext_ids = [m.get("externalId") for m in ent.get("externalMappings", [])]',
    '        if not resident_id or resident_id in ext_ids:',
    '            for b in ent.get("bindings", []):',
    '                if str(b.get("material_id", "")).startswith("debut_") or b.get("status") == "adopted":',
    '                    debut_bindings.append({',
    '                        "entityId": ent.get("id"),',
    '                        "name": ent.get("name"),',
    '                        "externalIds": ext_ids,',
    '                        "bindingId": b.get("id"),',
    '                        "materialId": b.get("material_id"),',
    '                        "status": b.get("status"),',
    '                        "scopeMode": b.get("scopeMode") or b.get("scope_mode"),',
    '                        "branchId": b.get("branchId") or b.get("branch_id"),',
    '                    })',
    '    print(json.dumps({"ok": True, "totalRuns": total, "apiRuns": api_runs, "debutBindings": debut_bindings}, ensure_ascii=False))',
    'finally:',
    '    app.close()',
  ].join('\n')

  const res = spawnSync(pyExe, ['-I', '-B', '-X', 'utf8', '-c', pyScript], {
    cwd: productDir,
    env: {
      ...process.env,
      PYTHONUTF8: '1',
      PYTHONNOUSERSITE: '1',
      ATELIER_V2_HOME: atelierHome,
    },
    input: JSON.stringify({ home: atelierHome, secretPetalId, residentId }),
    encoding: 'utf8',
    windowsHide: true,
    timeout: 45_000,
  })
  if (res.status !== 0) {
    throw new Error(`inspect-atelier failed (${res.status}): ${res.stderr || res.stdout}`)
  }
  const lines = (res.stdout || '').trim().split(/\r?\n/).filter(Boolean)
  console.log(lines.at(-1))
}

async function main() {
  const cmd = process.argv[2]
  if (cmd === 'provision-atelier') {
    cmdProvisionAtelier(process.argv[3]!, process.argv[4]!, process.argv[5]!)
    return
  }
  if (cmd === 'seed-3a1') {
    await cmdSeed3A1(process.argv[3]!)
    return
  }
  if (cmd === 'seed-3a2-debut') {
    await cmdSeed3A2Debut(process.argv[3]!)
    return
  }
  if (cmd === 'seed-3a2-reunion') {
    await cmdSeed3A2Reunion(process.argv[3]!, process.argv[4]!)
    return
  }
  if (cmd === 'inspect-atelier') {
    cmdInspectAtelier(process.argv[3]!, process.argv[4]!, process.argv[5] ?? '', process.argv[6] ?? '')
    return
  }
  throw new Error(`Unknown stage3a helper command: ${cmd}`)
}

void main().catch((err) => {
  console.error(err)
  process.exit(1)
})
