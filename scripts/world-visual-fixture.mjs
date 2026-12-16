import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openSettings } from './runtime-env.mjs'
import { newBook, openBook, start } from './world-book-fixture.mjs'
import { tool, turn } from './world-book-turn.mjs'

export const minute = 60_000
export const coast = 'lca.place.coast'
export const shop = 'lca.place.bookstore'
export const sha = bytes => createHash('sha256').update(bytes).digest('hex')
export const setClock = (win, nowMs) => win.send({ type: 'developer.clock', nowMs, frozen: true })
export const setOffline = (book, nowMs) => writeFile(join(book.profile, 'clock.json'), JSON.stringify({ nowMs, frozen: true, rate: 1 }))
export const latest = async win => (await win.snapshot()).life.outings.at(-1)
export function tripRef(output) {
  const ref = output.match(/trip-[a-f0-9]{20}/)?.[0]
  assert.ok(ref, output.slice(0, 300))
  return ref
}
export const walk = (book, win, text, args, reply) => turn(book, win, text, [tool('life_outing', args)], reply)
export async function depart(book, win, place) {
  const title = place === shop ? '旧书店' : '海边'
  const plan = tripRef(await walk(book, win, '你想自己去' + title + '逛逛吗？',
    { action: 'propose', place, party: 'solo' }, '我也正想着去' + title + '。'))
  const trip = tripRef(await walk(book, win, '那出发吧。', { action: 'depart', target: plan, party: 'solo' }, '出门了。'))
  const state = await latest(win)
  assert.equal(state.status, 'away')
  assert.equal(state.place, place)
  assert.equal(state.attendance, undefined)
  assert.ok(state.visit.details.length)
  return trip
}
export async function withBookstore(at = start) {
  const book = await newBook()
  if (at !== start) await setOffline(book, at)
  const win = await openBook(book)
  try {
    assert.equal((await win.snapshot()).illustrations, undefined)
    await setClock(win, at + minute)
    await depart(book, win, shop)
    await setClock(win, (await latest(win)).returnsAtMs + minute)
    await win.until(s => s.life.outings.at(-1).status === 'returned', 'bookstore return')
    return book
  } finally { await win.close() }
}

export function lab(book, codes) {
  book.env.LCA_VISUAL_LAB = book.sceneId
  if (codes) book.env.LCA_VISUAL_FIXTURES = codes
  else delete book.env.LCA_VISUAL_FIXTURES
  return book
}
export const cards = async win => (await win.snapshot()).illustrations?.cards ?? []
export const button = (win, name) => win.page.getByRole('button', { name, exact: true })
export const click = (win, name) => button(win, name).click({ timeout: 6000 })
export async function openAlbum(win) {
  await win.page.locator('.plate-tab').click({ timeout: 6000 })
  await win.page.locator('.plate-album').waitFor({ timeout: 4000 })
}
export async function readPlate(win, token) {
  return win.page.evaluate(async token => {
    const first = await window.lca.readArtifact(token, 0)
    if (!first.ok) return first
    const bytes = new Uint8Array(first.totalBytes)
    let offset = 0
    while (offset < bytes.length) {
      const row = offset === 0 ? first : await window.lca.readArtifact(token, offset)
      if (!row.ok || row.ref.sha256 !== first.ref.sha256 || offset !== row.offset) throw new Error('invalid read')
      const chunk = Uint8Array.from(atob(row.base64), c => c.charCodeAt(0))
      if (!chunk.length) throw new Error('empty read')
      bytes.set(chunk, offset)
      offset += chunk.length
    }
    return { ok: true, sha256: [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
      .map(v => v.toString(16).padStart(2, '0')).join(''), bytes: bytes.length }
  }, token)
}
export async function saveBook(win, path) {
  await win.app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }) }, path)
  await win.send({ type: 'backup.export' })
  const result = await win.until(s => s.backup.status === 'exported', 'export illustrated book')
  assert.ok(result.backup.archiveId)
  return result.backup.archiveId
}
export async function restoreBook(archive, id, time) {
  const book = await newBook()
  await setOffline(book, time)
  const win = await openBook(book)
  try {
    assert.equal((await win.snapshot()).illustrations, undefined)
    await win.app.evaluate(({ dialog, app }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
      app.relaunch = () => {}
    }, archive)
    await openSettings(win.page)
    await win.send({ type: 'backup.import' })
    await win.until(s => s.backup.status === 'awaiting-confirmation', 'archive preview')
    const confirm = win.page.getByRole('alertdialog', { name: '恢复私人存档确认' }).getByRole('button', { name: '备份当前数据并恢复' })
    await Promise.all([win.app.waitForEvent('close', { timeout: 90000 }), confirm.click({ timeout: 8000 })])
  } finally { await win.close() }
  const restored = await openBook(book)
  try {
    const state = await restored.snapshot()
    assert.equal(state.backup.status, 'restored')
    assert.equal(state.backup.archiveId, id)
    assert.ok(state.backup.safetyBackupId)
    return { book, win: restored }
  } catch (error) { await restored.close(); throw error }
}
