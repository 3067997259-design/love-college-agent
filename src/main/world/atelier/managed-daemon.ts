import { spawn } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import type { Clock } from '../../clock'
import {
  buildMinimalSubprocessEnv,
  verifyAtelierInstallRoot,
  type VerifiedInstallRoot,
} from './render-cli'

export interface BuiltinAtelierLocation {
  /** Directory passed to verifyAtelierInstallRoot (may contain atelier-edition.json). */
  bundleRoot: string
  verified: VerifiedInstallRoot
  atelierPyPath: string
  seedDir: string | null
  seedBootstrapPy: string | null
}

export interface ResolveBuiltinAtelierOptions {
  isPackaged: boolean
  resourcesPath: string
  appRoot: string
  explicitBuiltinRoot?: string | null
}

const ENTRY_FILE_RE = /^entry-[a-f0-9]{32}\.html$/

export function resolveBuiltinAtelierLocation(
  options: ResolveBuiltinAtelierOptions,
): BuiltinAtelierLocation | null {
  if (
    process.env.LCA_FORBID_REAL_ATELIER === '1'
    || process.env.LCA_DISABLE_BUILTIN_ATELIER === '1'
  ) {
    return null
  }

  const candidates: string[] = []
  if (options.explicitBuiltinRoot) candidates.push(options.explicitBuiltinRoot)
  if (process.env.LCA_BUILTIN_ATELIER_ROOT) candidates.push(process.env.LCA_BUILTIN_ATELIER_ROOT)
  if (options.isPackaged) {
    candidates.push(join(options.resourcesPath, 'atelier-runtime'))
  } else {
    candidates.push(join(options.appRoot, 'atelier', 'runtime'))
    candidates.push(join(options.appRoot, '..', 'LCA-Atelier'))
  }

  for (const rawCandidate of candidates) {
    if (!rawCandidate || !existsSync(rawCandidate)) continue
    const check = verifyAtelierInstallRoot(rawCandidate)
    if (!check.ok) continue
    const atelierPyPath = join(check.root.rootPath, 'v2', 'atelier.py')
    if (!existsSync(atelierPyPath)) continue

    let seedDir: string | null = null
    let seedBootstrapPy: string | null = null
    const editionFile = join(resolve(rawCandidate), 'atelier-edition.json')
    if (existsSync(editionFile)) {
      try {
        const edition = JSON.parse(readFileSync(editionFile, 'utf8')) as {
          seedDir?: unknown
          seedBootstrap?: unknown
        }
        if (
          typeof edition.seedDir === 'string'
          && !edition.seedDir.includes('..')
          && !isAbsolute(edition.seedDir)
        ) {
          const sDir = resolve(rawCandidate, edition.seedDir)
          const sBoot =
            typeof edition.seedBootstrap === 'string'
            && !edition.seedBootstrap.includes('..')
            && !isAbsolute(edition.seedBootstrap)
              ? resolve(rawCandidate, edition.seedBootstrap)
              : join(sDir, 'seed_bootstrap.py')
          if (existsSync(join(sDir, 'seed-manifest.json')) && existsSync(sBoot)) {
            seedDir = sDir
            seedBootstrapPy = sBoot
          }
        }
      } catch {
        // Fallback below
      }
    }
    if (!seedDir) {
      const defaultSeed = join(resolve(rawCandidate), 'seed')
      const defaultBoot = join(defaultSeed, 'seed_bootstrap.py')
      if (existsSync(join(defaultSeed, 'seed-manifest.json')) && existsSync(defaultBoot)) {
        seedDir = defaultSeed
        seedBootstrapPy = defaultBoot
      }
    }

    return {
      bundleRoot: resolve(rawCandidate),
      verified: check.root,
      atelierPyPath,
      seedDir,
      seedBootstrapPy,
    }
  }
  return null
}

