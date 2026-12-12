// Product controls -> native file choices -> main-only config -> real DSH, all in a synthetic profile.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { appendFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { _electron } from 'playwright'
import electronPath from 'electron'
import { testDataRoot, runtimeEnv, electronLaunchTarget, initializeTestBook } from './runtime-env.mjs'

const repo = resolve(import.meta.dirname, '..'), id = randomUUID(), scene = randomUUID()
const data = join(testDataRoot(repo), 'v2-' + id), profile = join(data, 'developer', scene), source = join(data, 'source'), adapter = join(source, 'adapter')
const pictures = join(repo, 'test-results', 'extension-v2-' + id), config = join(data, 'synthetic-config.json'), user = join(data, 'user')
const name = 'synthetic-ui-extension', token = 'UI-PRIVATE-SYNTHETIC-VALUE'
const env = { ...runtimeEnv(repo), LCA_DATA_DIR: data, LCA_PROVIDERS_FILE: join(data, 'absent.json'), LCA_CDP_PORT: '0', LCA_MCP_PORT: '0',
  USERPROFILE: user, APPDATA: join(user, 'AppData/Roaming'), LOCALAPPDATA: join(user, 'AppData/Local') }
const checks = []
let instance, page, center
const snapshot = () => page.evaluate(() => window.lca.getSnapshot())
const item = (s) => s.extensions.items.find((entry) => entry.id === name)
const row = () => center.locator(`[data-extension-id="${name}"]`)
const last = (s) => s.extensions.operations.at(-1)
const until = async (check, label) => { for (let i = 0; i < 400; i++) { if (await check(await snapshot())) return; await new Promise((done) => setTimeout(done, 100)) }; throw new Error(label) }
const settle = () => until((s) => last(s)?.outcome !== 'pending' && s.extensions.status === 'ready', 'V2_OPERATION_NOT_SETTLED')
const allow = () => center.locator('[data-kind="approval"]').getByRole('button', { name: '本次允许', exact: true }).click()
const record = (label) => { checks.push(label); console.log(label) }
const restart = async () => { await center.getByRole('button', { name: '重启扩展运行时', exact: true }).click(); await allow(); await settle(); assert.equal(last(await snapshot()).outcome, 'succeeded') }
try {
  for (const directory of [adapter, pictures, profile, user, env.APPDATA, env.LOCALAPPDATA, join(user, 'Documents'), join(user, 'Desktop'), join(user, 'Downloads'), join(profile, 'dsh-home/profiles/lca')]) await mkdir(directory, { recursive: true })
  console.log('V2_BOOK_PROFILE', data)
  await writeFile(join(data, 'settings.json'), JSON.stringify({ version: 1, developer: true, booth: false, plugins: {}, sceneId: scene }))
  await writeFile(join(profile, 'dsh-home/profiles/lca/.npmrc'), 'registry=http://127.0.0.1:9/\nfetch-retries=0\nmanage-package-manager-versions=false\n')
  await writeFile(config, JSON.stringify({ token }))
  await writeFile(join(source, 'lca.json'), JSON.stringify({ lca: 2, id: name, name: '合成配置扩展', version: '1.0.0', uses: ['tools'], hostApi: { major: 1, minimumMinor: 0 }, dsh: { directory: 'adapter', package: name, engine: '0.2.2-rc.1' }, capabilities: { required: ['tools'], optional: [] }, dependencies: [], exclusiveSlots: [], configSchema: [{ key: 'token', label: '测试凭据', type: 'string', required: true, secret: true, maxLength: 100 }], dataSchemaVersion: 1 }))
  await writeFile(join(adapter, 'package.json'), JSON.stringify({ name, version: '1.0.0', type: 'module', main: './index.js', engines: { dsh: '0.2.2-rc.1' }, dsh: { bundle: { patch: './cordis.patch.yml' } } }))
  await writeFile(join(adapter, 'cordis.patch.yml'), JSON.stringify([{ insert: [{ id: name + ':lca', name }] }]))
  await writeFile(join(adapter, 'index.js'), `export const inject=['lca','tools']; export function apply(ctx){ctx.lca.register({prepare({config}){if(config.token!==${JSON.stringify(token)})throw new Error('invalid');return{protocolVersion:1,packageId:${JSON.stringify(name)},packageVersion:'1.0.0',supportedCapabilities:['tools']}},activate(api){api.stage('tools',()=>ctx.tools.register({name:'synthetic_ui_tool',description:'Synthetic UI check',parameters:{type:'object',properties:{}},output:{schema:{},render:()=>[]},execute:async()=>({synthetic:true})}))}})}`)
  instance = await _electron.launch({ ...electronLaunchTarget(repo, electronPath), env, timeout: 30000 })
  instance.process().stderr?.on('data', (chunk) => appendFileSync(join(pictures, 'stderr.txt'), chunk))
  instance.process().stdout?.on('data', (chunk) => appendFileSync(join(pictures, 'stdout.txt'), chunk))
  page = await instance.firstWindow(); await initializeTestBook(page)
  await instance.evaluate(({ dialog }, paths) => { dialog.showOpenDialog = async (options) => ({ canceled: false, filePaths: [options.title.includes('配置') ? paths.config : paths.source] }) }, { config, source })
  await page.locator('.bookmarks').getByRole('button', { name: '插件', exact: true }).click()
  center = page.getByRole('region', { name: '插件', exact: true }); await center.waitFor()
  await until((s) => s.extensions.status === 'ready', 'V2_RUNTIME_UNAVAILABLE')
  await center.getByRole('button', { name: '添加 DSH 扩展', exact: true }).click()
  await center.getByRole('button', { name: '申请安装', exact: true }).click(); await allow(); await settle()
  assert.equal(last(await snapshot()).outcome, 'succeeded'); await row().locator('summary').first().click()
  assert.equal(item(await snapshot()).bridge.phase, 'inactive')
  await row().getByRole('button', { name: '导入配置文件', exact: true }).click()
  await until(async () => JSON.parse(await readFile(join(profile, 'connections/extension-v2.json'), 'utf8')).packages[0].config.token === token, 'V2_CONFIG_NOT_SAVED')
  assert.ok(!JSON.stringify(await snapshot()).includes(token)); assert.ok(!(await page.textContent('body')).includes(token)); record('native-config-import-never-exposes-values-to-book')
  await row().getByRole('button', { name: '启用', exact: true }).click(); await allow(); await settle()
  assert.equal(item(await snapshot()).enabledIntent, true); assert.equal(item(await snapshot()).bridge.phase, 'inactive')
  await center.screenshot({ path: join(pictures, 'pending.png') }); record('saved-intent-distinguished-from-actual-activation')
  await restart(); assert.equal(item(await snapshot()).bridge.phase, 'active'); assert.equal(item(await snapshot()).bridge.resources.tools, 1)
  assert.equal(await row().getByRole('button', { name: '导入配置文件', exact: true }).isEnabled(), false)
  await center.screenshot({ path: join(pictures, 'active.png') }); record('actual-activation-and-config-edit-lock')
  await row().getByRole('button', { name: '停用', exact: true }).click(); await allow(); await settle()
  assert.equal(item(await snapshot()).bridge.phase, 'inactive'); assert.equal(item(await snapshot()).bridge.resources.tools, 0)
  await restart(); await row().getByRole('button', { name: '移除', exact: true }).click(); await allow(); await settle()
  assert.equal(item(await snapshot()), undefined); record('book-disable-reclaims-tools-before-removal')
  await writeFile(join(pictures, 'evidence.json'), JSON.stringify({ checks, syntheticOnly: true, data, screenshots: pictures }, null, 2))
  console.log(JSON.stringify({ checks: checks.length, evidence: join(pictures, 'evidence.json') }))
} catch (error) {
  if (page && !page.isClosed()) { await writeFile(join(pictures, 'failure.json'), JSON.stringify({ error: String(error), snapshot: await snapshot() }, null, 2)); await page.screenshot({ path: join(pictures, 'failure.png') }) }
  throw error
} finally { await instance?.close() }
