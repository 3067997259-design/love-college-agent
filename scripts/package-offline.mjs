import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { _electron } from 'playwright'
import { initializeTestBook } from './runtime-env.mjs'

// Isolate only the synthetic app's Chromium network. Never disconnect the host.
// A positive control on the next ordinary launch proves the endpoint was reachable.
export async function checkOfflineStart(exe, env, appVersion) {
  let hits = 0
  const server = createServer((_, response) => {
    hits++
    response.writeHead(200, { 'Cache-Control': 'no-store' }).end('loopback-only')
  })
  await new Promise((done, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', done) })
  const url = 'http://127.0.0.1:' + server.address().port
  const probe = app => app.evaluate(async ({ session }, endpoint) => {
    try { return await (await session.defaultSession.fetch(endpoint, { cache: 'no-store' })).text() }
    catch (error) { return error.message }
  }, url)
  let instance
  try {
    instance = await _electron.launch({ executablePath: exe, args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'], env, timeout: 30_000 })
    const page = await instance.firstWindow()
    await page.waitForFunction(() => !!window.lca)
    assert.equal(await instance.evaluate(({ app }) => app.getVersion()), appVersion)
    assert.match(await probe(instance), /ERR_NAME_NOT_RESOLVED/)
    assert.equal(hits, 0)
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Network.enable')
    await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 })
    await page.waitForFunction(() => !navigator.onLine)
    await initializeTestBook(page)
    await page.locator('[data-mode][data-pose]').waitFor()
    assert.equal(await page.evaluate(() => navigator.onLine), false)
    const sessionId = await page.evaluate(async () => (await window.lca.getSnapshot()).scope.sessionId)
    await instance.close(); instance = undefined
    instance = await _electron.launch({ executablePath: exe, args: [], env, timeout: 30_000 })
    const control = await instance.firstWindow()
    await control.waitForFunction(() => !!window.lca)
    assert.equal(await probe(instance), 'loopback-only')
    assert.equal(hits, 1)
    assert.equal(await control.evaluate(async () => (await window.lca.getSnapshot()).scope.sessionId), sessionId)
  } finally {
    await instance?.close()
    server.closeAllConnections()
    await new Promise(done => server.close(done))
  }
}
