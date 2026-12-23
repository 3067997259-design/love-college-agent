import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import {
  advanceMessageDelivery,
  createRiverBendHanaikadaWorld,
  HANAIKADA_DAY13_1300,
  queryObservationsAt,
  saveDraftMessage,
  submitMessage,
  type CompileResult,
  type WorldPersistenceAdapter as CoreWorldPersistenceAdapter,
} from 'lca-entelecheia'
import { createManualClock, systemClock } from '../../src/main/clock'
import { readModelProviders } from '../../src/main/config/providers'
import { createModelClient } from '../../src/main/model/client'
import { parseModelJson } from '../../src/main/model/parse-json'
import type { ResidentMindPort } from '../../src/main/model/task-ports'
import { calendarDayKey, WorldKernelEngine } from '../../src/main/world/engine/entelecheia-bridge'
import { decryptDiaryZip } from '../../src/main/diary/zipcrypto'
import { createWorldRuntimeService, defaultWorldSqlitePath } from '../../src/main/world/runtime-service'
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

async function cmdPrepareProviders(repoRoot: string, outPath: string) {
  const localCfg = join(repoRoot, '.local-data', 'connections', 'providers.json')
  const fallbackCfg = join(repoRoot, 'secrets', 'providers.json')
  const sourcePath = existsSync(localCfg) ? localCfg : fallbackCfg
  assert.ok(existsSync(sourcePath), 'PROVIDERS_SOURCE_MISSING')
  const providers = await readModelProviders(sourcePath)
  const chat = providers.get('chat')
  assert.ok(chat, 'CHAT_PROVIDER_MISSING')
  mkdirSync(dirname(outPath), { recursive: true })
  const isolated = {
    providers: {
      chat: {
        base_url: chat.base_url,
        api_key: chat.api_key,
        model: chat.model,
      },
    },
    routing: {
      work: 'follow-main',
      background: 'follow-main',
      privacy: 'follow-main',
    },
    efforts: {},
  }
  writeFileSync(outPath, JSON.stringify(isolated), { mode: 0o600 })
  console.log(JSON.stringify({ ok: true, model: chat.model, source: existsSync(localCfg) ? 'local-data' : 'secrets' }))
}