function runPythonJson(options: {
  pythonPath: string
  scriptPath: string
  args: string[]
  cwd: string
  env: NodeJS.ProcessEnv
  timeoutMs: number
  clock: Clock
  signal?: AbortSignal
}): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; cause: string; message: string }> {
  return new Promise((resolvePromise) => {
    let settled = false
    let cancelTimeout: (() => void) | null = null
    const finish = (
      res: { ok: true; data: Record<string, unknown> } | { ok: false; cause: string; message: string },
    ) => {
      if (settled) return
      settled = true
      cancelTimeout?.()
      resolvePromise(res)
    }

    let child
    try {
      child = spawn(
        options.pythonPath,
        ['-I', '-B', '-X', 'utf8', options.scriptPath, ...options.args],
        {
          cwd: options.cwd,
          env: options.env,
          windowsHide: true,
          shell: false,
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      )
    } catch (err) {
      finish({
        ok: false,
        cause: 'python_spawn_failed',
        message: `无法启动内置画室 Python 运行时（${err instanceof Error ? err.message : 'spawn_error'}）。`,
      })
      return
    }

    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout = (stdout + chunk.toString('utf8')).slice(-65_536)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-16_384)
    })

    const onAbort = () => {
      try { child.kill() } catch { /* ignore */ }
      finish({ ok: false, cause: 'cancelled', message: '内置画室唤醒已取消。' })
    }
    if (options.signal) {
      if (options.signal.aborted) {
        onAbort()
        return
      }
      options.signal.addEventListener('abort', onAbort, { once: true })
    }

    cancelTimeout = options.clock.after(options.timeoutMs, () => {
      try { child.kill() } catch { /* ignore */ }
      finish({ ok: false, cause: 'daemon_timeout', message: '内置画室启动或响应超时。' })
    })

    child.once('error', (err) => {
      options.signal?.removeEventListener('abort', onAbort)
      finish({
        ok: false,
        cause: 'python_process_error',
        message: `内置画室进程执行异常（${err.message}）。`,
      })
    })

    child.once('exit', (code) => {
      options.signal?.removeEventListener('abort', onAbort)
      const trimmed = stdout.trim()
      const lastLine = trimmed.split(/\r?\n/).filter(Boolean).at(-1) ?? ''
      let parsed: Record<string, unknown> | null = null
      if (lastLine.startsWith('{')) {
        try {
          parsed = JSON.parse(lastLine) as Record<string, unknown>
        } catch {
          parsed = null
        }
      }
      if (code === 0 && parsed && parsed.ok !== false) {
        finish({ ok: true, data: parsed })
        return
      }
      const errCode = typeof parsed?.code === 'string' ? parsed.code : `exit_${code ?? 'null'}`
      const errMsg = typeof parsed?.error === 'string'
        ? parsed.error
        : `内置画室命令未通过（${errCode}）${stderr ? `：${stderr.trim().slice(0, 160)}` : ''}`
      finish({ ok: false, cause: errCode, message: errMsg })
    })
  })
}

export interface ManagedAtelierDaemonOptions {
  location: BuiltinAtelierLocation | null
  managedHomePath: string
  clock: Clock
  preferredPort?: number
  idleTimeoutMs?: number
  hasActiveWork?: () => boolean
  openEntryFile?: (entryFilePath: string) => Promise<void>
  onStateChanged?: () => void
}

export interface ManagedAtelierDaemon {
  isAvailable(): boolean
  isRunning(): boolean
  bundleRoot(): string | null
  homePath(): string
  touchActivity(): void
  ensureAwake(options?: {
    mintFreshEntry?: boolean
    signal?: AbortSignal
  }): Promise<
    | { ok: true; bundleRoot: string; homePath: string; url: string; entryPath?: string }
    | { ok: false; cause: string; message: string }
  >
  openStudio(): Promise<{ ok: true; url: string } | { ok: false; cause: string; message: string }>
  reap(reason: 'mode_off' | 'lights_out' | 'idle' | 'switch_external' | 'app_quit'): Promise<void>
}

