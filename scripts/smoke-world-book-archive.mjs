import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile, open, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { newBook, openBook, root, start } from './world-book-fixture.mjs'
import { openSettings } from './runtime-env.mjs'

const output = join(root, 'test-results/world-book/03')
await mkdir(output, { recursive: true })
const hash = data => createHash('sha256').update(data).digest('hex')
const day = '2026-01-05'
const source = await newBook(), destination = await newBook()
const archive = join(source.data, 'large.lca-save')
const bookFolder = async profile => {
  const base = join(profile, 'journals'), owners = await readdir(base)
  assert.equal(owners.length, 1)
  return join(base, owners[0])
}
const pages = new Map()
let win = await openBook(source)
const wait = async status => {
  for (let i = 0; i < 960; i++) {
    const { backup } = await win.snapshot()
    if (backup.status === status) return backup
    assert.notEqual(backup.status, 'failed', JSON.stringify(backup.error))
    await new Promise(done => setTimeout(done, 250))
  }
  throw new Error('Timed out waiting for ' + status)
}

try {
  await win.close()
  const folder = await bookFolder(source.profile)
  const [header] = (await readFile(join(folder, day + '.jsonl'), 'utf8')).split('\n').map(line => line && JSON.parse(line))
  // Valid JSON whitespace with reproducible entropy crosses all three ZIP limits.
  // Only the closed synthetic profile gets these pages. Keep every byte for comparison.
  let seed = 325
  const padding = Buffer.alloc(300 * 1024)
  for (let i = 0; i < padding.length; i++) {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    padding[i] = [32, 9, 13][(seed >>> 0) % 3]
  }
  for (let i = 2001; i > 0; i--) {
    const atMs = start - i * 86400000, name = new Date(atMs).toISOString().slice(0, 10) + '.jsonl'
    const first = { ...header, atMs, sessionId: '00000000-0000-4000-8000-' + String(i).padStart(12, '0') }
    const data = Buffer.concat([Buffer.from(JSON.stringify(first)), padding, Buffer.from('\n' + JSON.stringify({
      version: 1, type: 'life/checkpoint', seq: 2, atMs,
    }) + '\n')])
    await writeFile(join(folder, name), data, { flag: 'wx' })
    pages.set(name, hash(data))
  }
  console.log('Prepared 2,001 closed historical pages.')
  win = await openBook(source)
  await win.app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, archive)
  await win.send({ type: 'backup.export' })
  const exported = await wait('exported'), capacity = exported.capacity
  assert.equal(capacity.formatVersion, 3)
  assert.ok(capacity.fileCount > 2000 && capacity.unpackedBytes > 512 * 1024 ** 2 && capacity.archiveBytes > 128 * 1024 ** 2)
  assert.equal(capacity.archiveBytes, (await stat(archive)).size)
  const active = await readFile(join(folder, day + '.jsonl'))
  console.log('Exported', capacity)
  await win.close()

  win = await openBook(destination)
  const prior = await readFile(join(await bookFolder(destination.profile), day + '.jsonl'))
  await win.app.evaluate(({ dialog, app }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
    app.relaunch = () => {}
  }, archive)
  await openSettings(win.page)
  const stages = () => readdir(join(destination.profile, '.backup-staging')).catch(error => { if (error.code === 'ENOENT') return []; throw error })
  const before = await stages()
  await win.page.getByRole('button', { name: '检查存档容量…' }).click()
  await win.page.getByText(/仅预检容量/).waitFor({ timeout: 10000 })
  assert.deepEqual((await win.snapshot()).backup.capacity, capacity)
  assert.deepEqual(await stages(), before)
  assert.equal((await win.snapshot()).backup.restoreId, undefined)
  console.log('Read-only inspection passed.')
  await win.send({ type: 'backup.import' })
  const preview = await wait('awaiting-confirmation')
  assert.equal(preview.incoming.pageCount, pages.size + 1)
  assert.deepEqual(preview.capacity, capacity)
  const confirm = win.page.getByRole('alertdialog', { name: '恢复私人存档确认' }).getByRole('button', { name: '备份当前数据并恢复' })
  await Promise.all([win.app.waitForEvent('close', { timeout: 90000 }), confirm.click()])
  await win.close()
  win = await openBook(destination)
  const restored = (await win.snapshot()).backup
  assert.equal(restored.status, 'restored')
  assert.equal(restored.archiveId, exported.archiveId)
  const safetyFile = join(destination.profile, 'backups', 'pre-restore-' + restored.safetyBackupId + '.lca-save')
  const safety = await open(safetyFile, 'r')
  try {
    const prefix = Buffer.alloc(2)
    await safety.read(prefix, 0, 2, 0)
    assert.equal(prefix.toString('ascii'), 'PK')
  } finally { await safety.close() }
  const priorPath = join(destination.profile, '.backup-staging', preview.restoreId, 'rollback', 'journals', (await readdir(join(destination.profile, 'journals')))[0], day + '.jsonl')
  assert.ok((await readFile(priorPath)).subarray(0, prior.length).equals(prior))
  const target = await bookFolder(destination.profile)
  assert.deepEqual((await readdir(target)).sort(), [...pages.keys(), day + '.jsonl'])
  for (const [name, digest] of pages) assert.equal(hash(await readFile(join(target, name))), digest, name)
  assert.ok((await readFile(join(target, day + '.jsonl'))).subarray(0, active.length).equals(active))
  await win.close()
  win = await openBook(destination)
  assert.equal((await win.snapshot()).backup.archiveId, exported.archiveId)
  assert.ok((await readFile(join(target, day + '.jsonl'))).subarray(0, active.length).equals(active))
  const report = { synthetic: true, capacity, readOnlyInspection: true, safetyBackup: true, preimagePreserved: true,
    historicalPagesChecked: pages.size, activePrefixPreserved: true, secondStartup: true }
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report))
} finally { await win.close() }
