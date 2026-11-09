// Isolated browser fixtures only. No user profile, providers or runtime database.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { chromium } from 'playwright'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const output = resolve(process.argv[2] ?? join(root, 'test-results/world-goals/WB01/baseline'))
mkdirSync(output, { recursive: true })
const server = await createServer({
  root: join(root, 'src/renderer'), configFile: false, logLevel: 'error', plugins: [react()],
  resolve: { alias: { '@renderer': join(root, 'src/renderer/src'), 'three/examples/jsm/libs/meshopt_decoder.module.js': join(root, 'src/renderer/src/tools/meshopt-disabled.ts') } },
  server: { host: '127.0.0.1', port: Number(process.env.LCA_SHOT_PORT ?? 5379), strictPort: true },
})
await server.listen()
let browser
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  const evidence = []
  for (const spec of [
    { id: 'coast-day', scenario: 'out-shore', art: 'coast-day' },
    { id: 'swing-night', scenario: 'out-swing', art: 'swing-night', changeDaypart: true },
    { id: 'sill-shell-leaf', scenario: 'evening-home' },
  ]) {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 })
    const errors = []
    page.on('pageerror', (error) => errors.push(String(error)))
    page.on('response', (response) => { if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`) })
    await page.goto(`http://127.0.0.1:${server.config.server.port}/?scenario=${spec.scenario}`)
    await page.locator('.stage').waitFor()
    if (spec.changeDaypart) await page.getByRole('button', { name: '换时段', exact: true }).click()
    if (spec.art) await page.locator(`[data-art="${spec.art}"]`).first().waitFor()
    else assert.equal(await page.locator('.sill-item').count(), 2)
    await page.evaluate(() => document.fonts.ready)
    await page.waitForFunction(() => [...document.images].every((img) => img.complete && img.naturalWidth > 0))
    await page.waitForTimeout(1200)
    const screenshot = join(output, spec.id + '.png')
    await page.screenshot({ path: screenshot })
    evidence.push({ ...spec, screenshot, items: await page.locator('.sill-item').evaluateAll((items) => items.map((item) => ({ kind: item.getAttribute('data-kind'), label: item.getAttribute('aria-label'), style: item.getAttribute('style') }))), errors })
    assert.deepEqual(errors, [])
    await page.close()
  }
  writeFileSync(join(output, 'screenshots.json'), JSON.stringify(evidence, null, 2) + '\n')
  console.log(JSON.stringify({ ok: true, output, screenshots: evidence.length }))
} finally {
  await browser?.close()
  await server.close()
}
