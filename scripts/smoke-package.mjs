import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright'
import { checkOfflineStart } from './package-offline.mjs'
import { runtimeEnv, testDataRoot, initializeTestBook } from './runtime-env.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const unpackedOnly = process.argv.includes('--unpacked-only')
const release = resolve(process.env.LCA_RELEASE_DIR ?? join(root, 'release'))
const buildReceipt = JSON.parse(await readFile(join(release, 'build-receipt.json'), 'utf8'))
const appVersion = buildReceipt.appVersion
assert.match(appVersion, /^\d+\.\d+\.\d+(?:-[a-z0-9.]+)?$/)
assert.equal(buildReceipt.installerFileName, `Love-College-Agent-${appVersion}-Setup.exe`)
const installer = resolve(process.env.LCA_TEST_INSTALLER ?? join(release, buildReceipt.installerFileName))
const reportPath = resolve(process.env.LCA_PACKAGE_REPORT ?? join(root, `test-results/package${unpackedOnly ? '-unpacked' : ''}-report.json`))
await mkdir(dirname(reportPath), { recursive: true })
await writeFile(reportPath, JSON.stringify({ ok: false, status: 'not-completed', attemptStartedAtIso: new Date().toISOString(), installer }, null, 2))
assert.equal(buildReceipt.version, 1); assert.match(buildReceipt.sourceRevision, /^[a-f0-9]{40}$/)
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
assert.equal(digest(await readFile(installer)), buildReceipt.installerSha256)
assert.equal(digest(await readFile(join(release, 'win-unpacked/resources/app.asar'))), buildReceipt.asarSha256)
if (buildReceipt.atelierSeedManifestSha256) {
  assert.equal(
    digest(await readFile(join(release, 'win-unpacked/resources/atelier-runtime/seed/seed-manifest.json'))),
    buildReceipt.atelierSeedManifestSha256,
  )
  assert.ok((await stat(join(release, 'win-unpacked/resources/atelier-runtime/atelier-edition.json'))).isFile())
}
const builderRequire = createRequire(await realpath(join(root, 'node_modules/electron-builder/package.json')))
const libRequire = createRequire(builderRequire.resolve('app-builder-lib/package.json'))
const { listPackage } = libRequire('@electron/asar')
const files = listPackage(join(release, 'win-unpacked/resources/app.asar')).map((file) => file.replaceAll('\\', '/'))
assert.equal(files.some((file) => /(^|[/\\])(secrets|\.local-data|\.env)([/\\]|$)/i.test(file)), false)
assert.ok(files.includes('/out/main/index.cjs'))
// better-sqlite3 13 stores the @electron/rebuild output in prebuilds/win32-x64.node.
assert.ok((await stat(join(release, 'win-unpacked/resources/app.asar.unpacked/node_modules/better-sqlite3/prebuilds/win32-x64.node'))).isFile())
const cache = resolve(process.env.LCA_INSTALL_TEST_ROOT ?? (process.platform === 'win32' ? 'D:\\.lca-cache\\install-tests' : join(root, '.cache/install-tests')))
await mkdir(cache, { recursive: true })
const installDir = join(cache, randomUUID())
const rel = relative(resolve(cache), resolve(installDir))
assert.ok(rel && !rel.startsWith('..') && !isAbsolute(rel), 'Unsafe test installation path')
const dataRoot = testDataRoot(root)
const env = { ...runtimeEnv(root), LCA_DATA_DIR: join(dataRoot, `package-smoke-${randomUUID()}`) }
env.LCA_PROVIDERS_FILE = join(env.LCA_DATA_DIR, 'absent-test-providers.json')
function run(exe, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { env, cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''; let errors = ''; child.stdout?.on('data', (chunk) => { output = (output + chunk.toString()).slice(-16_384) }); child.stderr?.on('data', (chunk) => { errors = (errors + chunk.toString()).slice(-16_384) })
    const installerProcess = /(?:-Setup|Uninstall LoveCollegeAgent)\.exe$/i.test(exe)
    // Extension approval, cold restarts, pnpm builds and reconciliation run serially.
    // Their aggregate exceeded five minutes on a clean Windows standard account.
    const extensions = args.some(arg => /[\\/]smoke-extensions\.mjs$/.test(arg))
    const deadline = setTimeout(() => { child.kill(); reject(new Error('PACKAGE_CHECK_TIMEOUT')) }, installerProcess || extensions ? 900_000 : 300_000)
    child.on('error', () => { clearTimeout(deadline); reject(new Error('PACKAGE_CHECK_LAUNCH_FAILED')) })
    child.on('exit', (code) => { clearTimeout(deadline); if (code === 0) resolve(output); else reject(new Error('PACKAGE_CHECK_FAILED: ' + (args.find((arg) => arg.endsWith('.mjs'))?.split(/[\\/]/).at(-1) ?? args.find((arg) => arg.startsWith('--lca-probe=')) ?? (exe.endsWith('powershell.exe') ? 'registry' : 'installer-or-uninstaller')) + ':' + code + ' OUT=' + output.slice(-3000) + ' ERR=' + errors.slice(-3000))) })
  })
}
async function probe(exe, name) {
  // Every destructive synthetic probe owns a fresh profile; none uses the UI profile or a user's data.
  env.LCA_DATA_DIR = join(dataRoot, `package-probe-${name}-${randomUUID()}`)
  env.LCA_PROVIDERS_FILE = join(env.LCA_DATA_DIR, 'absent-test-providers.json')
  const output = await run(exe, [`--lca-probe=${name}`], { capture: true })
  const line = output.split(/\r?\n/).find((item) => item.startsWith('LCA_PROBE:'))
  assert.ok(line); assert.equal(JSON.parse(line.slice(10)).ok, true)
}
let instance
let installed = false
let uninstalling = false
let stage = 'preflight'; const completedScenarios = []
const installedChecks = []
async function registry() {
  const result = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); $r = @('HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall','HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall') | ForEach-Object { Get-ChildItem -LiteralPath $_ -ErrorAction SilentlyContinue | Get-ItemProperty | Where-Object { $_.DisplayName -like 'Love College Agent*' } | Select-Object DisplayIcon,DisplayVersion,UninstallString }; ConvertTo-Json -InputObject @($r) -Compress"])
  return JSON.parse(result.trim())
}
async function installFresh(exe) {
  assert.deepEqual(await registry(), [])
  assert.equal((await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "if (Get-Process -Name LoveCollegeAgent -ErrorAction SilentlyContinue) { 'busy' } else { 'free' }"])).trim(), 'free')
  assert.equal(digest(await readFile(installer)), buildReceipt.installerSha256)
  await run(installer, ['/S', '/currentuser', `/D=${installDir}`])
  installed = true
  const entries = await registry()
  assert.equal(entries.length, 1)
  assert.equal(entries[0].DisplayVersion, appVersion)
  assert.equal(entries[0].DisplayIcon, exe + ',0')
  assert.equal(digest(await readFile(join(installDir, 'resources/app.asar'))), buildReceipt.asarSha256)
  const bridge = 'resources/lca-bridge/runtime-tools.js'
  assert.equal(digest(await readFile(join(installDir, bridge))), digest(await readFile(join(release, 'win-unpacked', bridge))))
  assert.equal(digest(await readFile(exe)), digest(await readFile(join(release, 'win-unpacked/LoveCollegeAgent.exe'))))
}
async function uninstallOwned() {
  const entries = await registry()
  const path = join(installDir, 'Uninstall LoveCollegeAgent.exe')
  assert.equal(entries.length, 1)
  assert.equal(entries[0].DisplayIcon, join(installDir, 'LoveCollegeAgent.exe') + ',0')
  assert.ok(entries[0].UninstallString.includes(path))
  assert.equal(await realpath(path), path)
  uninstalling = true
  await run(path, ['/S', '/currentuser'])
  // NSIS can return while the detached uninstaller is still removing resources.
  const deadline = performance.now() + 180_000
  while (performance.now() < deadline) {
    const files = await readdir(installDir).catch(error => { if (error.code !== 'ENOENT') throw error; return [] })
    if (!files.some(file => /\.exe$/i.test(file)) && !(await registry()).length) { installed = false; uninstalling = false; return }
    await new Promise(done => setTimeout(done, 250))
  }
  throw new Error('UNINSTALL_INCOMPLETE')
}
try {
  if (process.platform === 'win32' && !unpackedOnly) {
    const occupied = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "$found = @('HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall','HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall') | ForEach-Object { Get-ChildItem -LiteralPath $_ -ErrorAction SilentlyContinue | Get-ItemProperty | Where-Object { $_.DisplayName -like 'Love College Agent*' } }; if ($found -or (Get-Process -Name LoveCollegeAgent -ErrorAction SilentlyContinue)) { 'occupied' } else { 'free' }"], { capture: true })
    assert.equal(occupied.trim(), 'free', 'Existing user installation detected; test refuses to upgrade or uninstall it.')
  }
  const unpacked = join(release, 'win-unpacked/LoveCollegeAgent.exe')
  for (const name of ['sqlite', 'journal', 'pomodoro', 'backup', 'memory', 'life', 'documents', 'questions', 'dsh-spike', 'atelier-triparty']) { stage = 'unpacked-probe:' + name; await probe(unpacked, name) }
  const exe = unpackedOnly ? unpacked : join(installDir, 'LoveCollegeAgent.exe')
  if (!unpackedOnly) {
    stage = 'install'
    await installFresh(exe)
    installedChecks.push('registry-version-and-installed-binary-and-bridge-hashes')
    for (const name of ['sqlite', 'journal', 'pomodoro', 'backup', 'memory', 'life', 'documents', 'questions', 'dsh-spike', 'atelier-triparty']) { stage = 'installed-probe:' + name; await probe(exe, name) }
  }
  stage = unpackedOnly ? 'unpacked-ui-restart' : 'installed-ui-restart'
  env.LCA_DATA_DIR = join(dataRoot, `installed-ui-${randomUUID()}`)
  env.LCA_PROVIDERS_FILE = join(env.LCA_DATA_DIR, 'absent-test-providers.json')
  const launch = () => _electron.launch({ executablePath: exe, args: [], env, timeout: 30_000 })
  if (installed) {
    stage = 'installed-offline-window'
    process.env.LCA_TEST_EXECUTABLE = exe
    await checkOfflineStart(exe, env, appVersion)
    installedChecks.push('chromium-dns-failure-start-offline-window-and-loopback-control')
    stage = 'installed-ui-restart'
  }
  instance = await launch(); let page = await instance.firstWindow(); await initializeTestBook(page)
  await page.locator('[data-mode][data-pose][data-location]').waitFor()
  const original = await page.evaluate(() => window.lca.getSnapshot())
  assert.equal(original.runtime.developer.mode, 'normal')
  await page.evaluate(async () => { const s = await window.lca.getSnapshot(); await window.lca.dispatch({ protocolVersion: 1, epoch: s.epoch, requestId: crypto.randomUUID(), type: 'mode.set', mode: 'quiet' }) })
  await page.locator('[data-mode="quiet"][data-pose]').waitFor(); await instance.close(); instance = await launch(); page = await instance.firstWindow(); await initializeTestBook(page)
  await page.locator('[data-mode="quiet"][data-pose]').waitFor()
  assert.equal((await page.evaluate(() => window.lca.getSnapshot())).scope.sessionId, original.scope.sessionId)
  await mkdir(join(root, 'test-results'), { recursive: true }); await page.screenshot({ path: join(root, 'test-results/installed.png') })
  await instance.close(); instance = undefined
  if (installed) {
    stage = 'installed-reinstall'
    await uninstallOwned()
    await installFresh(exe)
    instance = await launch(); page = await instance.firstWindow()
    await page.waitForFunction(() => !!window.lca)
    await page.locator('[data-mode="quiet"][data-pose]').waitFor()
    assert.equal((await page.evaluate(() => window.lca.getSnapshot())).scope.sessionId, original.scope.sessionId)
    await instance.close(); instance = undefined
    delete process.env.LCA_TEST_EXECUTABLE
    installedChecks.push('uninstall-reinstall-same-session-and-quiet-mode')
  }
  env.LCA_HISTORY_EXECUTABLE = exe
  stage = 'history'
  await run(process.execPath, [join(root, 'scripts/smoke-history.mjs')])
  delete env.LCA_HISTORY_EXECUTABLE
  const thirdCircleScenarios = [...new Set(['model-routing', 'model-slots', 'documents', 'campus', 'memory', 'harness', 'gifts', 'onboarding', 'life-work', 'sleep', 'optical', 'minecraft', 'minecraft-images', 'minecraft-stdio', 'minecraft-mining', 'voice', 'booth', 'mini', 'showcase', 'life-port', 'resources', 'questions', 'settings', 'failure-narrator', 'privacy-probe', 'providers', 'plugins', 'student-hub-package', 'student-hub-candidates', 'pomodoro', 'room', 'extensions', 'collaboration', 'v12-recovery'])]
  env.LCA_TEST_EXECUTABLE = exe
  if (installed) {
    for (const name of ['state-routing', 'model-capabilities', 'world-book-calendar', 'world-book-upgrade']) {
      stage = 'installed:' + name
      await run(process.execPath, [join(root, 'scripts/smoke-' + name + '.mjs')])
      installedChecks.push(name)
      console.log('Installed check passed: ' + name)
    }
  }
  for (const name of thirdCircleScenarios) { stage = 'scenario:' + name; await run(process.execPath, [join(root, 'scripts/smoke-' + name + '.mjs'), ...(name === 'extensions' ? ['--verify-node-build'] : [])]); completedScenarios.push(name); console.log(`${unpackedOnly ? 'Unpacked' : 'Installed'} Electron scenario passed: ${name}`); await new Promise((done) => setTimeout(done, 1500)) }
  delete env.LCA_TEST_EXECUTABLE
  if (installed) {
    stage = 'uninstall'
    await uninstallOwned()
    installedChecks.push('uninstalled-and-registry-cleared')
  }
  const bytes = await readFile(installer)
  const report = { ok: true, status: 'passed', atIso: new Date().toISOString(), installer, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
    executionTarget: unpackedOnly ? 'unpacked' : 'installed', appVersion,
    unsigned: true, secretsExcluded: true, nativeUnpacked: true, unpackedProbes: true, installedProbes: !unpackedOnly, privateSaveProbe: true, installedUiRestart: !unpackedOnly, unpackedUiRestart: unpackedOnly, historyQuoteAndPhoto: true, secondCircleProbes: ['memory', 'life'], buildReceipt, thirdCircleScenarios,
    installedChecks, nonAsciiInstall: !unpackedOnly && /\P{ASCII}/u.test(installDir),
    syntheticServices: true, realProviderQualityAccepted: false }
  await writeFile(reportPath, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report))
} catch (error) {
  await writeFile(reportPath, JSON.stringify({ ok: false, status: 'failed', executionTarget: unpackedOnly ? 'unpacked' : 'installed', appVersion, atIso: new Date().toISOString(), installer, buildReceipt, stage, installedChecks, completedScenarios }, null, 2))
  throw error
} finally {
  await instance?.close()
  if (installed && !uninstalling) await uninstallOwned()
}




