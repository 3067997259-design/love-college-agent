// Actual book/preload/main/Cordis; only local synthetic files, no production generation budget.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { appendFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright'
import electronPath from 'electron'
import { testDataRoot, runtimeEnv, electronLaunchTarget, initializeTestBook } from './runtime-env.mjs'
import { artifactProviderPackage } from './fixtures/artifact-provider-package.mjs'

const repo = resolve(import.meta.dirname, '..'), id = randomUUID(), scene = randomUUID(), data = join(testDataRoot(repo), 'artifacts-' + id)
const profile = join(data, 'developer', scene), user = join(data, 'user'), home = join(profile, 'dsh-home'), pictures = join(repo, 'test-results', 'artifact-providers-ui-' + id)
const names = ['synthetic-ui-artifact-file', 'synthetic-ui-artifact-image'], checks = []
const env = { ...runtimeEnv(repo), LCA_DATA_DIR: data, LCA_PROVIDERS_FILE: join(data, 'absent.json'), LCA_CDP_PORT: '0', LCA_MCP_PORT: '0', USERPROFILE: user, APPDATA: join(user, 'AppData/Roaming'), LOCALAPPDATA: join(user, 'AppData/Local') }
let instance, page, center
const snapshot = () => page.evaluate(() => window.lca.getSnapshot())
const until = async (check, label) => { for (let i = 0; i < 400; i++) { if (await check(await snapshot())) return; await new Promise(resolve => setTimeout(resolve, 100)) } throw new Error(label) }
const settle = () => until(s => s.extensions.operations.at(-1)?.outcome !== 'pending' && s.extensions.status === 'ready', 'extension operation did not settle')
const allow = () => center.locator('[data-kind="approval"]').getByRole('button', { name: '本次允许', exact: true }).click()
const record = label => { checks.push(label); console.log(label) }
try {
  for (const folder of [pictures, profile, user, env.APPDATA, env.LOCALAPPDATA, join(user, 'Documents'), join(user, 'Desktop'), join(user, 'Downloads'), join(home, 'profiles/lca')]) await mkdir(folder, { recursive: true })
  await writeFile(join(data, 'settings.json'), JSON.stringify({ version: 1, developer: true, booth: false, plugins: {}, sceneId: scene }))
  await writeFile(join(home, 'profiles/lca/.npmrc'), 'registry=http://127.0.0.1:9/\nfetch-retries=0\nmanage-package-manager-versions=false\n')
  instance = await _electron.launch({ ...electronLaunchTarget(repo, electronPath), env, timeout: 30000 })
  instance.process().stderr?.on('data', chunk => appendFileSync(join(pictures, 'stderr.txt'), chunk)); instance.process().stdout?.on('data', chunk => appendFileSync(join(pictures, 'stdout.txt'), chunk))
  page = await instance.firstWindow(); await initializeTestBook(page)
  await page.locator('.bookmarks').getByRole('button', { name: '插件', exact: true }).click()
  center = page.getByRole('region', { name: '插件', exact: true }); await center.waitFor(); await until(s => s.extensions.status === 'ready', 'runtime not ready')
  const now = (await snapshot()).clock.nowMs
  for (const [index, name] of names.entries()) {
    const source = artifactProviderPackage(data, name, index ? 'image' : 'file', now, repo, true)
    await instance.evaluate(({ dialog }, source) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [source] }) }, source)
    await center.getByRole('button', { name: '添加 DSH 扩展', exact: true }).click(); await center.getByRole('button', { name: '申请安装', exact: true }).click(); await allow(); await settle()
    assert.equal((await snapshot()).extensions.operations.at(-1).outcome, 'succeeded')
    const row = center.locator(`[data-extension-id="${name}"]`); await row.locator('summary').first().click(); await row.getByRole('button', { name: '启用', exact: true }).click(); await allow(); await settle()
  }
  await center.getByRole('button', { name: '重启扩展运行时', exact: true }).click(); await allow(); await settle()
  await until(s => s.artifactProviders?.providers.filter(row => row.available).length === 2 && s.artifactProviders.artifacts.length === 2, 'providers or imports missing')
  const initial = await snapshot(); assert.equal(initial.artifactProviders.policy.dailyCalls, 0); assert.equal(initial.artifactProviders.tasks.length, 0); assert.equal(initial.artifactProviders.selections.length, 0)
  for (const name of names) assert.equal(existsSync(join(home, name + '-tasks.jsonl')), false)
  record('book-installs-two-local-providers-and-imports-files-with-zero-generation-budget')
  const panel = page.getByRole('region', { name: '生成与文件', exact: true })
  const select = panel.getByRole('combobox', { name: '图片供应者', exact: true })
  await select.selectOption({ label: '本地合成图片' }); await until(s => s.artifactProviders.selections.some(row => row.kind === 'image' && row.provider), 'selection not persisted')
  assert.equal((await snapshot()).artifactProviders.tasks.length, 0); record('explicit-book-selection-does-not-generate')
  const doc = initial.artifactProviders.artifacts.find(row => row.descriptor.mime === 'text/markdown'), image = initial.artifactProviders.artifacts.find(row => row.descriptor.mime === 'image/png')
  const docCard = page.locator(`[data-artifact-id="${doc.descriptor.ref.id}"]`), imageCard = page.locator(`[data-artifact-id="${image.descriptor.ref.id}"]`)
  await docCard.getByRole('button', { name: '查看文件', exact: true }).click(); await docCard.locator('pre').waitFor(); assert.ok((await docCard.locator('pre').textContent()).includes('没有调用外部服务'))
  assert.ok(!JSON.stringify(await snapshot()).includes('这是验证制品通道')); await docCard.screenshot({ path: join(pictures, 'document-preview.png') }); record('private-book-read-renders-text-without-putting-bytes-in-snapshot')
  await imageCard.getByRole('button', { name: '查看文件', exact: true }).click(); await imageCard.locator('img').waitFor(); await page.waitForFunction(id => { const image = document.querySelector(`[data-artifact-id="${id}"] img`); return image?.complete && image.naturalWidth === 96 && image.naturalHeight === 64 }, image.descriptor.ref.id)
  await imageCard.screenshot({ path: join(pictures, 'png-preview.png') }); record('verified-png-decodes-at-its-actual-size')
  const token = (await snapshot()).artifactProviders.artifacts.find(row => row.descriptor.ref.id === image.descriptor.ref.id).viewToken
  await imageCard.getByRole('button', { name: '隐藏文件', exact: true }).click(); await imageCard.locator('img').waitFor({ state: 'hidden' })
  assert.equal((await page.evaluate(token => window.lca.readArtifact(token, 0), token)).ok, false)
  await imageCard.getByRole('button', { name: '重新显示', exact: true }).click(); await imageCard.locator('img').waitFor(); record('hide-revokes-old-token-and-show-retains-original-bytes')
  const provider = center.locator(`[data-extension-id="${names[1]}"]`)
  if (!(await provider.getByRole('button', { name: '停用', exact: true }).isVisible())) await provider.locator('summary').first().click()
  await provider.getByRole('button', { name: '停用', exact: true }).click(); await allow(); await settle()
  await until(s => s.artifactProviders.providers.find(row => row.binding.instance.pluginId === names[1])?.available === false, 'disabled provider still available')
  await imageCard.getByRole('button', { name: '收起预览', exact: true }).click(); await imageCard.getByRole('button', { name: '查看文件', exact: true }).click(); await imageCard.locator('img').waitFor()
  await imageCard.screenshot({ path: join(pictures, 'disabled-provider-file.png') }); record('provider-disable-preserves-user-file-preview')
  const { userId, characterId } = doc.descriptor.scope.owner
  const ownerHash = createHash('sha256').update(JSON.stringify([userId, characterId])).digest('hex')
  const facts = await readFile(join(profile, 'managed-artifacts', ownerHash, 'facts.jsonl'), 'utf8'); assert.ok(!facts.includes('base64')); assert.ok(!facts.includes('inputGrantId'))
  await writeFile(join(pictures, 'evidence.json'), JSON.stringify({ checks, data, profile, generationTasks: 0, realModelRequests: 0, externalServiceRequests: 0 }, null, 2))
  console.log(JSON.stringify({ checks: checks.length, evidence: join(pictures, 'evidence.json') }))
} catch (error) {
  if (page && !page.isClosed()) { await writeFile(join(pictures, 'failure.json'), JSON.stringify({ error: String(error), snapshot: await snapshot() }, null, 2)); await page.screenshot({ path: join(pictures, 'failure.png') }) }
  throw error
} finally { await instance?.close() }
