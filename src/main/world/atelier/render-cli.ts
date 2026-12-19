import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, normalize, parse as parsePath, resolve, sep } from 'node:path'
import {
  RC1_MAX_RESPONSE_BYTES,
  type Rc1Capabilities, type Rc1Job, type Rc1Target,
} from '../../../shared/atelier-rc1'
import type { Clock } from '../../clock'
import { systemClock } from '../../clock'
import type {
  AtelierClient, AtelierClientErrorCategory, AtelierClientResult,
  AtelierImageSuccess, AtelierLookupSuccess, AtelierStatusSuccess, AtelierSubmitSuccess,
} from './rc1-client'
import {
  parseStrictJson, validateRc1CapabilitiesValue, validateRc1JobValue,
} from './rc1-wire'

const REL_PYTHON = join('.local', 'atelier-v2', 'runtime', 'python', 'python.exe')
const REL_RENDER_PY = join('v2', 'render.py')
const RUN_ID_RE = /^[0-9a-f]{32}$/
const MAX_STDERR_BYTES = 16 * 1024
const REAL_ATELIER_DENYLIST = ['d:\\lca-atelier']

export interface VerifiedInstallRoot {
  rootPath: string
  pythonPath: string
  renderPyPath: string
  pythonSha256: string
  renderPySha256: string
  identity: string
  fingerprintShort: string
}

export type RootVerifyResult =
  | { ok: true; root: VerifiedInstallRoot }
  | { ok: false; cause: string; message: string }

export type WorkspaceVerifyResult =
  | { ok: true; workspacePath: string }
  | { ok: false; cause: string; message: string }

const sha256File = (filePath: string) => createHash('sha256').update(readFileSync(filePath)).digest('hex')
const sha256Text = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')

function normCompare(p: string): string {
  const n = normalize(p).replace(/[\\/]+$/, '')
  return process.platform === 'win32' ? n.toLowerCase() : n
}

function isDeniedRealAtelierPath(candidate: string): boolean {
  const lowered = normCompare(candidate)
  return REAL_ATELIER_DENYLIST.some(prefix => lowered === prefix || lowered.startsWith(`${prefix}\\`) || lowered.startsWith(`${prefix}/`))
}

function isDriveAbsolutePath(raw: string): boolean {
  if (!raw || /[\0\r\n]/.test(raw)) return false
  if (raw.startsWith('\\\\') || raw.startsWith('//')) return false // reject UNC / device paths
  if (raw.split(/[\\/]/).includes('..')) return false
  if (process.platform === 'win32') return /^[A-Za-z]:[\\/]/.test(raw)
  return isAbsolute(raw)
}

/**
 * Walks every path segment from filesystem root down to target and rejects
 * any symbolic link, junction, or reparse point, plus verifies realpath match.
 */
function verifyNoReparsePoints(targetPath: string): { ok: true; realPath: string } | { ok: false; cause: string } {
  const resolved = resolve(targetPath)
  const parsed = parsePath(resolved)
  const rest = resolved.slice(parsed.root.length).split(/[\\/]+/).filter(Boolean)
  let current = parsed.root
  for (const part of rest) {
    current = join(current, part)
    let st
    try {
      st = lstatSync(current)
    } catch {
      return { ok: false, cause: 'path_missing' }
    }
    if (st.isSymbolicLink()) return { ok: false, cause: 'reparse_or_symlink_forbidden' }
  }
  let real: string
  try {
    real = realpathSync(resolved)
  } catch {
    return { ok: false, cause: 'realpath_failed' }
  }
  if (normCompare(real) !== normCompare(resolved)) {
    return { ok: false, cause: 'reparse_or_symlink_forbidden' }
  }
  return { ok: true, realPath: real }
}

function verifyRegularFileInside(rootReal: string, relPath: string): { ok: true; fullPath: string; sha256: string } | { ok: false; cause: string } {
  const full = resolve(rootReal, relPath)
  const rootPrefix = normCompare(rootReal) + sep
  if (!normCompare(full).startsWith(rootPrefix)) {
    return { ok: false, cause: 'path_escapes_root' }
  }
  const clean = verifyNoReparsePoints(full)
  if (!clean.ok) return clean
  let st
  try {
    st = lstatSync(clean.realPath)
  } catch {
    return { ok: false, cause: 'file_missing' }
  }
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1) {
    return { ok: false, cause: 'not_regular_unique_file' }
  }
  try {
    return { ok: true, fullPath: clean.realPath, sha256: sha256File(clean.realPath) }
  } catch {
    return { ok: false, cause: 'file_unreadable' }
  }
}

