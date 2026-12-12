// Isolated browser fixtures only. No user profile, providers or runtime database.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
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
    if (spec.id === 'sill-shell-leaf') {
      for (const [index, name, place] of [[0, '叶子', '秋千'], [1, '贝壳', '海岸']]) {
        await page.locator('.sill-item').nth(index).click()
        const note = page.getByRole('dialog', { name, exact: true })
        await note.waitFor()
        assert.match(await note.innerText(), new RegExp(place))
        await page.keyboard.press('Escape')
      }
      await page.getByRole('button', { name: '出门', exact: true }).click()
      await page.locator('[data-art="swing-evening"]').first().waitFor()
      await page.getByRole('button', { name: '换时段', exact: true }).click()
      await page.locator('[data-art="swing-night"]').first().waitFor()
      await page.getByRole('button', { name: '回来', exact: true }).click()
      await page.waitForFunction(() => document.querySelectorAll('.away-scene').length === 0)
      assert.equal(await page.locator('.sill-item').count(), 3)
    }
    assert.deepEqual(errors, [])
    await page.close()
  }
  writeFileSync(join(output, 'screenshots.json'), JSON.stringify(evidence, null, 2) + '\n')
  if (process.argv[3]) {
    const before = JSON.parse(readFileSync(join(resolve(process.argv[3]), 'screenshots.json'), 'utf8'))
    for (const current of evidence) assert.deepEqual(current.items, before.find(item => item.id === current.id).items)
  }
  const boundaries = []
  for (const spec of [
    { id: 'missing-place', scenario: 'out-missing-place' },
    { id: 'missing-souvenir', scenario: 'home-missing-souvenir' },
    { id: 'mini-coast', scenario: 'out-shore', mini: true },
    { id: 'mini-missing', scenario: 'out-missing-place', mini: true },
  ]) {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 })
    const errors = []
    page.on('pageerror', error => errors.push(String(error)))
    page.on('response', response => { if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`) })
    await page.goto(`http://127.0.0.1:${server.config.server.port}/?scenario=${spec.scenario}${spec.mini ? '&view=mini' : ''}`)
    if (spec.mini) {
      await page.locator('.mini-paper').waitFor()
      assert.match(await page.locator('.mini-tag').innerText(), spec.id === 'mini-coast' ? /她去海岸了/ : /她去别处了/)
      const src = await page.locator('.mini-paper image').first().getAttribute('href')
      assert.match(src, spec.id === 'mini-coast' ? /coast-day/ : /empty/)
    } else {
      await page.locator('.stage').waitFor()
      assert.equal(await page.locator('.away-scene').count(), 0)
      if (spec.id === 'missing-place') {
        assert.match(await page.locator('.away-note').innerText(), /去别处了/)
        await page.getByRole('button', { name: '日程', exact: true }).click()
        assert.match(await page.locator('.schedule-her').innerText(), /别处/)
      } else {
        assert.equal(await page.locator('.sill-item').count(), 1)
        assert.equal(await page.locator('.sill-item').getAttribute('data-kind'), 'shell')
        await page.getByRole('button', { name: '礼物', exact: true }).click()
        assert.equal(await page.locator('.brought-item').count(), 2)
        assert.equal(await page.locator('.brought-sketch').count(), 1)
        assert.match(await page.locator('.brought').innerText(), /纪念品/)
      }
    }
    await page.evaluate(() => document.fonts.ready)
    await page.waitForTimeout(1200)
    await page.screenshot({ path: join(output, spec.id + '.png') })
    boundaries.push({ ...spec, errors }); assert.deepEqual(errors, [])
    await page.close()
  }
  writeFileSync(join(output, 'boundaries.json'), JSON.stringify(boundaries, null, 2) + '\n')
  console.log(JSON.stringify({ ok: true, output, screenshots: evidence.length + boundaries.length, baselineMetadataCompared: Boolean(process.argv[3]) }))
} finally {
  await browser?.close()
  await server.close()
}