async function cmdSeed2A1(profileDir: string, isolatedProvidersPath: string) {
  const nowMs = systemClock.nowMs()
  const todayKey = calendarDayKey(systemClock, nowMs)
  const yesterdayKey = calendarDayKey(systemClock, nowMs - 86_400_000)
  assert.ok(yesterdayKey < todayKey, 'YESTERDAY_KEY_MUST_PRECEDE_TODAY')

  const day1StartMs = Date.parse(`${yesterdayKey}T09:00:00+08:00`)
  const seedClock = createManualClock(0)
  seedClock.advanceBy(day1StartMs)

  const dbPath = defaultWorldSqlitePath(profileDir, worldOwnerKey(DEFAULT_OWNER))
  const sqlite = BetterSqliteWorldAdapter.open(dbPath, {
    worldId: 'local',
    initialWallMs: day1StartMs,
  })

  const providers = await readModelProviders(isolatedProvidersPath)
  assert.ok(providers.has('chat'), 'ISOLATED_CHAT_MISSING')
  const client = createModelClient(providers, ['chat'], systemClock)

  const compileCalls: Array<{
    inputTokens: number
    outputTokens: number
    cachedInputTokens?: number
    elapsedMs: number
  }> = []

  const liveMind: ResidentMindPort = {
    source: 'real',
    async completeJson(req) {
      const started = systemClock.nowMs()
      const reply = await client.complete(
        {
          messages: [
            { role: 'system', content: req.systemPrompt },
            { role: 'user', content: typeof req.userInput === 'string' ? req.userInput : JSON.stringify(req.userInput) },
          ],
          tools: [],
          signal: req.signal,
          toolsExecuted: false,
          maxOutputTokens: req.maxOutputTokens ?? 8192,
          attempts: 1,
          allowThinkTags: true,
        },
        () => {},
      )
      compileCalls.push({
        inputTokens: reply.usage.inputTokens,
        outputTokens: reply.usage.outputTokens,
        ...(reply.usage.cachedInputTokens !== undefined ? { cachedInputTokens: reply.usage.cachedInputTokens } : {}),
        elapsedMs: systemClock.nowMs() - started,
      })
      return parseModelJson(reply.text)
    },
    async completeText() { throw new Error('UNUSED') },
    async streamText() { throw new Error('UNUSED') },
  }

  let compileSummary: {
    compilerMode: string
    valid: boolean
    errors: string[]
    blueprintId: string
    entityLabels: string[]
  } | null = null

  try {
    const engine = new WorldKernelEngine({
      sqlite,
      clock: seedClock,
      getResidentMind: () => liveMind,
      scenarioCartridge: 'minimal',
    })

    // Assert pure minimal genesis (room/coast/swing + taozi, zero preset side characters)
    const tables0 = engine.getCurrentTables()
    const initialPlaces = [...tables0.records.keys()].filter((k) => k.startsWith('place:')).sort()
    const initialActors = [...tables0.records.keys()].filter((k) => k.startsWith('actor:')).sort()
    assert.deepEqual(initialPlaces, ['place:coast', 'place:room', 'place:swing'], 'MINIMAL_GENESIS_PLACES_MISMATCH')
    assert.deepEqual(initialActors, ['actor:taozi'], 'MINIMAL_GENESIS_ACTORS_MISMATCH')

    // Day 1 afternoon walk: advance 6 hours (still on yesterdayKey 15:00 +08:00)
    seedClock.advanceBy(6 * 3_600_000)
    const walkTick = engine.getCurrentTick(seedClock.nowMs())
    engine.updateTaoziState(
      { placeId: 'coast', activitySummary: '沿着海堤石阶往北慢走' },
      { atTick: walkTick, dayOfBook: 1, dayKey: yesterdayKey, reason: 'minimal_walk_coast', recordEvent: true },
    )

    // Real LLM frontier discovery via PotentialCompiler (zero preset cast, maxActiveResidents: 0 to keep strictly 1 compile call)
    const eco = await engine.stepAutonomousEcology({
      forceFrontierCheck: true,
      allowLlmCompile: true,
      fallbackToTemplateOnInvalid: false,
      compileMaxOutputTokens: 8192,
      maxActiveResidents: 0,
      onCompileResult: (info: { phase: 'frontier' | 'seasonal'; result: CompileResult }) => {
        if (info.phase === 'frontier') {
          compileSummary = {
            compilerMode: info.result.blueprint.compilerMode,
            valid: info.result.validation.valid,
            errors: [...info.result.validation.errors],
            blueprintId: info.result.blueprint.blueprintId,
            entityLabels: info.result.blueprint.entities.map((e) => e.label),
          }
        }
      },
    })

    assert.ok(eco.discoveredPlaces.length >= 1, `FRONTIER_DISCOVERY_EMPTY: ${JSON.stringify(compileSummary)}`)
    const discoveredPlaceId = eco.discoveredPlaces[0]
    const tablesAfterEco = engine.getCurrentTables()
    const placeRec = tablesAfterEco.records.get(`place:${discoveredPlaceId}`) as { id: string; label: string } | undefined
    const discoveredPlaceLabel = placeRec?.label ?? discoveredPlaceId
    const compiledFeatures = (compileSummary?.entityLabels ?? []).filter((lbl) => lbl && lbl !== discoveredPlaceLabel)
    const featureNote = compiledFeatures.length > 0 ? `看到了${compiledFeatures.join('、')}` : '沿着石阶走到了一处新岬角'
    const discoverySummary = `沿着海堤北段一路往外走，新探到了「${discoveredPlaceLabel}」，在那边${featureNote}，海风带着微咸的水汽。`

    // Taozi walks to the newly discovered place, sees it firsthand, then returns to room on Day 1 evening
    seedClock.advanceBy(30 * 60_000)
    const arriveTick = engine.getCurrentTick(seedClock.nowMs())
    engine.updateTaoziState(
      { placeId: discoveredPlaceId, activitySummary: discoverySummary },
      { atTick: arriveTick, dayOfBook: 1, dayKey: yesterdayKey, reason: 'minimal_explore_discovered', recordEvent: true },
    )
    engine.coreWorld.mutate('taozi-sees-discovered-frontier', (d) => {
      d.notice({
        id: `obs-taozi-discovered-${discoveredPlaceId}`,
        who: 'taozi',
        at: arriveTick,
        placeId: discoveredPlaceId,
        mode: 'seen',
        topic: 'frontier_discovery',
        subject: discoveredPlaceId,
        aspect: 'landscape',
        salience: 2,
        detail: { summary: discoverySummary },
      })
    })
    seedClock.advanceBy(45 * 60_000)
    const returnTick = engine.getCurrentTick(seedClock.nowMs())
    engine.updateTaoziState(
      { placeId: 'room', activitySummary: `傍晚从新探到的「${discoveredPlaceLabel}」散步回到了房间书桌边` },
      { atTick: returnTick, dayOfBook: 1, dayKey: yesterdayKey, reason: 'minimal_return_room', recordEvent: false },
    )

    // Anchor settledWallMs near real nowMs so startup does not generate an unrequested interlude
    sqlite.setSettledWallMs(nowMs)
    const finalPlaces = [...engine.getCurrentTables().records.keys()].filter((k) => k.startsWith('place:')).sort()
    const finalActors = [...engine.getCurrentTables().records.keys()].filter((k) => k.startsWith('actor:')).sort()
    const highlights = engine.dayWorldHighlights(yesterdayKey)
    assert.ok(highlights.length >= 1, 'YESTERDAY_HIGHLIGHTS_MISSING')

    console.log(JSON.stringify({
      ok: true,
      todayKey,
      yesterdayKey,
      initialPlaces,
      initialActors,
      finalPlaces,
      finalActors,
      discoveredPlaceId,
      discoveredPlaceLabel,
      compiledFeatures,
      discoverySummary,
      compileSummary,
      compileCalls,
      yesterdayHighlightsCount: highlights.length,
    }))
  } finally {
    sqlite.close()
  }
}

