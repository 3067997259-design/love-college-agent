import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { appendFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import JSZip from 'jszip'
import { newBook, openBook, root, start } from './world-book-fixture.mjs'
import { openSettings } from './runtime-env.mjs'

const day = '2026-01-05'
const output = join(root, 'test-results/world-book/01')
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const journal = async profile => {
  const folder = join(profile, 'journals')
  const owners = await readdir(folder)
  assert.equal(owners.length, 1)
  return join(folder, owners[0], day + '.jsonl')
}
const legacy = {
  dayKey: day, userSchedule: 'auto', locationId: 'room', settledUntilMs: start, agenda: [],
  outings: [{ id: 'old-visit', place: 'coast', startsAtMs: start - 3600000, returnsAtMs: start,
    acquiredAtMs: start - 600000, item: 'shell', status: 'returned', settledAtMs: start, offline: false }],
  items: [{ id: 'old-shell', outingId: 'old-visit', dayKey: day, place: 'coast', kind: 'shell',
    acquiredAtMs: start - 600000, display: 'desk' }],
}
const empty = state => {
  assert.equal(state.clock.nowMs, start)
  assert.equal(state.messages.length, 0)
  assert.deepEqual(state.life.items, [])
  assert.deepEqual(state.life.outings, [])
}

async function roundTrip() {
  const source = await newBook(), destination = await newBook()
  assert.notEqual(source.data, destination.data)
  const file = join(source.data, 'legacy.lca-save')
  let win = await openBook(source)
  try {
    empty(await win.snapshot())
    await win.close()
    const path = await journal(source.profile)
    const rows = (await readFile(path, 'utf8')).trim().split('\n').map(JSON.parse)
    // Simulate the pre-pack wire format only inside this closed, fresh profile.
    const line = JSON.stringify({ type: 'life/state', view: legacy, seq: rows.at(-1).seq + 1, version: 1, atMs: start }) + '\n'
    await appendFile(path, line)
    const prefix = await readFile(path)
    win = await openBook(source)
    const before = await win.snapshot()
    assert.equal(before.life.outings[0].place, 'lca.place.coast')
    assert.equal(before.life.items[0].id, 'old-shell')
    assert.equal(before.life.items[0].instance, undefined)
    await win.app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, file)
    await win.send({ type: 'backup.export' })
    await win.until(s => s.backup.status === 'exported', 'export')
    const bytes = await readFile(file)
    const zip = await JSZip.loadAsync(bytes, { checkCRC32: true })
    const manifest = JSON.parse(await zip.file('manifest.json').async('string'))
    assert.equal(manifest.formatVersion, 2)
    assert.equal(manifest.source, 'fake')
    let expanded = 0
    for (const entry of manifest.files) {
      const contents = await zip.file(entry.path).async('nodebuffer')
      assert.equal(digest(contents), entry.sha256)
      assert.equal(contents.length, entry.bytes)
      expanded += entry.bytes
    }
    const entry = manifest.files.find(f => f.path.startsWith('journals/') && f.path.endsWith(day + '.jsonl'))
    const archived = await zip.file(entry.path).async('nodebuffer')
    assert.ok(archived.subarray(0, prefix.length).equals(prefix))
    await win.close()
    win = await openBook(destination)
    empty(await win.snapshot())
    await win.app.evaluate(({ dialog, app }, archive) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [archive] })
      app.relaunch = () => {}
    }, file)
    await openSettings(win.page)
    await win.send({ type: 'backup.import' })
    await win.until(s => s.backup.status === 'awaiting-confirmation', 'stage')
    const confirm = win.page.getByRole('alertdialog', { name: '恢复私人存档确认' }).getByRole('button', { name: '备份当前数据并恢复' })
    await confirm.waitFor()
    await Promise.all([win.app.waitForEvent('close'), confirm.click()])
    await win.close()
    win = await openBook(destination)
    const restored = await win.snapshot()
    assert.equal(restored.backup.status, 'restored')
    const safety = await JSZip.loadAsync(await readFile(join(destination.profile, 'backups', 'pre-restore-' + restored.backup.safetyBackupId + '.lca-save')), { checkCRC32: true })
    assert.ok(safety.file('manifest.json'))
    assert.ok(!(await safety.file(entry.path).async('string')).includes('old-shell'))
    const verify = async state => {
      assert.deepEqual(state.life.outings, before.life.outings)
      assert.deepEqual(state.life.items, before.life.items)
      const current = await readFile(await journal(destination.profile))
      assert.ok(current.subarray(0, archived.length).equals(archived))
    }
    await verify(restored)
    await win.close()
    win = await openBook(destination)
    const after = await win.snapshot()
    await verify(after)
    return { version: manifest.formatVersion, files: manifest.files.length, archiveBytes: bytes.length, payloadBytes: expanded,
      journalBytes: archived.length, normalizedHash: digest(JSON.stringify([after.life.outings, after.life.items])),
      originalBytesPreserved: true, safetyArchive: true, restart: true }
  } finally { await win.close() }
}

const probe = name => execFileSync(process.execPath, ['docs/research/evidence/world-' + name + '-20261213.mjs'],
  { cwd: root, encoding: 'utf8' }).trim().split(/\r?\n/).map(JSON.parse)
await mkdir(output, { recursive: true })
const runs = []
for (let i = 1; i <= 2; i++) {
  runs.push(await roundTrip())
  console.log('Verified isolated archive round trip', i)
}
assert.equal(runs[0].normalizedHash, runs[1].normalizedHash)
const visual = probe('scene-continuity')
const life = probe('life-bytes')
assert.equal(life.at(-1).trips, 365)
assert.equal(life.at(-1).day, 365)
const report = { synthetic: true, frozenAt: start, runs, visual, life }
await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n')
console.log(JSON.stringify({ runs, visual, annual: life.at(-1) }))