export function verifyAtelierInstallRoot(
  rootPath: string,
  options?: { allowRealAtelier?: boolean },
): RootVerifyResult {
  const allowReal = options?.allowRealAtelier === true && process.env.LCA_FORBID_REAL_ATELIER !== '1'
  if (!isDriveAbsolutePath(rootPath)) {
    return { ok: false, cause: 'invalid_root_path', message: '安装根必须是本机绝对路径，不支持相对路径或网络路径。' }
  }
  const resolved = resolve(rootPath)
  if (!allowReal && isDeniedRealAtelierPath(resolved)) {
    return { ok: false, cause: 'real_atelier_forbidden', message: '当前模式禁止指向真实画室目录。' }
  }
  const rootCheck = verifyNoReparsePoints(resolved)
  if (!rootCheck.ok) {
    return { ok: false, cause: rootCheck.cause, message: '安装根不存在或包含符号链接/重解析点。' }
  }
  if (!allowReal && isDeniedRealAtelierPath(rootCheck.realPath)) {
    return { ok: false, cause: 'real_atelier_forbidden', message: '当前模式禁止指向真实画室目录。' }
  }
  const rootStat = lstatSync(rootCheck.realPath)
  if (!rootStat.isDirectory()) {
    return { ok: false, cause: 'root_not_directory', message: '安装根不是有效目录。' }
  }

  const py = verifyRegularFileInside(rootCheck.realPath, REL_PYTHON)
  if (!py.ok) {
    return { ok: false, cause: `python_${py.cause}`, message: '未找到受信任的独立 Python 解释器（.local/atelier-v2/runtime/python/python.exe）。' }
  }
  const script = verifyRegularFileInside(rootCheck.realPath, REL_RENDER_PY)
  if (!script.ok) {
    return { ok: false, cause: `render_py_${script.cause}`, message: '未找到配套客户端脚本（v2/render.py）。' }
  }

  const digest = sha256Text(`${normCompare(rootCheck.realPath)}\n${py.sha256}\n${script.sha256}`)
  return {
    ok: true,
    root: {
      rootPath: rootCheck.realPath,
      pythonPath: py.fullPath,
      renderPyPath: script.fullPath,
      pythonSha256: py.sha256,
      renderPySha256: script.sha256,
      identity: `render-cli:${digest.slice(0, 16)}`,
      fingerprintShort: digest.slice(0, 10),
    },
  }
}

export function assertInstallRootUnchanged(verified: VerifiedInstallRoot, options?: { allowRealAtelier?: boolean }): { ok: true } | { ok: false; cause: string } {
  const recheck = verifyAtelierInstallRoot(verified.rootPath, options)
  if (!recheck.ok) return { ok: false, cause: recheck.cause }
  if (recheck.root.pythonSha256 !== verified.pythonSha256 || recheck.root.renderPySha256 !== verified.renderPySha256) {
    return { ok: false, cause: 'install_root_binary_changed' }
  }
  if (recheck.root.identity !== verified.identity) {
    return { ok: false, cause: 'install_root_identity_changed' }
  }
  return { ok: true }
}

export function verifyAtelierWorkspace(
  workspacePath: string,
  options?: { allowRealAtelier?: boolean },
): WorkspaceVerifyResult {
  const allowReal = options?.allowRealAtelier === true && process.env.LCA_FORBID_REAL_ATELIER !== '1'
  if (!isDriveAbsolutePath(workspacePath)) {
    return { ok: false, cause: 'invalid_workspace_path', message: '隔离工作区必须是本机绝对路径。' }
  }
  const resolved = resolve(workspacePath)
  if (!allowReal && isDeniedRealAtelierPath(resolved)) {
    return { ok: false, cause: 'real_atelier_forbidden', message: '当前模式禁止指向真实画室工作区。' }
  }
  const check = verifyNoReparsePoints(resolved)
  if (!check.ok) {
    return { ok: false, cause: check.cause, message: '工作区目录不存在或包含符号链接/重解析点。' }
  }
  if (!allowReal && isDeniedRealAtelierPath(check.realPath)) {
    return { ok: false, cause: 'real_atelier_forbidden', message: '当前模式禁止指向真实画室工作区。' }
  }
  if (!lstatSync(check.realPath).isDirectory()) {
    return { ok: false, cause: 'workspace_not_directory', message: '工作区路径不是目录。' }
  }
  return { ok: true, workspacePath: check.realPath }
}

