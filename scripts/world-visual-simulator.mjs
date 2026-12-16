import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { visualSimulator } from './fixtures/visual-simulator.ts'
import { markedPng } from '../src/main/developer/illustration-png.ts'
import { lab } from './world-visual-fixture.mjs'

export const simulatedPng = (release, metadata = true) => markedPng(720, 480, Number(release.slice(1)), metadata)
export const server = () => visualSimulator(simulatedPng)
export function connectBook(book, sim) {
  lab(book)
  book.env.LCA_VISUAL_SIMULATOR = JSON.stringify(sim.endpoint)
  return book
}
export const order = (operationId = randomUUID(), action = 'submit') => ({ type: 'developer.visual.order', operationId, action })
export async function allowOrders(win, dailyCalls) {
  const state = await win.until(s => s.visualLab?.enabled && s.worldScenes, 'synthetic visual order port')
  const { revision, enabled } = state.worldScenes.settings
  assert.equal(enabled, false)
  await win.send({ type: 'world.scenes.configure', expectedRevision: revision, enabled: false,
    target: null, limit: { mode: 'count', dailyCalls } })
  assert.equal((await win.snapshot()).worldScenes.settings.enabled, false)
}
export async function checkOrder(win, operation, state, reservation, error = null) {
  const find = s => s.visualLab?.orders.find(o => o.operationId === operation.operationId)
  const record = find(await win.until(s => find(s)?.state === state, 'order ' + state))
  assert.equal(record.reservation, reservation)
  assert.equal(record.error, error)
  assert.equal(record.upstreamCost, null)
  assert.equal(record.upstreamCalls, null)
  return record
}
export async function denied(win, command) {
  const ack = await win.page.evaluate(async cmd => {
    const { epoch } = await window.lca.getSnapshot()
    return window.lca.dispatch({ ...cmd, epoch, requestId: crypto.randomUUID(), protocolVersion: 1 })
  }, command)
  assert.equal(ack.status, 'rejected', command.type)
  return ack.error.code
}
