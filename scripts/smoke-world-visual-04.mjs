// End-to-end test of the *offline* packet. All review input and BrowserWindow
// state are synthetic and separate from the new, untouched kit for the author.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { _electron } from 'playwright'
import electronPath from 'electron'
import { runtimeEnv, testDataRoot } from './runtime-env.mjs'
import { markedPng } from '../src/main/developer/illustration-png.ts'

const root = realpathSync.native(resolve(import.meta.dirname, '..'))
const dir = join(root, 'test-results', 'visual-persist-02')
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
function cli(args, expected = 0) {
  const call = spawnSync(process.execPath, [join(root, 'scripts/world-visual-04.mjs'), ...args],
    { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 30000 })
  assert.equal(call.status, expected, call.stderr)
  return call.stdout.trim()
}
const summary = cli([])
console.log(summary)
const receipt = JSON.parse(summary.slice(summary.indexOf('{')))
assert.match(receipt.kit, /^v04-[a-zA-Z0-9]{6}$/)
const folder = join(dir, receipt.kit)
assert.equal(realpathSync.native(folder), folder)
const read = name => JSON.parse(readFileSync(join(folder, name + '.json'), 'utf8'))
const kit = read('manifest')
assert.equal(kit.kitHash, receipt.kitHash)
for (const card of kit.cards) {
  const bytes = readFileSync(join(folder, 'requests', card.id + '.json'))
  assert.equal(sha256(bytes), card.bodyHash)
  assert.equal(bytes.length, card.bytes)
}
assert.equal(cli(['--live'], 1), '')
assert.equal(cli(['--check', '../secrets'], 1), '')
const separate = mkdtempSync(join(dir, 'v04-'))
const review = join(separate, 'review')
mkdirSync(review)
writeFileSync(join(separate, 'synthetic-fixture.txt'), 'Offline CLI smoke input only. No Atelier connection.\n', { flag: 'wx' })
const card = kit.cards[2], key = 'offline-only-example', id = 'b'.repeat(32), release = 'V9'
const png = markedPng(120, 70, 1, true)
const write = (name, value) => writeFileSync(join(review, name + '.json'), JSON.stringify(value), { flag: 'wx' })
write('expected', { ...read('expected.template'), caseId: card.id, expectedBodyHash: card.bodyHash, expectedKeyHash: sha256(key),
  expectedRelease: release, reportedActions: 0 })
write('order', { key, body: card.payload })
function check(expected, exitCode = 2) {
  const json = cli(['--check', basename(separate)], exitCode)
  assert.doesNotMatch(json, /offline-only|NEVER_READ|\.png|request|person:|[A-Z]:\\/u)
  const result = JSON.parse(json)
  assert.deepEqual([result.submit, result.mayAdopt, result.cost, result.code], [false, false, null, expected])
  return result
}
check('no-receipt')
write('accepted', { key, id, release, http: 202, state: 'queued' })
check('check-original')
const common = { ok: true, http: 200, id, release, state: 'delivered' }
write('status', { ...common, ready: true })
check('claim-original')
write('delivery', { ...common, path: 'NEVER_READ', width: 120, height: 70, sha256: sha256(png) })
check('invalid')
writeFileSync(join(review, 'candidate.png'), png, { flag: 'wx' })
assert.equal(check('verified-files', 0).originalHash, sha256(png))
console.log('PASS V04 offline CLI rejected live/path flags; stopped on missing evidence; checked original delivery without lookup')

const parent = testDataRoot(root)
mkdirSync(parent, { recursive: true })
const data = mkdtempSync(join(parent, 'visual-sheet-'))
const host = join(data, 'viewer.cjs')
writeFileSync(host, [
  "const {app, BrowserWindow, session} = require('electron')",
  "app.setPath('userData', __dirname)",
  'app.whenReady().then(() => {',
  "  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({cancel: !d.url.startsWith('file:')}))",
  '  const win = new BrowserWindow({show:false,width:1160,height:860,webPreferences:{offscreen:true,backgroundThrottling:false,sandbox:true,contextIsolation:true,nodeIntegration:false}})',
  "  win.loadURL(process.env.LCA_TEST_SHEET)",
  '})',
].join('\n'), { flag: 'wx' })
const url = pathToFileURL(join(folder, 'index.html')).href
const app = await _electron.launch({ executablePath: electronPath, args: ['--user-data-dir=' + data, host],
  env: { ...runtimeEnv(root), LCA_TEST_SHEET: url }, timeout: 30000 })
try {
  const page = await app.firstWindow()
  await page.waitForURL(url)
  assert.equal(await page.locator('article').count(), 7)
  assert.equal(await page.locator('input, form, button, iframe, script, img').count(), 0)
  assert.deepEqual(await page.locator('a[download]').evaluateAll(links => links.map(a => a.getAttribute('href'))),
    kit.cards.map(c => 'requests/' + c.id + '.json'))
  assert.equal(await page.evaluate(() => window.lca === undefined && window.require === undefined), true)
  const fits = async () => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  await fits()
  const shot = await app.evaluate(async ({ BrowserWindow }) => {
    const image = await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true })
    return image.toPNG().toString('base64')
  })
  assert.ok(shot.length > 12000)
  writeFileSync(join(folder, 'review.png'), Buffer.from(shot, 'base64'), { flag: 'wx' })
  await page.locator('details summary').first().click()
  assert.equal(await page.locator('details pre').first().isVisible(), true)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(375, 788))
  await page.waitForFunction(() => innerWidth <= 400, undefined, { timeout: 5000 })
  await fits()
  assert.ok((await page.locator('section').last().innerText()).includes('同名参考'))
  console.log('PASS V04 seven local requests, no active content, readable at desktop and 375px')
} finally { await app.close() }