/**
 * Strictly minimal environment for spawning the bundled Render CLI.
 * Always strips inherited ATELIER_V2_HOME, PYTHONPATH, proxies, and secrets.
 */
export function buildMinimalSubprocessEnv(explicitWorkspace?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  const allowKeys = [
    'SystemRoot', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'PATHEXT',
    'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'LOCALAPPDATA', 'USERPROFILE',
  ]
  for (const key of allowKeys) {
    const val = process.env[key]
    if (typeof val === 'string' && val.length > 0) env[key] = val
  }
  const sysRoot = process.env.SystemRoot || 'C:\\Windows'
  env.PATH = process.platform === 'win32'
    ? `${join(sysRoot, 'System32')};${sysRoot}`
    : '/usr/bin:/bin'
  env.PYTHONUTF8 = '1'
  env.PYTHONNOUSERSITE = '1'
  if (explicitWorkspace) {
    env.ATELIER_V2_HOME = explicitWorkspace
  }
  return env
}

function scopeLexInts(lexInts: ReadonlySet<string>, prefix: string): Set<string> {
  const scoped = new Set<string>()
  for (const ptr of lexInts) {
    if (ptr === prefix) scoped.add('')
    else if (ptr.startsWith(`${prefix}/`)) scoped.add(ptr.slice(prefix.length))
  }
  return scoped
}

function mapExitToCategory(exitCode: number | null, http?: number): AtelierClientErrorCategory {
  if (exitCode === 2) return 'input_invalid'
  if (exitCode === 3) return 'offline_or_auth'
  if (exitCode === 4) {
    if (http === 401 || http === 403) return 'offline_or_auth'
    return 'http_rejected'
  }
  if (exitCode === 5) return 'terminal_no_image'
  if (exitCode === 6) return 'timeout'
  return 'receipt_or_io'
}

function killChildSafe(child: ChildProcessWithoutNullStreams): void {
  try {
    if (!child.killed && child.exitCode === null) {
      child.kill('SIGKILL')
    }
  } catch { /* ignore */ }
}

export interface RenderCliOptions {
  root: VerifiedInstallRoot
  /** Optional explicitly verified isolated ATELIER_V2_HOME workspace directory. */
  workspacePath?: string
  allowRealAtelier?: boolean
  clock?: Pick<Clock, 'after' | 'nowMs'>
  /** Timeout seconds passed to Render CLI for each operation. */
  timeouts?: {
    capabilitiesSec?: number
    submitSec?: number
    lookupSec?: number
    statusSec?: number
    imageSec?: number
  }
  /** Extra wall-clock grace added on top of CLI timeout before host force-kills a hung child. */
  hardKillGraceMs?: number
}

interface RawExecResult {
  exitCode: number | null
  signal: NodeJS.Signals | null
  stdout: Buffer
  stderr: Buffer
  timedOut: boolean
  oversized: boolean
  spawnError?: string
}

