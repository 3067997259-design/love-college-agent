import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { root, openBook, start } from './world-book-fixture.mjs'
import { cards, click, lab, latest, openAlbum, readPlate, restoreBook, saveBook, sha, withBookstore } from './world-visual-fixture.mjs'

const dir = join(root, 'test-results/visual-persist-01')
await mkdir(dir, { recursive: true })
const book = await withBookstore()
let win = await openBook(lab(book, 'A'))
const top = async () => (await cards(win))[0]
async function observeReaderPolicy(page) {
  // Launch can finish before Playwright attaches. Observe a full load, then
  // leave the listener in place while opening the image and its zoom dialog.
  await page.addInitScript(() => {
    window.__plateCsp = []
    document.addEventListener('securitypolicyviolation', e => window.__plateCsp.push({
      directive: e.effectiveDirective, kind: e.blockedURI.split(':')[0],
    }))
  })
  await page.reload()
  await page.locator('.plate-tab').waitFor({ state: 'visible', timeout: 8000 })
}
async function checkReaderPolicy(page) {
  assert.deepEqual(await page.evaluate(() => window.__plateCsp), [], 'book renderer CSP on load and full image display')
}
async function frame(name, zoom, width, height) {
  const img = win.page.locator(zoom ? '.plate-zoom[open] img' : '.plate-window img')
  await img.evaluate(img => img.decode(), undefined, { timeout: 5000 })
  const box = await img.evaluate(el => {
    const { x, y, width, height } = el.getBoundingClientRect()
    const w = el.naturalWidth, h = el.naturalHeight
    const ratio = Math.min(width / w, height / h)
    return { w, h, fit: getComputedStyle(el).objectFit, left: x + (width - ratio * w) / 2,
      top: y + (height - ratio * h) / 2, width: w * ratio, height: h * ratio, port: [innerWidth, innerHeight] }
  })
  assert.deepEqual([box.w, box.h, box.fit], [width, height, 'contain'])
  assert.ok(box.left >= 0 && box.top >= 0 && box.left + box.width <= box.port[0] && box.top + box.height <= box.port[1])
  // Inspect the screen pixels rather than just rechecking the source PNG.
  const shot = await win.page.screenshot({ path: join(dir, name + '.png'), scale: 'css' })
  const marks = await win.page.evaluate(async ({ base64, box }) => {
    const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0))
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const ctx = canvas.getContext('2d')
    ctx.drawImage(bitmap, 0, 0)
    const { left: x, top: y, width: w, height: h } = box
    const d = Math.min(w, h) * .06
    return [[x + d, y + d], [x + w - d, y + d], [x + d, y + h - d], [x + w - d, y + h - d],
      [x + w / 2, y + h / 2]].map(([px, py]) => Array.from(ctx.getImageData(px, py, 1, 1).data).slice(0, 3))
  }, { base64: shot.toString('base64'), box })
  const colors = [[197, 87, 70], [56, 118, 116], [229, 177, 80], [84, 62, 103], [216, 115, 84]]
  assert.ok(marks.every((rgb, i) => rgb.every((v, c) => Math.abs(v - colors[i][c]) < 8)), JSON.stringify({ marks, box }))
  console.log('A1', name, box.port, '5/5 visible', sha(shot))
  return box.width
}
const archive = join(book.data, 'album.lca-save')
let archiveId, kept, hidden, trip
try {
  await observeReaderPolicy(win.page)
  trip = await latest(win)
  assert.equal((await top()).status, 'candidate')
  await openAlbum(win)
  const width = await frame('wide', false, 960, 480)
  await click(win, '放大')
  assert.ok(await frame('wide-zoom', true, 960, 480) > width)
  await click(win, '返回画页')
  await checkReaderPolicy(win.page)
  await click(win, '选入本书')
  assert.equal((await top()).status, 'selected')
  kept = await readPlate(win, (await top()).viewToken)
  assert.ok(kept.ok)
  await click(win, '回到当前页')
  assert.deepEqual(await latest(win), trip)
  await win.close()
  win = await openBook(lab(book, 'B'))
  const firstWindow = await win.app.browserWindow(win.page)
  await firstWindow.evaluate(w => { w.unmaximize(); w.setSize(960, 650) })
  await win.page.waitForFunction(() => innerWidth <= 1100, undefined, { timeout: 4000 })
  await openAlbum(win)
  const portrait = await frame('narrow', false, 480, 800)
  await click(win, '放大')
  assert.ok(await frame('narrow-zoom', true, 480, 800) > portrait)
  await win.page.keyboard.press('Escape')
  await click(win, '不采用')
  assert.equal((await cards(win)).length, 1)
  assert.equal((await top()).status, 'selected')
  assert.deepEqual(await readPlate(win, (await top()).viewToken), kept)
  await win.close()
  win = await openBook(lab(book, 'C'))
  await openAlbum(win)
  await click(win, '选入本书')
  assert.deepEqual((await cards(win)).map(c => c.status), ['selected', 'previous'])
  const c = await top()
  hidden = await readPlate(win, c.viewToken)
  assert.notDeepEqual(hidden, kept)
  assert.ok(hidden.ok)
  await click(win, '隐藏')
  assert.ok((await top()).hidden)
  assert.equal((await readPlate(win, c.viewToken)).ok, false)
  assert.equal((await readPlate(win, (await top()).viewToken)).ok, false)
  await click(win, '下一幅 ›')
  await frame('previous', false, 960, 480)
  assert.deepEqual(await readPlate(win, (await cards(win))[1].viewToken), kept)
  assert.deepEqual(await latest(win), trip)
  console.log('PASS A2 first retained, second rejected, third hidden, old and hidden grants refused', kept, hidden)
  await win.close()
  delete book.env.LCA_VISUAL_LAB
  delete book.env.LCA_VISUAL_FIXTURES
  win = await openBook(book)
  assert.deepEqual((await cards(win)).map(c => c.hidden), [true, false])
  assert.deepEqual(await readPlate(win, (await cards(win))[1].viewToken), kept)
  archiveId = await saveBook(win, archive)
} finally { await win.close() }

const archived = await readFile(archive)
win = (await restoreBook(archive, archiveId, start + 86400000)).win
try {
  await observeReaderPolicy(win.page)
  const rows = await cards(win)
  assert.deepEqual(rows.map(c => c.hidden), [true, false])
  assert.ok(rows.every(c => c.historical))
  await openAlbum(win)
  assert.equal(await win.page.locator('.plate-window img').count(), 0)
  assert.equal((await readPlate(win, rows[0].viewToken)).ok, false)
  await click(win, '下一幅 ›')
  await frame('restored', false, 960, 480)
  await checkReaderPolicy(win.page)
  assert.deepEqual(await readPlate(win, rows[1].viewToken), kept)
  assert.deepEqual(await latest(win), trip)
  assert.equal(sha(await readFile(archive)), sha(archived))
  console.log('PASS A4 historical only, restored bytes match, original unchanged', archived.length, sha(archived))
} finally { await win.close() }
