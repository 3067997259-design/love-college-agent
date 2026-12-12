// Actual Electron + legacy journal + book/mini rendering, with fresh synthetic profiles only.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { appendFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright'
import electronPath from 'electron'
import { initializeTestBook, runtimeEnv, testDataRoot } from './runtime-env.mjs'

const root = resolve(import.meta.dirname, '..')
const output = resolve(process.argv[2] ?? join(root, 'test-results/world-goals/WB05/legacy-electron'))
await mkdir(output, { recursive: true })
const report = { ok: false, realServices: false, installedPackage: false, cases: [] }
const journalFiles = async folder => (await Promise.all((await readdir(folder, { withFileTypes: true })).map(async item =>
  item.isDirectory() ? journalFiles(join(folder, item.name)) : item.name.endsWith('.jsonl') ? [join(folder, item.name)] : []))).flat()
let instance
try {
  for (const spec of [
    { id: 'coast', place: 'coast', item: 'shell', canonical: 'lca.place.coast', name: '海岸' },
    { id: 'swing', place: 'swing', item: 'leaf', canonical: 'lca.place.swing', name: '秋千' },
    { id: 'missing', place: 'acme.place.pier', item: 'acme.place.pier.stone', canonical: 'acme.place.pier', name: '别处' },
  ]) {
    const data = join(testDataRoot(root), 'world-0a-' + randomUUID())
    const env = { ...runtimeEnv(root), LCA_DATA_DIR: data, LCA_PROVIDERS_FILE: join(data, 'absent-test-providers.json'), LCA_MCP_PORT: '0', LCA_CDP_PORT: '0' }
    const launch = async () => {
      instance = await _electron.launch({ executablePath: electronPath, args: [root], env, timeout: 30_000 })
      const page = await instance.firstWindow(); await initializeTestBook(page); return page
    }
    let page = await launch()
    const initial = await page.evaluate(() => window.lca.getSnapshot())
    await instance.close(); instance = undefined
    // Append a genuine old-format row only while this unique synthetic profile is closed.
    const journal = (await journalFiles(join(data, 'journals'))).sort().at(-1)
    const rows = (await readFile(journal, 'utf8')).trim().split('\n').map(JSON.parse), now = initial.clock.nowMs
    const view = { dayKey: initial.life.dayKey, userSchedule: 'rest', locationId: spec.place, settledUntilMs: now, agenda: [],
      outings: [{ id: 'legacy-away', place: spec.place, startsAtMs: now, returnsAtMs: now + 3600000, acquiredAtMs: now + 2100000, item: spec.item, status: 'away', settledAtMs: null, offline: false }],
      items: [{ id: 'legacy-item', outingId: 'earlier-visit', dayKey: initial.life.dayKey, place: spec.place, kind: spec.item, acquiredAtMs: now - 3600000, display: 'desk' }] }
    await appendFile(journal, JSON.stringify({ type: 'life/state', view, version: 1, seq: rows.at(-1).seq + 1, atMs: now }) + '\n')
    const prefix = await readFile(journal)
    page = await launch()
    const errors = []; page.on('pageerror', error => errors.push(String(error)))
    const state = await page.evaluate(() => window.lca.getSnapshot())
    assert.equal(state.life.locationId, spec.canonical)
    assert.equal(state.life.items[0].id, 'legacy-item')
    assert.equal(state.life.outings[0].source.packVersion, '0.0.0')
    if (spec.id === 'missing') {
      assert.equal(state.companion.awayArt, null)
      assert.match(await page.locator('.away-note').innerText(), /去别处了/)
      assert.equal(await page.locator('.away-scene').count(), 0)
    } else {
      await page.locator(`[data-art="${state.companion.awayArt.key}"]`).first().waitFor()
      assert.match(state.companion.awayArt.key, new RegExp('^' + spec.id + '-'))
      assert.ok((await page.locator('.away-caption').getAttribute('title')).includes(spec.name))
    }
    await page.screenshot({ path: join(output, spec.id + '-book.png') })
    const windowPromise = instance.waitForEvent('window')
    const ack = await page.evaluate(async () => { const s = await window.lca.getSnapshot(); return window.lca.dispatch({ type: 'window.mini', protocolVersion: 1, requestId: crypto.randomUUID(), epoch: s.epoch }) })
    assert.equal(ack.status, 'accepted')
    const mini = await windowPromise; mini.on('pageerror', error => errors.push(String(error)))
    await mini.locator('.mini-paper').waitFor()
    assert.equal(await mini.locator('.mini-tag').innerText(), `她去${spec.name}了`)
    const src = await mini.locator('.mini-paper image').first().getAttribute('href')
    assert.match(src, new RegExp(spec.id === 'missing' ? 'empty' : spec.id + '-'))
    await mini.screenshot({ path: join(output, spec.id + '-mini.png') })
    await instance.close(); instance = undefined
    const after = await readFile(journal)
    assert.ok(after.subarray(0, prefix.length).equals(prefix))
    const mixed = after.toString().trim().split('\n').map(JSON.parse)
    assert.ok(mixed.some(row => row.type === 'life/state' && row.view.locationId === spec.canonical && row.view.outings[0]?.source))
    assert.deepEqual(errors, [])
    report.cases.push({ id: spec.id, oldBytesPreserved: true, canonicalState: true, bookAndMini: true, errors })
  }
  report.ok = true
} catch (error) { report.error = error instanceof Error ? error.message : 'WORLD_0A_SMOKE_FAILED'; process.exitCode = 1 }
finally { await instance?.close(); await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n') }
console.log(JSON.stringify({ ...report, output }))