export function createRenderCliClient(options: RenderCliOptions): AtelierClient {
  const clock = options.clock ?? systemClock
  const timeouts = {
    capabilitiesSec: options.timeouts?.capabilitiesSec ?? 5,
    submitSec: options.timeouts?.submitSec ?? 8,
    lookupSec: options.timeouts?.lookupSec ?? 5,
    statusSec: options.timeouts?.statusSec ?? 5,
    imageSec: options.timeouts?.imageSec ?? 30,
  }
  const hardKillGraceMs = options.hardKillGraceMs ?? 2_000

  let verifiedWorkspace: string | undefined
  if (options.workspacePath) {
    const wsCheck = verifyAtelierWorkspace(options.workspacePath, { allowRealAtelier: options.allowRealAtelier })
    if (!wsCheck.ok) throw new Error(`RENDER_CLI_WORKSPACE_INVALID:${wsCheck.cause}`)
    verifiedWorkspace = wsCheck.workspacePath
  }

  const runSubprocess = (
    opArgs: string[],
    stdinUtf8: string | null,
    hardTimeoutMs: number,
    signal: AbortSignal,
  ): Promise<RawExecResult> => new Promise(resolveExec => {
    if (signal.aborted) {
      resolveExec({ exitCode: null, signal: null, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), timedOut: true, oversized: false })
      return
    }

    const fullArgs = ['-I', '-B', '-X', 'utf8', REL_RENDER_PY, ...opArgs]
    const child = spawn(options.root.pythonPath, fullArgs, {
      cwd: options.root.rootPath,
      shell: false,
      windowsHide: true,
      env: buildMinimalSubprocessEnv(verifiedWorkspace),
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    const stdoutChunks: Buffer[] = []
    let stdoutLen = 0
    const stderrChunks: Buffer[] = []
    let stderrLen = 0
    let timedOut = false
    let oversized = false
    let settled = false

    const finish = (res: RawExecResult) => {
      if (settled) return
      settled = true
      cancelTimer()
      signal.removeEventListener('abort', onAbort)
      resolveExec(res)
    }

    const onAbort = () => {
      timedOut = true
      killChildSafe(child)
    }
    signal.addEventListener('abort', onAbort, { once: true })

    const cancelTimer = clock.after(hardTimeoutMs, () => {
      timedOut = true
      killChildSafe(child)
    })

    child.stdout.on('data', (chunk: Buffer) => {
      if (oversized) return
      stdoutLen += chunk.length
      if (stdoutLen > RC1_MAX_RESPONSE_BYTES) {
        oversized = true
        killChildSafe(child)
        return
      }
      stdoutChunks.push(chunk)
    })

    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrLen >= MAX_STDERR_BYTES) return
      const keep = chunk.subarray(0, Math.max(0, MAX_STDERR_BYTES - stderrLen))
      stderrLen += keep.length
      stderrChunks.push(keep)
    })

    child.stdin.on('error', () => { /* child may exit early on bad args */ })

    if (stdinUtf8 !== null) {
      child.stdin.end(Buffer.from(stdinUtf8, 'utf8'))
    } else {
      child.stdin.end()
    }

    child.on('error', err => {
      finish({
        exitCode: null,
        signal: null,
        stdout: Buffer.concat(stdoutChunks),
        stderr: Buffer.concat(stderrChunks),
        timedOut,
        oversized,
        spawnError: err.message,
      })
    })

    child.on('close', (code, sig) => {
      finish({
        exitCode: code,
        signal: sig,
        stdout: Buffer.concat(stdoutChunks),
        stderr: Buffer.concat(stderrChunks),
        timedOut,
        oversized,
      })
    })
  })

  function parseSingleLineReceipt(raw: RawExecResult): { ok: true; obj: Record<string, unknown>; lexInts: ReadonlySet<string> } | { ok: false; cause: string } {
    if (raw.oversized) return { ok: false, cause: 'stdout_too_large' }
    if (raw.stdout.length === 0) return { ok: false, cause: 'empty_stdout' }
    let text: string
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(raw.stdout)
    } catch {
      return { ok: false, cause: 'invalid_utf8_stdout' }
    }
    // Strip at most ONE trailing CRLF/LF; reject multi-line or mixed stdout!
    const trimmedTrailing = text.endsWith('\r\n')
      ? text.slice(0, -2)
      : text.endsWith('\n')
        ? text.slice(0, -1)
        : text
    if (!trimmedTrailing || trimmedTrailing.includes('\n') || trimmedTrailing.includes('\r')) {
      return { ok: false, cause: 'multiline_or_mixed_stdout' }
    }
    let parsed
    try {
      parsed = parseStrictJson(trimmedTrailing, RC1_MAX_RESPONSE_BYTES)
    } catch (err) {
      return { ok: false, cause: err instanceof Error ? err.message : 'bad_json_stdout' }
    }
    if (!parsed.value || typeof parsed.value !== 'object' || Array.isArray(parsed.value)) {
      return { ok: false, cause: 'receipt_not_object' }
    }
    return { ok: true, obj: parsed.value as Record<string, unknown>, lexInts: parsed.lexInts }
  }

  function extractJobAndCheckOuter(
    obj: Record<string, unknown>,
    lexInts: ReadonlySet<string>,
    opts?: { expectedId?: string; expectedTarget?: Rc1Target; expectedKey?: string },
  ): { ok: true; job: Rc1Job } | { ok: false; cause: string } {
    const jobCheck = validateRc1JobValue(obj.job, scopeLexInts(lexInts, '/job'), {
      expectedId: opts?.expectedId,
      expectedTarget: opts?.expectedTarget,
    })
    if (!jobCheck.ok) return { ok: false, cause: `job_${jobCheck.reason}` }
    const job = jobCheck.job
    if (obj.id !== job.id) return { ok: false, cause: 'outer_inner_id_mismatch' }
    if (obj.state !== job.state) return { ok: false, cause: 'outer_inner_state_mismatch' }
    if (obj.release !== job.release) return { ok: false, cause: 'outer_inner_release_mismatch' }
    if (obj.ready !== undefined && obj.ready !== (job.state === 'delivered')) return { ok: false, cause: 'outer_inner_ready_mismatch' }
    if (obj.recordedState !== undefined && obj.recordedState !== job.recordedState) return { ok: false, cause: 'outer_inner_recorded_state_mismatch' }
    if (opts?.expectedKey !== undefined && obj.key !== opts.expectedKey) {
      return { ok: false, cause: 'outer_key_mismatch' }
    }
    return { ok: true, job }
  }

  function buildErrorFromReceipt(
    op: 'capabilities' | 'submit' | 'lookup' | 'status' | 'image',
    raw: RawExecResult,
    parsed: ReturnType<typeof parseSingleLineReceipt>,
    expected?: { expectedId?: string; expectedTarget?: Rc1Target; expectedKey?: string },
  ): AtelierClientResult<never> {
    if (raw.spawnError) {
      return {
        ok: false,
        category: 'receipt_or_io',
        exitCode: null,
        cause: 'spawn_failed',
        definiteNotSent: true,
      }
    }
    if (raw.timedOut) {
      return {
        ok: false,
        category: 'timeout',
        exitCode: 6,
        cause: 'process_timeout',
        definiteNotSent: op !== 'submit',
      }
    }
    if (!parsed.ok) {
      return {
        ok: false,
        category: raw.exitCode === 2 ? 'input_invalid' : 'receipt_or_io',
        exitCode: raw.exitCode ?? 7,
        cause: raw.exitCode === 2 ? 'cli_args_rejected' : parsed.cause,
        definiteNotSent: op !== 'submit' || raw.exitCode === 2,
      }
    }

    const obj = parsed.obj
    const http = typeof obj.http === 'number' && Number.isInteger(obj.http) ? obj.http : undefined
    const cause = typeof obj.cause === 'string' && obj.cause.length > 0
      ? obj.cause
      : typeof obj.code === 'string' && obj.code.length > 0
        ? obj.code
        : undefined
    // A syntactically valid id alone is not proof of this order. An invalid
    // envelope must leave the caller on the original-key lookup path.
    const knownId = typeof obj.id === 'string' && RUN_ID_RE.test(obj.id)
      && (!expected?.expectedKey || obj.key === expected.expectedKey)
      && (!expected?.expectedId || obj.id === expected.expectedId) ? obj.id : undefined

    // Preserve verified job even on non-zero exit (especially exit 5 failed/rejected/unknown)!
    let verifiedJob: Rc1Job | undefined
    if (obj.job !== undefined) {
      const checked = extractJobAndCheckOuter(obj, parsed.lexInts, expected)
      if (!checked.ok) {
        return {
          ok: false,
          category: 'receipt_or_io',
          exitCode: raw.exitCode ?? 7,
          http,
          cause: checked.cause,
          definiteNotSent: false,
        }
      }
      verifiedJob = checked.job
    }

    // Check ok/exitCode consistency
    if (obj.ok !== false || (verifiedJob && (raw.exitCode !== 5 ||
      !['failed', 'rejected', 'unknown'].includes(verifiedJob.state) || (http !== 200 && !(op === 'submit' && http === 202))))) {
      return {
        ok: false,
        category: 'receipt_or_io',
        exitCode: raw.exitCode ?? 7,
        http,
        cause: 'inconsistent_error_receipt',
        definiteNotSent: false,
      }
    }

    const category = mapExitToCategory(raw.exitCode, http)
    const definiteNotSent = op !== 'submit'
      || raw.exitCode === 2
      || (raw.exitCode === 4 && http !== undefined && http >= 400 && http < 500 && !verifiedJob && !knownId)

    return {
      ok: false,
      category,
      exitCode: raw.exitCode,
      http,
      cause: cause ?? category,
      definiteNotSent,
      ...(verifiedJob ? { job: verifiedJob } : {}),
      ...(verifiedJob?.id || knownId ? { knownId: verifiedJob?.id ?? knownId } : {}),
      ...(verifiedJob?.recordedState ? { recordedState: verifiedJob.recordedState } : {}),
    }
  }

  function preflightCheck(): AtelierClientResult<never> | null {
    const rootOk = assertInstallRootUnchanged(options.root, { allowRealAtelier: options.allowRealAtelier })
    if (!rootOk.ok) {
      return {
        ok: false,
        category: 'root_invalid',
        exitCode: null,
        cause: rootOk.cause,
        definiteNotSent: true,
      }
    }
    if (verifiedWorkspace) {
      const wsOk = verifyAtelierWorkspace(verifiedWorkspace, { allowRealAtelier: options.allowRealAtelier })
      if (!wsOk.ok) {
        return {
          ok: false,
          category: 'root_invalid',
          exitCode: null,
          cause: wsOk.cause,
          definiteNotSent: true,
        }
      }
    }
    return null
  }

  return {
    kind: 'render-cli',
    identity: options.root.identity,

    async capabilities(signal): Promise<AtelierClientResult<Rc1Capabilities>> {
      const pre = preflightCheck()
      if (pre) return pre
      const raw = await runSubprocess(
        ['--capabilities', '--timeout', String(timeouts.capabilitiesSec), '--json'],
        null,
        timeouts.capabilitiesSec * 1000 + hardKillGraceMs,
        signal,
      )
      const parsed = parseSingleLineReceipt(raw)
      if (raw.exitCode !== 0 || raw.timedOut || raw.spawnError || !parsed.ok) {
        return buildErrorFromReceipt('capabilities', raw, parsed)
      }
      if (parsed.obj.ok !== true) {
        return { ok: false, category: 'receipt_or_io', exitCode: 7, cause: 'exit0_not_ok', definiteNotSent: true }
      }
      const capsCheck = validateRc1CapabilitiesValue(parsed.obj.capabilities, scopeLexInts(parsed.lexInts, '/capabilities'))
      if (!capsCheck.ok) {
        return { ok: false, category: 'receipt_or_io', exitCode: 7, cause: `capabilities_${capsCheck.reason}`, definiteNotSent: true }
      }
      if (parsed.obj.http !== 200) return { ok: false, category: 'receipt_or_io', exitCode: 7, cause: 'unexpected_capabilities_http', definiteNotSent: true }
      return { ok: true, http: 200, exitCode: 0, value: capsCheck.value }
    },

    async submit(key, body, signal, opts): Promise<AtelierClientResult<AtelierSubmitSuccess>> {
      const pre = preflightCheck()
      if (pre) return pre
      opts?.beforeSend?.()
      const raw = await runSubprocess(
        ['--body-stdin', '--key', key, '--submit-only', '--timeout', String(timeouts.submitSec), '--json'],
        body,
        timeouts.submitSec * 1000 + hardKillGraceMs,
        signal,
      )
      const parsed = parseSingleLineReceipt(raw)
      if (raw.exitCode !== 0 || raw.timedOut || raw.spawnError || !parsed.ok) {
        return buildErrorFromReceipt('submit', raw, parsed, { expectedKey: key })
      }
      if (parsed.obj.ok !== true) {
        return { ok: false, category: 'receipt_or_io', exitCode: 7, cause: 'exit0_not_ok', definiteNotSent: false }
      }
      const http = parsed.obj.http
      if (http !== 200 && http !== 202) {
        return { ok: false, category: 'receipt_or_io', exitCode: 7, cause: 'unexpected_submit_http', definiteNotSent: false }
      }
      const checked = extractJobAndCheckOuter(parsed.obj, parsed.lexInts, { expectedKey: key })
      if (!checked.ok) {
        return { ok: false, category: 'receipt_or_io', exitCode: 7, cause: checked.cause, definiteNotSent: false }
      }
      return { ok: true, http, exitCode: 0, value: { http, job: checked.job } }
    },

    async lookup(key, body, signal): Promise<AtelierClientResult<AtelierLookupSuccess>> {
      const pre = preflightCheck()
      if (pre) return pre
      const raw = await runSubprocess(
        ['--lookup', '--body-stdin', '--key', key, '--timeout', String(timeouts.lookupSec), '--json'],
        body,
        timeouts.lookupSec * 1000 + hardKillGraceMs,
        signal,
      )
      const parsed = parseSingleLineReceipt(raw)
      if (raw.exitCode !== 0 || raw.timedOut || raw.spawnError || !parsed.ok) {
        return buildErrorFromReceipt('lookup', raw, parsed, { expectedKey: key })
      }
      if (parsed.obj.http !== 200) return { ok: false, category: 'receipt_or_io', exitCode: 7, cause: 'unexpected_lookup_http', definiteNotSent: true }
      if (parsed.obj.ok !== true) {
        return { ok: false, category: 'receipt_or_io', exitCode: 7, cause: 'exit0_not_ok', definiteNotSent: true }
      }
      const checked = extractJobAndCheckOuter(parsed.obj, parsed.lexInts, { expectedKey: key })
      if (!checked.ok) {
        return { ok: false, category: 'receipt_or_io', exitCode: 7, cause: checked.cause, definiteNotSent: true }
      }
      return { ok: true, http: 200, exitCode: 0, value: { http: 200, job: checked.job } }
    },

    async status(id, expectedTarget, signal): Promise<AtelierClientResult<AtelierStatusSuccess>> {
      const pre = preflightCheck()
      if (pre) return pre
      if (!RUN_ID_RE.test(id)) {
        return { ok: false, category: 'input_invalid', exitCode: 2, cause: 'invalid_run_id', definiteNotSent: true }
      }
      const raw = await runSubprocess(
        ['--status', id, '--timeout', String(timeouts.statusSec), '--json'],
        null,
        timeouts.statusSec * 1000 + hardKillGraceMs,
        signal,
      )
      const parsed = parseSingleLineReceipt(raw)
      if (raw.exitCode !== 0 || raw.timedOut || raw.spawnError || !parsed.ok) {
        return buildErrorFromReceipt('status', raw, parsed, { expectedId: id, expectedTarget })
      }
      if (parsed.obj.http !== 200) return { ok: false, category: 'receipt_or_io', exitCode: 7, cause: 'unexpected_status_http', definiteNotSent: true }
      if (parsed.obj.ok !== true) {
        return { ok: false, category: 'receipt_or_io', exitCode: 7, cause: 'exit0_not_ok', definiteNotSent: true }
      }
      const checked = extractJobAndCheckOuter(parsed.obj, parsed.lexInts, { expectedId: id, expectedTarget })
      if (!checked.ok) {
        return { ok: false, category: 'receipt_or_io', exitCode: 7, cause: checked.cause, definiteNotSent: true }
      }
      return { ok: true, http: 200, exitCode: 0, value: { http: 200, job: checked.job } }
    },

    async image(id, expectedJob, outPath, signal): Promise<AtelierClientResult<AtelierImageSuccess>> {
      const pre = preflightCheck()
      if (pre) return pre
      if (!RUN_ID_RE.test(id) || !isDriveAbsolutePath(outPath) || !outPath.toLowerCase().endsWith('.png')) {
        return { ok: false, category: 'input_invalid', exitCode: 2, cause: 'invalid_image_args', definiteNotSent: true }
      }
      if (existsSync(outPath)) {
        return { ok: false, category: 'input_invalid', exitCode: 2, cause: 'out_path_exists', definiteNotSent: true }
      }
      const parentCheck = verifyNoReparsePoints(dirname(outPath))
      if (!parentCheck.ok) {
        return { ok: false, category: 'input_invalid', exitCode: 2, cause: 'out_parent_invalid', definiteNotSent: true }
      }

      const raw = await runSubprocess(
        ['--id', id, '--out', outPath, '--timeout', String(timeouts.imageSec), '--json'],
        null,
        timeouts.imageSec * 1000 + hardKillGraceMs,
        signal,
      )
      const parsed = parseSingleLineReceipt(raw)
      if (raw.exitCode !== 0 || raw.timedOut || raw.spawnError || !parsed.ok) {
        return buildErrorFromReceipt('image', raw, parsed, { expectedId: id, expectedTarget: expectedJob.target })
      }
      if (parsed.obj.http !== 200) return { ok: false, category: 'receipt_or_io', exitCode: 7, cause: 'unexpected_image_http', definiteNotSent: true }
      if (parsed.obj.ok !== true) {
        return { ok: false, category: 'receipt_or_io', exitCode: 7, cause: 'exit0_not_ok', definiteNotSent: true }
      }
      if (parsed.obj.job === undefined) {
        return { ok: false, category: 'receipt_or_io', exitCode: 7, cause: 'missing_image_job', definiteNotSent: true }
      } else {
        const checked = extractJobAndCheckOuter(parsed.obj, parsed.lexInts, {
          expectedId: id,
          expectedTarget: expectedJob.target,
        })
        if (!checked.ok || checked.job.state !== 'delivered' || checked.job.sha256 !== expectedJob.sha256 ||
          checked.job.bytes !== expectedJob.bytes || checked.job.width !== expectedJob.width || checked.job.height !== expectedJob.height) {
          return { ok: false, category: 'receipt_or_io', exitCode: 7, cause: checked.ok ? 'image_job_not_delivered' : checked.cause, definiteNotSent: true }
        }
      }

      const retPath = parsed.obj.path
      const retSha = parsed.obj.sha256
      const retWidth = parsed.obj.width
      const retHeight = parsed.obj.height
      const retBytes = parsed.obj.bytes
      if (typeof retPath !== 'string' || typeof retSha !== 'string'
        || typeof retWidth !== 'number' || typeof retHeight !== 'number' || typeof retBytes !== 'number') {
        return { ok: false, category: 'receipt_or_io', exitCode: 7, cause: 'missing_image_receipt_fields', definiteNotSent: true }
      }
      if (!isDriveAbsolutePath(retPath) || normCompare(retPath) !== normCompare(outPath)) {
        return { ok: false, category: 'receipt_or_io', exitCode: 7, cause: 'returned_path_mismatch', definiteNotSent: true }
      }
      if (retSha !== expectedJob.sha256 || retWidth !== expectedJob.width
        || retHeight !== expectedJob.height || retBytes !== expectedJob.bytes) {
        return { ok: false, category: 'receipt_or_io', exitCode: 7, cause: 'image_receipt_metadata_mismatch', definiteNotSent: true }
      }
      // Verify returned file exists, is not a symlink, and resolves to exact requested outPath
      const fileCheck = verifyNoReparsePoints(outPath)
      if (!fileCheck.ok) {
        return { ok: false, category: 'receipt_or_io', exitCode: 7, cause: `out_file_${fileCheck.cause}`, definiteNotSent: true }
      }
      let retReal: string
      try {
        retReal = realpathSync(retPath)
      } catch {
        return { ok: false, category: 'receipt_or_io', exitCode: 7, cause: 'returned_path_unresolvable', definiteNotSent: true }
      }
      if (normCompare(retReal) !== normCompare(fileCheck.realPath)) {
        return { ok: false, category: 'receipt_or_io', exitCode: 7, cause: 'returned_path_mismatch', definiteNotSent: true }
      }
      return {
        ok: true,
        http: 200,
        exitCode: 0,
        value: {
          path: fileCheck.realPath,
          width: retWidth,
          height: retHeight,
          bytes: retBytes,
          sha256: retSha,
        },
      }
    },
  }
}
