import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeRenderInstall } from '../../scripts/fixtures/fake-render-root'
import { rc1AisleEvidence, rc1CompiledPlan, rc1DefaultTarget } from '../../scripts/fixtures/visual-scenes'
import { openArtifactBudget } from '../../src/main/artifacts/budget'
import { createManualClock } from '../../src/main/clock'
import { openRc1Queue, type LiveSlotState } from '../../src/main/world/atelier/rc1-queue'
import {
  assertInstallRootUnchanged, createRenderCliClient, verifyAtelierInstallRoot, verifyAtelierWorkspace,
} from '../../src/main/world/atelier/render-cli'
import { createIllustrationAlbum } from '../../src/main/world/illustrations'
import type { Rc1Target } from '../../src/shared/atelier-rc1'

const owner = { userId: 'local-user', characterId: 'default-character' }
const rc1Dir = join(import.meta.dirname, '../../scripts/fixtures/atelier-rc1')
const fixtures = JSON.parse(readFileSync(join(rc1Dir, 'fixtures.json'), 'utf8'))

const cleanup: Array<() => void> = []
afterEach(() => {
  for (const fn of cleanup.splice(0)) fn()
})

function makeTempWork() {
  const dir = mkdtempSync(join(tmpdir(), 'lca-a3-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

describe('V04-A3 trust boundary, fake Windows Render subprocess & fault matrix', () => {
  it('runs through a Windows directory with Chinese, spaces and &; verifies exact argv, UTF-8 stdin EOF and ambient env stripping', async () => {
    const work = makeTempWork()
    const installRoot = join(work, '画室 联调 & root')
    const ledgerDir = join(work, 'external-ledger')
    const fake = createFakeRenderInstall({ installRoot, ledgerDir })

    const verified = verifyAtelierInstallRoot(installRoot)
    expect(verified.ok).toBe(true)
    if (!verified.ok) return

    // Pollute parent env and verify child NEVER inherits it!
    const prevHome = process.env.ATELIER_V2_HOME
    const prevPy = process.env.PYTHONPATH
    const prevProxy = process.env.HTTP_PROXY
    process.env.ATELIER_V2_HOME = 'C:\\polluted\\atelier'
    process.env.PYTHONPATH = 'C:\\polluted\\py'
    process.env.HTTP_PROXY = 'http://127.0.0.1:9999'
    cleanup.push(() => {
      if (prevHome === undefined) delete process.env.ATELIER_V2_HOME; else process.env.ATELIER_V2_HOME = prevHome
      if (prevPy === undefined) delete process.env.PYTHONPATH; else process.env.PYTHONPATH = prevPy
      if (prevProxy === undefined) delete process.env.HTTP_PROXY; else process.env.HTTP_PROXY = prevProxy
    })

    const client = createRenderCliClient({ root: verified.root })
    const cap = await client.capabilities(new AbortController().signal)
    expect(cap.ok).toBe(true)
    if (!cap.ok) return
    expect(cap.value.target).toEqual(rc1DefaultTarget)

    const invs = fake.readInvocations()
    expect(invs).toHaveLength(1)
    expect(invs[0].cwd.toLowerCase()).toBe(verified.root.rootPath.toLowerCase())
    expect(invs[0].rawPythonArgv.slice(0, 5)).toEqual(['-I', '-B', '-X', 'utf8', 'v2\\render.py'])
    expect(invs[0].args).toEqual(['--capabilities', '--timeout', '5', '--json'])
    expect(invs[0].atelierV2Home).toBeNull()
    expect(invs[0].hasPythonPath).toBe(false)
    expect(invs[0].hasProxy).toBe(false)

    // Explicit verified isolated workspace override passes ONLY that workspace to child
    const wsDir = join(work, '隔离 工作区 & B')
    mkdirSync(wsDir, { recursive: true })
    const wsTarget: Rc1Target = {
      workspace_id: '22222222222222222222222222222222',
      release: 'V3',
      epoch: 1,
      mode: 'local',
    }
    fake.setControl({ workspacesByLower: { [wsDir.toLowerCase()]: { target: wsTarget } } })
    const wsClient = createRenderCliClient({ root: verified.root, workspacePath: wsDir })
    const wsCap = await wsClient.capabilities(new AbortController().signal)
    expect(wsCap.ok).toBe(true)
    if (!wsCap.ok) return
    expect(wsCap.value.target).toEqual(wsTarget)
    const inv2 = fake.readInvocations()[1]
    expect(inv2.atelierV2Home?.toLowerCase()).toBe(wsDir.toLowerCase())

    // Submit UTF-8 Chinese scene body via stdin + EOF
    const aislePlan = rc1CompiledPlan('aisle')
    if (aislePlan.kind !== 'ready') throw new Error('expected aisle ready')
    const sub = await client.submit('a'.repeat(32), aislePlan.body, new AbortController().signal)
    expect(sub.ok).toBe(true)
    if (!sub.ok) return
    expect(sub.value.http).toBe(202)
    expect(sub.value.job.target).toEqual(rc1DefaultTarget)
  })

  it('rejects real Atelier paths, relative/UNC paths, junctions/symlinks, and detects binary/script swap drift immediately', async () => {
    const work = makeTempWork()
    const realRoot = verifyAtelierInstallRoot('D:\\LCA-Atelier\\v2-m31')
    expect(realRoot.ok).toBe(false)
    if (!realRoot.ok) expect(realRoot.cause).toBe('real_atelier_forbidden')

    const realWs = verifyAtelierWorkspace('D:\\LCA-Atelier')
    expect(realWs.ok).toBe(false)
    if (!realWs.ok) expect(realWs.cause).toBe('real_atelier_forbidden')

    expect(verifyAtelierInstallRoot('relative\\dir').ok).toBe(false)
    expect(verifyAtelierInstallRoot('\\\\server\\share\\atelier').ok).toBe(false)

    // Junction / reparse point check
    const targetDir = join(work, 'real-fake-root')
    const junctionDir = join(work, 'junction-root')
    createFakeRenderInstall({ installRoot: targetDir, ledgerDir: join(work, 'led') })
    symlinkSync(targetDir, junctionDir, 'junction')
    const jCheck = verifyAtelierInstallRoot(junctionDir)
    expect(jCheck.ok).toBe(false)
    if (!jCheck.ok) expect(jCheck.cause).toBe('reparse_or_symlink_forbidden')

    // Script swap drift stops execution BEFORE spawning tampered render.py!
    const verified = verifyAtelierInstallRoot(targetDir)
    expect(verified.ok).toBe(true)
    if (!verified.ok) return
    const client = createRenderCliClient({ root: verified.root })
    appendFileSync(verified.root.renderPyPath, '\n// tampered\n', 'utf8')
    expect(assertInstallRootUnchanged(verified.root).ok).toBe(false)
    const afterTamper = await client.capabilities(new AbortController().signal)
    expect(afterTamper.ok).toBe(false)
    if (!afterTamper.ok) {
      expect(afterTamper.category).toBe('root_invalid')
      expect(afterTamper.cause).toBe('install_root_binary_changed')
    }
  })

  it('handles legacy exit 2, hang timeout kill, premature crash, corrupted stdout, wrong --out, and exit 5 terminal job preservation', async () => {
    const work = makeTempWork()
    const installRoot = join(work, 'fault-root')
    const ledgerDir = join(work, 'fault-ledger')
    const fake = createFakeRenderInstall({ installRoot, ledgerDir })
    const verified = verifyAtelierInstallRoot(installRoot)
    if (!verified.ok) throw new Error('expected valid root')
    const client = createRenderCliClient({
      root: verified.root,
      timeouts: { capabilitiesSec: 1, submitSec: 1, lookupSec: 1, statusSec: 1, imageSec: 2 },
      hardKillGraceMs: 200,
    })

    // 1. Legacy old client -> exit 2 unknown option
    fake.setControl({ legacyOldClient: true })
    const leg = await client.capabilities(new AbortController().signal)
    expect(leg.ok).toBe(false)
    if (!leg.ok) {
      expect(leg.exitCode).toBe(2)
      expect(leg.category).toBe('input_invalid')
    }
    fake.setControl({ legacyOldClient: false })

    // 2. Hang timeout -> killed cleanly within ~1.2s
    fake.setControl({ hangMs: 25_000 })
    const hung = await client.capabilities(new AbortController().signal)
    expect(hung.ok).toBe(false)
    if (!hung.ok) {
      expect(hung.category).toBe('timeout')
      expect(hung.exitCode).toBe(6)
    }
    fake.setControl({ hangMs: 0 })

    // 3. Premature crash (exit 139, empty stdout)
    fake.setControl({ crashImmediately: true, crashExitCode: 139 })
    const crashed = await client.capabilities(new AbortController().signal)
    expect(crashed.ok).toBe(false)
    if (!crashed.ok) expect(crashed.category).toBe('receipt_or_io')
    fake.setControl({ crashImmediately: false })

    // 4. All corrupted stdout modes
    for (const mode of ['empty', 'multiline', 'mixed', 'dup-key', 'oversized'] as const) {
      fake.setControl({ corruptStdout: mode })
      const bad = await client.capabilities(new AbortController().signal)
      expect(bad.ok).toBe(false)
      if (!bad.ok) expect(bad.category).toBe('receipt_or_io')
    }
    fake.setControl({ corruptStdout: null })

    // 5. Outer/inner contradiction on submit
    const aislePlan = rc1CompiledPlan('aisle')
    if (aislePlan.kind !== 'ready') throw new Error('expected aisle')
    fake.setControl({ corruptStdout: 'bad-outer-inner', submitImmediateTerminal: true })
    const contra = await client.submit('b'.repeat(32), aislePlan.body, new AbortController().signal)
    expect(contra.ok).toBe(false)
    if (!contra.ok) {
      expect(contra.category).toBe('receipt_or_io')
      expect(contra.cause).toBe('outer_inner_state_mismatch')
    }
    fake.setControl({ corruptStdout: null })

    // A successful process cannot override contradictory HTTP or order identity.
    fake.setControl({ corruptStdout: 'bad-http' })
    expect((await client.capabilities(new AbortController().signal)).ok).toBe(false)
    const key = 'b'.repeat(32)
    expect((await client.lookup(key, aislePlan.body, new AbortController().signal)).ok).toBe(false)
    fake.setControl({ corruptStdout: 'bad-key', terminalState: 'failed' })
    const wrongKey = await client.submit('e'.repeat(32), aislePlan.body, new AbortController().signal)
    expect(wrongKey.ok).toBe(false)
    if (!wrongKey.ok) expect(wrongKey.knownId).toBeUndefined()
    fake.setControl({ corruptStdout: null })

    // 6. Exit 5 terminal no image preserves verified job + recordedState!
    fake.setControl({ submitImmediateTerminal: true, terminalState: 'failed-recorded-delivered' })
    const term = await client.submit('c'.repeat(32), aislePlan.body, new AbortController().signal)
    expect(term.ok).toBe(false)
    if (!term.ok) {
      expect(term.exitCode).toBe(5)
      expect(term.category).toBe('terminal_no_image')
      expect(term.job?.state).toBe('failed')
      expect(term.job?.recordedState).toBe('delivered')
      expect(term.knownId).toBe(term.job?.id)
    }

    // 7. Wrong --out path returned by worker -> rejected!
    fake.setControl({ submitImmediateTerminal: true, terminalState: 'delivered', imageFault: 'wrong-path' })
    const okSub = await client.submit('d'.repeat(32), aislePlan.body, new AbortController().signal)
    expect(okSub.ok).toBe(true)
    if (!okSub.ok) return
    const imgOut = join(work, 'claimed.png')
    const wrongImg = await client.image(okSub.value.job.id, okSub.value.job, imgOut, new AbortController().signal)
    expect(wrongImg.ok).toBe(false)
    if (!wrongImg.ok) expect(wrongImg.category).toBe('receipt_or_io')
    fake.setControl({ imageFault: null, corruptStdout: 'missing-job' })
    const incomplete = await client.image(okSub.value.job.id, okSub.value.job, join(work, 'missing.png'), new AbortController().signal)
    expect(incomplete.ok).toBe(false)
  })

  it('replays the exact A2 fixtures.sequence through openRc1Queue + real fake Render subprocess across restart', async () => {
    const work = makeTempWork()
    const installRoot = join(work, '演练 画室 & V04A')
    const ledgerDir = join(work, 'seq-ledger')
    const lcaRoot = join(work, 'lca-book')
    const fake = createFakeRenderInstall({
      installRoot,
      ledgerDir,
      initialControl: {
        sequenceOverride: {
          submitJob: fixtures.sequence[0].body,
          lookupJob: fixtures.sequence[1].body,
          statusJob: fixtures.sequence[2].body,
          pngBase64: fixtures.sequence[3].base64,
          dropSubmitReceipt: true,
        },
      },
    })
    const verified = verifyAtelierInstallRoot(installRoot)
    if (!verified.ok) throw new Error('expected valid root')

    const aislePlan = rc1CompiledPlan('aisle')
    if (aislePlan.kind !== 'ready') throw new Error('expected aisle')
    const aisleEvidence = rc1AisleEvidence()
    const clock = createManualClock(Date.parse('2026-12-17T02:00:00.000Z'))
    let liveSlot: LiveSlotState = {
      book: aisleEvidence.source.origin.book, worldId: 'demo', branchId: 'main', slotId: 'slot-library-aisle',
      eventId: 'evt-02', sceneId: 'library-aisle', revision: 3, intentGen: 1,
    }

    const openSession = () => {
      const budget = openArtifactBudget({ root: join(lcaRoot, 'budget'), clock, atomic: fn => fn() })
      if (budget.policy().dailyCalls < 16) budget.configure({ dailyCalls: 16, dailyMaximum: null })
      const album = createIllustrationAlbum({
        root: lcaRoot, clock, owner, review: true, blocked: () => false,
        title: scene => scene.book === aisleEvidence.source.origin.book ? '图书馆' : null,
      })
      const client = createRenderCliClient({ root: verified.root })
      const queue = openRc1Queue({
        root: lcaRoot, owner, clock, budget, album, client, plateSource: 'atelier-local',
        liveSlot: () => liveSlot,
        allowsSource: scene => scene.book === aisleEvidence.source.origin.book,
        blocked: () => false,
        changed: () => {},
        autoSchedule: false,
      })
      return { queue, album, close: () => { queue.close(); album.close() } }
    }

    // T+0: submit with dropped receipt via real subprocess
    const s1 = openSession()
    s1.queue.enable()
    const submitted = await s1.queue.submitIntent({
      intent: { ...liveSlot },
      scene: aislePlan.compiled.snapshot.scene,
      perspective: 'first_person',
      body: aislePlan.body,
      target: rc1DefaultTarget,
      sourceCoord: 'journal:a3',
      authVersion: 'auth-v1',
      explicitKey: fixtures.key,
      manualSchedule: true,
    })
    expect(submitted.state).toBe('needs_lookup')
    expect(submitted.runId).toBeNull()

    // Advance slot to rev 4 & restart LCA
    liveSlot = { ...liveSlot, revision: 4 }
    s1.close()

    // T+60: reopen & lookup via subprocess -> sequence[1] running
    const s2 = openSession()
    const lookedUp = await s2.queue.reconcileOrder(submitted.orderId, { manualSchedule: true })
    expect(lookedUp.runId).toBe(fixtures.sequence[1].body.id)
    expect(lookedUp.state).toBe('running')

    // T+120: status -> sequence[2] delivered -> claim 69-byte PNG via subprocess -> historical-late rev 3!
    const finished = await s2.queue.reconcileOrder(submitted.orderId, { manualSchedule: true })
    expect(finished.state).toBe('ready')
    expect(finished.placement).toBe('historical-late')
    expect(finished.lateReason).toBe('revision-superseded')
    const card = s2.album.view('book')!.cards[0]
    expect(card.source).toBe('atelier-local')
    expect(card.placement).toBe('historical-late')
    expect(card.sceneRevision).toBe(3)
    expect(fake.readLedger().counters).toMatchObject({ submit: 1, accepted: 1, lookup: 1, status: 1, image: 1 })
    s2.close()
  })
})