async function cmdSeed2A2(profileDir: string, variant: 'h01' | 'h03') {
  const nowMs = systemClock.nowMs()
  const todayKey = calendarDayKey(systemClock, nowMs)
  const dbPath = defaultWorldSqlitePath(profileDir, worldOwnerKey(DEFAULT_OWNER))

  const seed = createRiverBendHanaikadaWorld({
    worldId: 'local',
    branchId: 'main',
    ferryRerouted: variant === 'h03',
  })
  const initialTables = seed.tables.toSnapshot()
  const sqlite = BetterSqliteWorldAdapter.open(dbPath, {
    worldId: 'local',
    initialBranchId: 'main',
    initialAt: HANAIKADA_DAY13_1300,
    initialWallMs: nowMs,
    initialTables,
  })

  try {
    const h = createRiverBendHanaikadaWorld({
      worldId: 'local',
      branchId: 'main',
      ferryRerouted: variant === 'h03',
      store: wrapSqliteForCore(sqlite),
    })

    // 13:10: petal raft forms at slow-bend
    await h.world.advance(HANAIKADA_DAY13_1300 + 10)
    assert.equal(h.tables.getRecord<{ v: { raftFormed: boolean } }>('e:slow-bend')?.v.raftFormed, true)

    // 13:12: Qingxi walks to slow-bend and sees raft
    await h.world.advance(HANAIKADA_DAY13_1300 + 12)
    h.world.mutate(`${variant}-1312-qingxi-sees`, (d) => {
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

    // 13:14: Qingxi privately scoops 1 petal into opaque paper-bag (H08)
    await h.world.advance(HANAIKADA_DAY13_1300 + 14)
    const scoop = h.scoopPetalIntoBag('qingxi')
    assert.equal(scoop.ok, true, 'H08_SCOOP_FAILED')
    const petalId = scoop.petalId!

    // 13:16: Qingxi sends DM to Taozi about the petal raft (no mention of paper-bag!)
    await h.world.advance(HANAIKADA_DAY13_1300 + 16)
    h.world.mutate(`${variant}-1316-dm`, (d) => {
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

    // 13:20: Ferry passes (H01 disperses raft; H03 ferry rerouted so raft stays intact)
    await h.world.advance(HANAIKADA_DAY13_1300 + 20)
    const wake = h.runFerryPassage()
    if (variant === 'h01') {
      assert.equal(wake.passed, true)
      assert.equal(wake.raftFormedAfter, false)
    } else {
      assert.equal(wake.passed, false)
      assert.equal(wake.raftFormedAfter, true)
    }

    // 13:25: Taozi arrives
    await h.world.advance(HANAIKADA_DAY13_1300 + 25)
    if (variant === 'h01') {
      h.world.mutate('h01-1325-taozi-scattered', (d) => {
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
          detail: { summary: '赶到下游木桥时，渡船刚把花筏冲散，水面上只剩顺流飘散的零星樱花瓣。' },
        })
      })
    } else {
      h.world.mutate('h03-1325-taozi-intact-raft', (d) => {
        d.unlink('at', 'taozi', null)
        d.link('at', 'taozi', 'slow-bend')
        d.notice({
          id: 'obs-taozi-intact-raft-1325',
          who: 'taozi',
          at: h.world.now,
          placeId: 'slow-bend',
          mode: 'seen',
          topic: 'petal_raft',
          subject: 'slow-bend',
          aspect: 'petal_raft',
          salience: 2,
          detail: { summary: '今天渡船改道了，赶到缓流回水弯时亲眼见到一整片完整的樱花花筏安安静静聚在水湾里。' },
        })
      })
    }

    await h.world.advance(HANAIKADA_DAY13_1300 + 30)
    const obsCheck = queryObservationsAt(h.tables, 'taozi', h.world.now)
    assert.ok(obsCheck.some((o) => o.mode === 'heard' && o.topic === 'petal_raft'))
    if (variant === 'h01') {
      assert.ok(obsCheck.some((o) => o.mode === 'seen' && o.topic === 'scattered_petals'))
      assert.equal(obsCheck.some((o) => o.mode === 'seen' && o.topic === 'petal_raft'), false)
    } else {
      assert.ok(obsCheck.some((o) => o.mode === 'seen' && o.topic === 'petal_raft'))
    }

    // Initialize host records & verify zero-leak dshReference
    const runtime = createWorldRuntimeService({
      sqlite,
      clock: systemClock,
      scenarioCartridge: 'hanaikada',
      changed: () => {},
    })
    const targetTick = HANAIKADA_DAY13_1300 + 30
    runtime.engine.updateTaoziState(
      {
        placeId: variant === 'h01' ? 'wood-bridge' : 'slow-bend',
        activitySummary: variant === 'h01'
          ? '刚从下游木桥看完散开的零星花瓣回来'
          : '刚在缓流回水弯亲眼看完一整片完整的樱花花筏',
      },
      { atTick: targetTick, dayOfBook: 13, dayKey: todayKey, reason: `seed_${variant}`, recordEvent: true },
    )
    const dshRef = runtime.dshReference()
    const dshRefJson = JSON.stringify(dshRef)
    assert.equal(dshRefJson.includes(petalId), false, 'H08_PETAL_ID_LEAK_IN_DSH_REF')
    assert.equal(dshRefJson.includes('paper-bag'), false, 'H08_PAPER_BAG_LEAK_IN_DSH_REF')
    assert.equal(dshRefJson.includes('捞起的樱花瓣'), false, 'H08_LABEL_LEAK_IN_DSH_REF')
    assert.equal(dshRefJson.includes('withheldPrivate'), false, 'WITHHELD_PRIVATE_LEAK')
    sqlite.setSettledWallMs(nowMs)
    runtime.close()

    console.log(JSON.stringify({
      ok: true,
      variant,
      petalId,
      epistemicObservations: dshRef.epistemicObservations,
      h08LeakInSeededDshRef: false,
    }))
  } catch (err) {
    sqlite.close()
    throw err
  }
}

async function cmdSeed2A3(profileDir: string) {
  const nowMs = systemClock.nowMs()
  const dbPath = defaultWorldSqlitePath(profileDir, worldOwnerKey(DEFAULT_OWNER))
  const sqlite = BetterSqliteWorldAdapter.open(dbPath, {
    worldId: 'local',
    initialWallMs: nowMs,
  })
  try {
    const engine = new WorldKernelEngine({
      sqlite,
      clock: systemClock,
      scenarioCartridge: 'hanaikada',
    })
    assert.equal(
      engine.grantTerminalBorrow({
        actorId: 'linwan',
        summary: '在海堤碰面后来房间借用桌前终端。',
      }),
      true,
      'GRANT_BORROW_FAILED',
    )
    sqlite.setSettledWallMs(nowMs)
    console.log(JSON.stringify({ ok: true, borrowedResident: 'linwan' }))
  } finally {
    sqlite.close()
  }
}

function cmdVerifyDiaryCipher(zipPath: string, plaintextSample: string) {
  const raw = readFileSync(zipPath)
  assert.ok(raw.length > 30 && raw[0] === 0x50 && raw[1] === 0x4b, 'NOT_ZIP_ARCHIVE')
  const sample = plaintextSample.trim().slice(0, 24)
  assert.ok(sample.length >= 6, 'PLAINTEXT_SAMPLE_TOO_SHORT')
  const containsPlaintext = raw.includes(Buffer.from(sample, 'utf8'))
  assert.equal(containsPlaintext, false, 'DIARY_PLAINTEXT_FOUND_IN_RAW_ZIP')
  console.log(JSON.stringify({ ok: true, bytes: raw.length, pkHeader: true, rawContainsPlaintext: false }))
}

function cmdInspect2A1(profileDir: string, diaryZipPath: string, diaryKey: string) {
  const dbPath = defaultWorldSqlitePath(profileDir, worldOwnerKey(DEFAULT_OWNER))
  const sqlite = BetterSqliteWorldAdapter.open(dbPath, { worldId: 'local' })
  try {
    const tables = sqlite.reconstructTablesAtSeq(sqlite.getLatestSeq())
    const finalPlaces = [...tables.records.keys()].filter((k) => k.startsWith('place:')).sort()
    const finalActors = [...tables.records.keys()].filter((k) => k.startsWith('actor:')).sort()
    const discoveredKey = finalPlaces.find((k) => !['place:room', 'place:coast', 'place:swing'].includes(k))
    const discoveredRec = discoveredKey ? (tables.records.get(discoveredKey) as { id: string; label: string }) : null
    const rawZip = readFileSync(diaryZipPath)
    const decryptedText = decryptDiaryZip(rawZip, diaryKey)
    assert.ok(rawZip.length > 30 && rawZip[0] === 0x50 && rawZip[1] === 0x4b, 'NOT_ZIP_ARCHIVE')
    const sample = decryptedText.trim().slice(0, 24)
    assert.ok(sample.length >= 6, 'DECRYPTED_DIARY_TOO_SHORT')
    assert.equal(rawZip.includes(Buffer.from(sample, 'utf8')), false, 'DIARY_PLAINTEXT_FOUND_IN_RAW_ZIP')
    console.log(JSON.stringify({
      ok: true,
      finalPlaces,
      finalActors,
      discoveredPlaceId: discoveredRec?.id ?? null,
      discoveredPlaceLabel: discoveredRec?.label ?? null,
      zipBytes: rawZip.length,
      pkHeader: true,
      rawContainsPlaintext: false,
      decryptedText,
    }))
  } finally {
    sqlite.close()
  }
}

const [, , cmd, ...args] = process.argv
if (cmd === 'prepare-providers') {
  await cmdPrepareProviders(resolve(args[0]), resolve(args[1]))
} else if (cmd === 'seed-2a1') {
  await cmdSeed2A1(resolve(args[0]), resolve(args[1]))
} else if (cmd === 'seed-2a2') {
  await cmdSeed2A2(resolve(args[0]), args[1] as 'h01' | 'h03')
} else if (cmd === 'seed-2a3') {
  await cmdSeed2A3(resolve(args[0]))
} else if (cmd === 'verify-diary-cipher') {
  cmdVerifyDiaryCipher(resolve(args[0]), args[1] ?? '')
} else if (cmd === 'inspect-2a1') {
  cmdInspect2A1(resolve(args[0]), resolve(args[1]), args[2] ?? '')
} else {
  throw new Error(`Unknown stage2a-seed-helper command: ${cmd}`)
}
