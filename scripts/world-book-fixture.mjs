// The book lab never inherits a profile, model path or debug port from a parent.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { _electron } from 'playwright'
import electronPath from 'electron'
import { electronLaunchTarget, runtimeEnv, testDataRoot, initializeTestBook, whenIdle } from './runtime-env.mjs'

export const root = resolve(import.meta.dirname, '..')
const run = process.env.LCA_TEST_VISUAL_RUN ?? '01'
assert.match(run, /^[0-9]{2}$/)
export const visualReceipts = join(root, 'test-results', 'visual-persist-' + run)
export const start = Date.parse('2026-01-05T10:00:00+08:00')
export async function newBook({ lab = false, interludes = false } = {}) {
  assert.ok(!interludes || lab)
  const parent = testDataRoot(root)
  await mkdir(parent, { recursive: true })
  const data = await mkdtemp(join(parent, 'book-'))
  const sceneId = randomUUID()
  const profile = join(data, 'developer', sceneId)
  await mkdir(profile, { recursive: true })
  await writeFile(join(data, 'settings.json'), JSON.stringify({ version: 1, developer: true, booth: false, plugins: {}, sceneId }))
  await writeFile(join(profile, 'clock.json'), JSON.stringify({ nowMs: start, frozen: true, rate: 1 }))
  if (lab) await writeFile(join(data, 'book-lab.id'), sceneId, { flag: 'wx' })
  if (interludes) await writeFile(join(data, 'interludes.id'), sceneId, { flag: 'wx' })
  return fixture(data, sceneId, lab, interludes)
}

export async function resumeBook(code) {
  assert.match(code, /^book-[a-zA-Z0-9]{6}$/)
  const data = join(testDataRoot(root), code)
  assert.ok((await lstat(data)).isDirectory())
  const sceneId = await readFile(join(data, 'book-lab.id'), 'utf8')
  assert.match(sceneId, /^[0-9a-f-]{36}$/)
  const settings = JSON.parse(await readFile(join(data, 'settings.json'), 'utf8'))
  assert.ok(settings.developer && !settings.booth && settings.sceneId === sceneId)
  assert.ok((await lstat(join(data, 'developer', sceneId))).isDirectory())
  const marker = await readFile(join(data, 'interludes.id'), 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  if (marker !== undefined) assert.equal(marker, sceneId)
  return fixture(data, sceneId, true, marker === sceneId)
}

function fixture(data, sceneId, lab, interludes) {
  const env = runtimeEnv(root)
  for (const key of Object.keys(env)) if (key.startsWith('LCA_VISUAL_') || key.startsWith('LCA_AUTHORITY_') || key === 'LCA_WRITER_LAB') delete env[key]
  Object.assign(env, { LCA_DATA_DIR: data, LCA_PROVIDERS_FILE: join(data, 'absent.json'),
    LCA_MCP_CONFIG: join(data, 'absent-mcp.json'), LCA_CDP_PORT: '0', LCA_MCP_PORT: '0', LCA_BOOTH: '0' })
  for (const key of ['LCA_DEV_ANIMATION_FIXTURE', 'LCA_TEST_CONTENT_PACK_DIR', 'LCA_BOOK_LAB', 'LCA_BOOK_INTERLUDES', 'ELECTRON_RENDERER_URL']) delete env[key]
  if (lab) env.LCA_BOOK_LAB = sceneId
  if (interludes) env.LCA_BOOK_INTERLUDES = sceneId
  return { data, profile: join(data, 'developer', sceneId), code: basename(data), sceneId, env }
}

export async function openBook(book) {
  const app = await _electron.launch({ ...electronLaunchTarget(root, electronPath), env: book.env, timeout: 30000 })
  const errors = []
  try {
    const page = await app.firstWindow()
    page.on('pageerror', err => errors.push(err.message))
    await initializeTestBook(page)
    const snapshot = () => page.evaluate(() => window.lca.getSnapshot())
    const state = await snapshot()
    assert.equal(state.runtime.developer.sceneId, book.sceneId)
    assert.equal(state.clock.frozen, true)
    const send = async body => {
      const ack = await whenIdle(cmd => page.evaluate(async command => {
        const { epoch } = await window.lca.getSnapshot()
        return window.lca.dispatch({ ...command, epoch, requestId: crypto.randomUUID(), protocolVersion: 1 })
      }, cmd), body)
      assert.equal(ack.status, 'accepted', body.type + ' ' + (ack.error?.code ?? ''))
    }
    const until = async (predicate, label) => {
      for (let step = 0; step < 300; step++) {
        const value = await snapshot()
        if (predicate(value)) return value
        if (value.backup?.status === 'failed') throw new Error('Archive failed: ' + value.backup.error?.code)
        await new Promise(done => setTimeout(done, 50))
      }
      throw new Error(label)
    }
    return { app, page, snapshot, send, until, close: async () => {
      if (!page.isClosed()) await app.close()
      assert.deepEqual(errors, [])
    } }
  } catch (error) {
    await app.close()
    throw error
  }
}