export function createManagedAtelierDaemon(
  options: ManagedAtelierDaemonOptions,
): ManagedAtelierDaemon {
  const { location, managedHomePath, clock } = options
  const preferredPort = options.preferredPort ?? 19250
  const idleTimeoutMs = options.idleTimeoutMs ?? 10 * 60_000

  let running = false
  let lastUrl = ''
  let studioOpenedUntilMs = 0
  let cancelIdleTimer: (() => void) | null = null
  let wakePromise: Promise<
    | { ok: true; bundleRoot: string; homePath: string; url: string; entryPath?: string }
    | { ok: false; cause: string; message: string }
  > | null = null

  const clearIdle = () => {
    cancelIdleTimer?.()
    cancelIdleTimer = null
  }

  const scheduleIdleReap = () => {
    clearIdle()
    if (!running || idleTimeoutMs <= 0) return
    cancelIdleTimer = clock.after(idleTimeoutMs, () => {
      cancelIdleTimer = null
      if (!running) return
      if (options.hasActiveWork?.() || clock.nowMs() < studioOpenedUntilMs) {
        scheduleIdleReap()
        return
      }
      void reap('idle')
    })
  }

  const buildDaemonEnv = (): NodeJS.ProcessEnv => {
    const tmp = join(managedHomePath, 'tmp')
    try { mkdirSync(tmp, { recursive: true }) } catch { /* handled by atelier */ }
    const env = buildMinimalSubprocessEnv(managedHomePath)
    env.TEMP = tmp
    env.TMP = tmp
    env.ATELIER_V2_PORT = String(preferredPort)
    return env
  }

  const isSeededOnDisk = (): boolean =>
    existsSync(join(managedHomePath, 'atelier.sqlite'))
    && existsSync(join(managedHomePath, 'workspace.json'))
    && existsSync(join(managedHomePath, 'edition.p07'))

  const ensureAwake: ManagedAtelierDaemon['ensureAwake'] = async (wakeOpts) => {
    if (!location) {
      return {
        ok: false,
        cause: 'builtin_unavailable',
        message: '当前环境未找到内置画室运行时，可在高级设置中选择外部画室目录。',
      }
    }
    if (wakePromise && !wakeOpts?.mintFreshEntry) {
      return wakePromise
    }

    const performWake = async () => {
      mkdirSync(dirname(managedHomePath), { recursive: true })
      mkdirSync(managedHomePath, { recursive: true })
      const env = buildDaemonEnv()
      const v2Cwd = dirname(location.atelierPyPath)

      // First-boot seed initialization (creates user-local DPAPI keys + imports sanitized V3 seed)
      if (!isSeededOnDisk() && location.seedBootstrapPy && location.seedDir) {
        const bootRes = await runPythonJson({
          pythonPath: location.verified.pythonPath,
          scriptPath: location.seedBootstrapPy,
          args: ['--home', managedHomePath, '--seed', location.seedDir],
          cwd: v2Cwd,
          env,
          timeoutMs: 90_000,
          clock,
          signal: wakeOpts?.signal,
        })
        if (!bootRes.ok) {
          return bootRes
        }
      }

      const startRes = await runPythonJson({
        pythonPath: location.verified.pythonPath,
        scriptPath: location.atelierPyPath,
        args: ['start', '--no-browser', '--json'],
        cwd: v2Cwd,
        env,
        timeoutMs: 45_000,
        clock,
        signal: wakeOpts?.signal,
      })
      if (!startRes.ok) {
        running = false
        options.onStateChanged?.()
        return startRes
      }

      const url = typeof startRes.data.url === 'string' ? startRes.data.url : `http://127.0.0.1:${preferredPort}`
      const entryPath = typeof startRes.data.entry === 'string' ? startRes.data.entry : undefined
      running = true
      lastUrl = url
      scheduleIdleReap()
      options.onStateChanged?.()
      return {
        ok: true as const,
        bundleRoot: location.bundleRoot,
        homePath: managedHomePath,
        url,
        ...(entryPath ? { entryPath } : {}),
      }
    }

    const p = performWake().finally(() => {
      if (wakePromise === p) wakePromise = null
    })
    if (!wakeOpts?.mintFreshEntry) {
      wakePromise = p
    }
    return p
  }

  const openStudio: ManagedAtelierDaemon['openStudio'] = async () => {
    const woke = await ensureAwake({ mintFreshEntry: true })
    if (!woke.ok) return woke
    if (!woke.entryPath) {
      return {
        ok: false,
        cause: 'missing_launch_entry',
        message: '内置画室已启动，但未返回一次性认证启动页。',
      }
    }
    const resolvedEntry = resolve(woke.entryPath)
    const launchDir = resolve(managedHomePath, 'launch')
    const baseName = resolvedEntry.split(/[\\/]/).at(-1) ?? ''
    if (
      dirname(resolvedEntry).toLowerCase() !== launchDir.toLowerCase()
      || !ENTRY_FILE_RE.test(baseName)
      || !existsSync(resolvedEntry)
      || lstatSync(resolvedEntry).isSymbolicLink()
    ) {
      return {
        ok: false,
        cause: 'unsafe_launch_entry',
        message: '内置画室启动页路径校验未通过，已阻止打开。',
      }
    }

    // Keep Studio alive for 30 minutes of interactive browser work without aggressive idle reaping
    studioOpenedUntilMs = clock.nowMs() + 30 * 60_000
    scheduleIdleReap()
    if (options.openEntryFile) {
      await options.openEntryFile(resolvedEntry)
    }
    return { ok: true, url: woke.url || lastUrl }
  }

  const reap: ManagedAtelierDaemon['reap'] = async (reason) => {
    clearIdle()
    if (!location) {
      running = false
      return
    }
    if (reason === 'mode_off' && clock.nowMs() < studioOpenedUntilMs) {
      // User recently opened the Atelier Studio browser workbench; let them finish editing
      scheduleIdleReap()
      return
    }
    const descriptorPath = join(managedHomePath, 'instance.json')
    if (!running && !existsSync(descriptorPath)) {
      return
    }
    running = false
    studioOpenedUntilMs = 0
    options.onStateChanged?.()
    const env = buildDaemonEnv()
    await runPythonJson({
      pythonPath: location.verified.pythonPath,
      scriptPath: location.atelierPyPath,
      args: ['stop', '--json'],
      cwd: dirname(location.atelierPyPath),
      env,
      timeoutMs: reason === 'app_quit' ? 8_000 : 15_000,
      clock,
    })
  }

  return {
    isAvailable: () => Boolean(location),
    isRunning: () => running,
    bundleRoot: () => location?.bundleRoot ?? null,
    homePath: () => managedHomePath,
    touchActivity: () => {
      if (running) scheduleIdleReap()
    },
    ensureAwake,
    openStudio,
    reap,
  }
}
