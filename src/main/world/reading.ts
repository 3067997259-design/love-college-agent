import { closeSync, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync, type BigIntStats } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { extname, isAbsolute, join, relative, resolve } from 'node:path'
import { z } from 'zod'
import type { AppCommand, BookReadingView, DeliveryView, PublicErrorCode, WorldItemRecord, WorldOutingRecord } from '../../shared'
import { extensionIdSchema } from '../../shared/extension-contract'
import {
  READING_MAX_CHARS,
  READING_MAX_CHUNK_BYTES,
  READING_MAX_CHUNK_CHARS,
  bookReadingViewSchema,
  readingBindingSchema,
  readingGrantSchema,
  readingMaterialSchema,
  readingProgressReceiptSchema,
  summarizeReadingProgress,
  validateReadingAccess,
  validateReadingBinding,
  validateReadingChunk,
  validateReadingProgress,
  worldReadingCommandSchema,
  type ReadingBinding,
  type ReadingChunk,
  type ReadingGrant,
  type ReadingMaterial,
  type ReadingProgressReceipt,
  type ReadingRange,
} from '../../shared/world-reading'
import { directory, regular } from '../backup/paths'
import { retiredLegacyRuntimePath, sameHistoryOwner } from '../extensions/history'
import type { Clock } from '../clock'
import { calendarDay } from '../life/service'
import type { createDesk } from '../legacy-flow/desk'
import type { ProviderConfig } from '../config/providers'

type Desk = ReturnType<typeof createDesk>
import { startDshHost } from '../dsh/host'
import { dshRoutes } from '../dsh/routes'
import type { WorldRegistry, RegisteredWorldPlace } from './registry'
import {
  worldReadingRuntimePath,
  readArchivedReadingNote,
  readWorldReadingHistory,
  readingNoteRecordSchema,
  registeredWorldPlaceSchema,
  type ExportableReadingEntry,
  type ReadingHistoryOwner,
  type WorldReadingHistoryEntry,
} from './reading-history'

const MAX_SOURCE_BYTES = 8 * 1024 * 1024
const MAX_LEDGER_ENTRIES = 512
const GRANT_TTL_MS = 10 * 60_000
const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')

export class ReadingFailure extends Error {
  constructor(readonly code: PublicErrorCode) {
    super(code)
    this.name = 'ReadingFailure'
  }
}

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff

export function assertCodePointRangeBoundaries(text: string, ranges: readonly ReadingRange[]): void {
  for (const range of ranges) {
    if (range.start < 0 || range.end > text.length || range.end <= range.start) throw new ReadingFailure('invalid-command')
    for (const pos of [range.start, range.end]) {
      if (pos > 0 && pos < text.length && isHighSurrogate(text.charCodeAt(pos - 1)) && isLowSurrogate(text.charCodeAt(pos))) {
        throw new ReadingFailure('invalid-command')
      }
    }
  }
}

/** Deterministic surrogate-safe chunk slicer bounded by both UTF-16 code units and UTF-8 bytes. */
export function nextReadingChunkRange(
  text: string,
  permittedRanges: readonly ReadingRange[],
  receipts: readonly ReadingProgressReceipt[],
  binding: ReadingBinding,
  material: ReadingMaterial,
): ReadingRange | null {
  summarizeReadingProgress(binding, material, receipts)
  const completed = receipts
    .filter(r => r.bindingId === binding.id && r.material.id === material.id && r.material.revision === material.revision && r.material.textSha256 === material.textSha256)
    .map(r => ({ start: r.range.start, end: r.range.end }))
    .sort((a, b) => a.start - b.start)
  const mergedCompleted: ReadingRange[] = []
  for (const range of completed) {
    const last = mergedCompleted.at(-1)
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end)
    else mergedCompleted.push({ ...range })
  }
  let unreadStart: number | null = null
  let unreadEnd = 0
  for (const permitted of permittedRanges) {
    let cursor = permitted.start
    for (const done of mergedCompleted) {
      if (done.end <= cursor) continue
      if (done.start >= permitted.end) break
      if (done.start > cursor) {
        unreadStart = cursor
        unreadEnd = Math.min(permitted.end, done.start)
        break
      }
      cursor = Math.max(cursor, done.end)
    }
    if (unreadStart !== null) break
    if (cursor < permitted.end) {
      unreadStart = cursor
      unreadEnd = permitted.end
      break
    }
  }
  if (unreadStart === null || unreadEnd <= unreadStart) return null
  let cursor = unreadStart
  let utf8Bytes = 0
  while (cursor < unreadEnd) {
    const code = text.codePointAt(cursor)!
    const units = code > 0xffff ? 2 : 1
    const byteCost = code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4
    if (cursor + units > unreadEnd) throw new ReadingFailure('file-unreadable')
    if (cursor + units - unreadStart > READING_MAX_CHUNK_CHARS || utf8Bytes + byteCost > READING_MAX_CHUNK_BYTES) break
    cursor += units
    utf8Bytes += byteCost
  }
  return cursor > unreadStart ? { start: unreadStart, end: cursor } : null
}

function insideGuardedRoot(targetPath: string, guardedRoots: readonly string[]): boolean {
  const normTarget = process.platform === 'win32' ? targetPath.toLowerCase() : targetPath
  for (const root of guardedRoots) {
    if (!root) continue
    let realRoot: string
    try { realRoot = existsSync(root) ? realpathSync(root) : resolve(root) } catch { realRoot = resolve(root) }
    const normRoot = process.platform === 'win32' ? realRoot.toLowerCase() : realRoot
    const rel = relative(normRoot, normTarget)
    if (!rel || (!rel.startsWith('..') && !isAbsolute(rel))) return true
  }
  return false
}

export interface VerifiedLocalText {
  realPath: string
  mediaType: 'text/plain' | 'text/markdown'
  byteLength: number
  sha256: string
  textSha256: string
  totalChars: number
  text: string
}

export function readVerifiedLocalText(filePath: string, guardedRoots: readonly string[]): VerifiedLocalText {
  if (typeof filePath !== 'string' || !filePath.trim() || !isAbsolute(filePath)) throw new ReadingFailure('file-unreadable')
  const resolved = resolve(filePath)
  let stat: BigIntStats
  try { stat = lstatSync(resolved, { bigint: true }) } catch { throw new ReadingFailure('file-unreadable') }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n) throw new ReadingFailure('file-unreadable')
  let realPath: string
  try { realPath = realpathSync(resolved) } catch { throw new ReadingFailure('file-unreadable') }
  const samePath = process.platform === 'win32' ? realPath.toLowerCase() === resolved.toLowerCase() : realPath === resolved
  if (!samePath) throw new ReadingFailure('file-unreadable')
  if (insideGuardedRoot(realPath, guardedRoots)) throw new ReadingFailure('permission-denied')
  const ext = extname(realPath).toLowerCase()
  const mediaType = ext === '.txt' ? 'text/plain' : ext === '.md' || ext === '.markdown' ? 'text/markdown' : null
  if (!mediaType) throw new ReadingFailure('unsupported-file')
  if (stat.size < 1n) throw new ReadingFailure('file-unreadable')
  if (stat.size > BigInt(MAX_SOURCE_BYTES)) throw new ReadingFailure('file-too-large')
  let bytes: Buffer
  const fd = openSync(realPath, 'r')
  try {
    const opened = fstatSync(fd, { bigint: true })
    if (!opened.isFile() || opened.nlink !== 1n || opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size < 1n) {
      throw new ReadingFailure('file-unreadable')
    }
    if (opened.size > BigInt(MAX_SOURCE_BYTES)) throw new ReadingFailure('file-too-large')
    bytes = readFileSync(fd)
    if (BigInt(bytes.length) !== opened.size) throw new ReadingFailure('file-unreadable')
  } finally {
    closeSync(fd)
  }
  if (bytes.includes(0)) throw new ReadingFailure('unsupported-file')
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { throw new ReadingFailure('unsupported-file') }
  if (text.length < 1) throw new ReadingFailure('file-unreadable')
  if (text.length > READING_MAX_CHARS) throw new ReadingFailure('file-too-large')
  if (/[\uD800-\uDFFF]/u.test(text)) throw new ReadingFailure('unsupported-file')
  return {
    realPath,
    mediaType,
    byteLength: bytes.length,
    sha256: digest(bytes),
    textSha256: digest(Buffer.from(text, 'utf8')),
    totalChars: text.length,
    text,
  }
}

const liveEntrySchema = z.strictObject({
  binding: readingBindingSchema,
  material: readingMaterialSchema,
  placeSnapshot: registeredWorldPlaceSchema,
  receipts: z.array(readingProgressReceiptSchema).max(2048),
  notes: z.array(readingNoteRecordSchema).max(2048),
})
type LiveReadingEntry = z.infer<typeof liveEntrySchema>

const ledgerSchema = z.strictObject({
  version: z.literal(1),
  profileId: extensionIdSchema,
  entries: z.array(liveEntrySchema).max(MAX_LEDGER_ENTRIES),
})
type ReadingLedger = z.infer<typeof ledgerSchema>

const privateSourcesSchema = z.strictObject({
  version: z.literal(1),
  files: z.record(extensionIdSchema, z.strictObject({
    path: z.string().min(1).max(4096),
    mediaType: z.enum(['text/plain', 'text/markdown']),
  })),
})
type PrivateSources = z.infer<typeof privateSourcesSchema>

const writePrivateJson = (target: string, value: unknown) => {
  const tmp = `${target}.${randomUUID()}.tmp`
  const fd = openSync(tmp, 'wx', 0o600)
  try { writeFileSync(fd, JSON.stringify(value)); fsyncSync(fd) } finally { closeSync(fd) }
  renameSync(tmp, target)
}

const sanitizeTitle = (raw: string) => {
  const cleaned = [...raw].map(c => {
    const code = c.charCodeAt(0)
    return code <= 31 || code === 127 ? ' ' : c
  }).join('').replace(/\s+/g, ' ').trim()
  return (cleaned || '薄旧书').slice(0, 160)
}

export interface ReadingStepRunnerInput {
  owner: ReadingHistoryOwner
  workId: string
  route: 'follow-main' | 'isolated'
  bucket: 'work' | 'autonomous'
  bookTitle: string
  stepIndex: number
  chunk: ReadingChunk
  turnId: string
  revision: string
  signal: AbortSignal
  /** Opens or binds the exact DSH session ID before issuing the volatile ReadingGrant. */
  bindSession(sessionId: string): ReadingGrant
  /** Re-validates the volatile grant, live source hashes, route and budget before EVERY model step/retry. */
  admitStep(sessionId: string, units: number): boolean
}

export interface ReadingStepRunnerResult {
  sessionId: string
  inputAtMs: number
  completedAtMs: number
  successfulInputReceiptId: string
  inputSha256: string
  noteMarkdown: string
}

export type ReadingStepRunner = (input: ReadingStepRunnerInput) => Promise<ReadingStepRunnerResult>

/**
 * Removes an ephemeral DSH run directory without ever recursing into symbolic links or Windows NTFS junctions
 * (such as `@lca/dsh-bridge` linked by `prepareDshProfile`).
 */
export function removeRunTreeWithoutFollowingLinks(target: string) {
  let stat: ReturnType<typeof lstatSync>
  try { stat = lstatSync(target) } catch { return }
  if (stat.isSymbolicLink()) {
    try { unlinkSync(target) } catch { try { rmdirSync(target) } catch { /* Best-effort link unlink */ } }
    return
  }
  if (!stat.isDirectory()) {
    try { unlinkSync(target) } catch { /* Best-effort file unlink */ }
    return
  }
  let entries: string[]
  try { entries = readdirSync(target) } catch { return }
  for (const name of entries) {
    removeRunTreeWithoutFollowingLinks(join(target, name))
  }
  try { rmdirSync(target) } catch { /* Best-effort directory removal */ }
}

export function createDshReadingRunner(options: {
  clock: Clock
  processClock: Clock
  dataDir: string
  dshRoot: string
  dshBridge: string
  deskRoot: string
  guardedRoots: readonly string[]
  persona(): string
  providerForRoute(route: 'follow-main' | 'isolated'): ProviderConfig | undefined
  maskSecrets?(text: string): string
}): ReadingStepRunner {
  return async (input) => {
    const provider = options.providerForRoute(input.route)
    if (!provider) throw new ReadingFailure(input.route === 'isolated' ? 'privacy-unavailable' : 'not-configured')
    const runDir = join(options.dataDir, worldReadingRuntimePath(input.owner), 'dsh-runs', digest(input.workId).slice(0, 24))
    mkdirSync(runDir, { recursive: true })
    mkdirSync(options.deskRoot, { recursive: true })
    let sessionId = ''
    let inputAtMs: number | undefined
    let acceptedInputReceiptId: string | undefined
    let succeededInputReceiptId: string | undefined
    let assistantParts: string[] = []
    const inputEventId = 'reading-input:' + randomUUID()
    let settleTurn: (() => void) | undefined
    let failTurn: ((error: Error) => void) | undefined
    const turnFinished = new Promise<void>((resolveTurn, rejectTurn) => {
      settleTurn = resolveTurn
      failTurn = rejectTurn
    })
    // Abort and host events can settle the turn before open() returns.
    void turnFinished.catch(() => {})
    const host = startDshHost({
      clock: options.processClock,
      dshRoot: options.dshRoot,
      bridge: options.dshBridge,
      dataDir: runDir,
      workspace: options.deskRoot,
      routes: dshRoutes(provider, provider, {}),
      guardedRoots: options.guardedRoots,
      persona: options.persona(),
      suffix: '【阅读笔记规则】你正在安静读用户绑定的本地书页片段。请用你自己的语气写一段简短、自然的阅读随笔（不抄录大段原文、不编造片段之外的章节内容、不宣称已读完全书）。',
      tools: [],
      onAdmit: ({ sessionId: candidateSession, units }) => {
        if (input.signal.aborted || !sessionId || candidateSession !== sessionId) return false
        return input.admitStep(candidateSession, units)
      },
      onCall: async () => { throw new Error('DSH_READING_TOOLS_DISABLED') },
      onApproval: async () => 'rejected',
      onEvent: (event) => {
        if (event.t === 'host-unavailable') {
          failTurn?.(new ReadingFailure('connection-failed'))
          return
        }
        if (event.sessionId && sessionId && event.sessionId !== sessionId) return
        if (event.t === 'retry') {
          assistantParts = []
          return
        }
        if (event.t === 'user-message') {
          const ids = [
            ...(typeof event.eventId === 'string' ? [event.eventId] : []),
            ...(Array.isArray(event.eventIds) ? event.eventIds.filter((v): v is string => typeof v === 'string') : []),
          ]
          if (ids.includes(inputEventId)) {
            acceptedInputReceiptId = inputEventId
            inputAtMs ??= options.clock.nowMs()
          }
          return
        }
        if (event.t === 'message') {
          if (acceptedInputReceiptId === inputEventId) succeededInputReceiptId = inputEventId
          if (typeof event.text === 'string' && event.text.trim()) assistantParts.push(event.text.trim())
          return
        }
        if (event.t === 'agent-error' || event.t === 'turn-error') {
          failTurn?.(new ReadingFailure('connection-failed'))
          return
        }
        if (event.t === 'turn-end') {
          const reason = event.reason as { kind?: string } | null | undefined
          if (reason?.kind === 'error') {
            failTurn?.(new ReadingFailure('connection-failed'))
            return
          }
          if (reason?.kind === 'blocked' || reason?.kind === 'refusal') {
            failTurn?.(new ReadingFailure('permission-denied'))
            return
          }
          settleTurn?.()
        }
      },
    })
    const onAbort = () => {
      if (sessionId) host.cancel(sessionId)
      failTurn?.(new ReadingFailure('operation-cancelled'))
    }
    input.signal.addEventListener('abort', onAbort, { once: true })
    try {
      if (input.signal.aborted) throw new ReadingFailure('operation-cancelled')
      sessionId = await host.open(options.deskRoot, undefined, false, ['document'], {
        persona: options.persona(),
        suffix: '【阅读笔记规则】只就当前获授权的片段写简短阅读随笔，不抄录长段原文，不推断未读部分。',
        allowedTools: [],
        policy: { role: 'foreground', work: null },
      })
      if (input.signal.aborted) throw new ReadingFailure('operation-cancelled')
      const grant = input.bindSession(sessionId)
      const cleanChunkText = options.maskSecrets ? options.maskSecrets(input.chunk.text) : input.chunk.text
      const promptPayload = [
        JSON.stringify({
          kind: 'world-reading-step',
          grantId: grant.id,
          bookTitle: input.bookTitle,
          stepIndex: input.stepIndex,
          range: input.chunk.range,
          chunkSha256: input.chunk.sha256,
        }),
        cleanChunkText,
      ].join('\n\n')
      const inputSha256 = digest(Buffer.from(promptPayload, 'utf8'))
      host.send(sessionId, promptPayload, 'followup', null, 'event', ['document'], undefined, inputEventId)
      await turnFinished
      if (input.signal.aborted) throw new ReadingFailure('operation-cancelled')
      const noteMarkdown = assistantParts.join('\n\n').trim()
      if (!succeededInputReceiptId || inputAtMs === undefined || !noteMarkdown) {
        throw new ReadingFailure('invalid-model-output')
      }
      const safeNote = options.maskSecrets ? options.maskSecrets(noteMarkdown) : noteMarkdown
      return {
        sessionId,
        inputAtMs,
        completedAtMs: Math.max(inputAtMs, options.clock.nowMs()),
        successfulInputReceiptId: succeededInputReceiptId,
        inputSha256,
        noteMarkdown: safeNote,
      }
    } finally {
      input.signal.removeEventListener('abort', onAbort)
      if (sessionId) await host.release(sessionId).catch(() => {})
      await host.close().catch(() => {})
      removeRunTreeWithoutFollowingLinks(runDir)
    }
  }
}

export interface WorldReadingFacts {
  outings: readonly WorldOutingRecord[]
  items: readonly WorldItemRecord[]
}

export function createWorldReading(options: {
  dataDir: string
  clock: Clock
  world: WorldRegistry
  desk: Desk
  guardedRoots: readonly string[]
  owner(): { userId: string; characterId: string; dataRootId: string }
  route(): 'follow-main' | 'isolated'
  routeReady(route: 'follow-main' | 'isolated'): boolean
  revision(): string
  admitBudget(bucket: 'work' | 'autonomous', units: number): PublicErrorCode | null
  blocked(): boolean
  availableForBackground(): boolean
  facts(): WorldReadingFacts
  chooseFile(): Promise<string | null>
  openNote(view: DeliveryView, text: string): void
  runner: ReadingStepRunner
  changed(): void
  reconcileLife?(): void
}) {
  const initialOwner = options.owner()
  const runtimeOwner = { userId: initialOwner.userId, characterId: initialOwner.characterId }
  const legacy = directory(options.dataDir, join(options.dataDir, 'world-reading'))
  const runtimeDir = directory(options.dataDir, join(options.dataDir, worldReadingRuntimePath(runtimeOwner)))
  const notesDir = directory(options.dataDir, join(runtimeDir, 'notes'))
  const ledgerPath = join(runtimeDir, 'ledger.json')
  const privateSourcesPath = join(runtimeDir, 'private-sources.json')
  const activationId = 'activation:' + randomUUID()
  let conversationGeneration = 0
  let closed = false
  let choosingPromise: Promise<void> | null = null
  let activeRun: { bindingId: string; bucket: 'work' | 'autonomous'; abort: AbortController; promise: Promise<void> } | null = null
  const activeGrants = new Map<string, ReadingGrant>()

  const legacyLedger = join(legacy, 'ledger.json')
  if (!existsSync(ledgerPath) && !existsSync(join(options.dataDir, retiredLegacyRuntimePath(runtimeOwner))) && existsSync(legacyLedger)) {
    const old = ledgerSchema.parse(JSON.parse(readFileSync(regular(options.dataDir, legacyLedger, 128 * 1024 * 1024), 'utf8')))
    const matches = (owner: ReadingHistoryOwner) => sameHistoryOwner(owner, runtimeOwner)
    const entries = old.entries.filter(entry => matches(entry.binding.owner) && matches(entry.material.owner) && entry.receipts.every(r => matches(r.owner)))
    const sourcePath = join(legacy, 'private-sources.json')
    const sources = existsSync(sourcePath) ? privateSourcesSchema.parse(JSON.parse(readFileSync(regular(options.dataDir, sourcePath, 16 * 1024 * 1024), 'utf8'))).files : {}
    const referenced = new Set(entries.map(entry => entry.material.source.fileId))
    for (const entry of entries) for (const note of entry.notes) {
      const name = note.sha256 + '.md', source = join(legacy, 'notes', name)
      if (!existsSync(source)) continue
      const bytes = readFileSync(regular(options.dataDir, source, note.bytes))
      if (bytes.length !== note.bytes || digest(bytes) !== note.sha256) throw new ReadingFailure('file-unreadable')
      const temp = join(notesDir, randomUUID() + '.tmp')
      writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600 })
      renameSync(temp, join(notesDir, name))
    }
    writePrivateJson(privateSourcesPath, { version: 1, files: Object.fromEntries(Object.entries(sources).filter(([id]) => referenced.has(id))) })
    writePrivateJson(ledgerPath, { ...old, entries })
  }
  const ledger: ReadingLedger = existsSync(ledgerPath)
    ? ledgerSchema.parse(JSON.parse(readFileSync(ledgerPath, 'utf8')))
    : { version: 1, profileId: 'profile:' + randomUUID(), entries: [] }
  if (!existsSync(ledgerPath)) writePrivateJson(ledgerPath, ledger)

  const privateSources: PrivateSources = existsSync(privateSourcesPath)
    ? privateSourcesSchema.parse(JSON.parse(readFileSync(privateSourcesPath, 'utf8')))
    : { version: 1, files: {} }
  if (!existsSync(privateSourcesPath)) writePrivateJson(privateSourcesPath, privateSources)

  const historyOwner = (): ReadingHistoryOwner => {
    const o = options.owner()
    return { userId: o.userId, characterId: o.characterId }
  }
  const currentOwner = () => {
    const o = options.owner()
    return { userId: o.userId, characterId: o.characterId, profileId: ledger.profileId, dataRootId: o.dataRootId }
  }

  const archivedHistory = (): WorldReadingHistoryEntry[] => {
    try {
      return readWorldReadingHistory(options.dataDir, historyOwner()).entries
    } catch {
      return []
    }
  }

  const saveLedger = () => {
    mkdirSync(notesDir, { recursive: true })
    writePrivateJson(ledgerPath, ledger)
  }
  const savePrivateSources = () => {
    mkdirSync(runtimeDir, { recursive: true })
    writePrivateJson(privateSourcesPath, privateSources)
  }

  const effectiveRevision = () => `${options.revision()}:g${conversationGeneration}`

  type SourceAvailability = { available: boolean; sha256: string; textSha256: string; totalChars: number }
  type SourceStamp = Pick<BigIntStats, 'dev' | 'ino' | 'size' | 'mtimeMs'>
  const unavailableSource: SourceAvailability = { available: false, sha256: '0'.repeat(64), textSha256: '0'.repeat(64), totalChars: 0 }
  const availabilityCache = new Map<string, PrivateSources['files'][string] & SourceStamp & { verified: SourceAvailability }>()
  const sameStamp = (a: SourceStamp, b: SourceStamp) =>
    a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs
  const sourceStat = (path: string) => {
    try {
      const stat = lstatSync(path, { bigint: true })
      return stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1n ? stat : null
    } catch {
      return null
    }
  }

  const inspectSource = (fileId: string): SourceAvailability & { fileId: string; text: string | null } => {
    const record = privateSources.files[fileId]
    if (record) {
      try {
        const verified = readVerifiedLocalText(record.path, options.guardedRoots)
        if (verified.mediaType === record.mediaType) {
          return { available: true, fileId, sha256: verified.sha256, textSha256: verified.textSha256, totalChars: verified.totalChars, text: verified.text }
        }
      } catch {
        // Unreadable and rejected sources share the same availability state.
      }
    }
    return { ...unavailableSource, fileId, text: null }
  }

  const projectSource = (fileId: string): SourceAvailability => {
    const record = privateSources.files[fileId]
    const stat = record ? sourceStat(record.path) : null
    if (!record || !stat) {
      availabilityCache.delete(fileId)
      return unavailableSource
    }
    const cached = availabilityCache.get(fileId)
    if (cached?.path === record.path && cached.mediaType === record.mediaType && sameStamp(cached, stat)) {
      return cached.verified
    }
    availabilityCache.delete(fileId)
    const { available, sha256, textSha256, totalChars } = inspectSource(fileId)
    const verified = { available, sha256, textSha256, totalChars }
    const after = sourceStat(record.path)
    if (!closed && after && sameStamp(stat, after)) {
      const { dev, ino, size, mtimeMs } = stat
      availabilityCache.set(fileId, { ...record, dev, ino, size, mtimeMs, verified })
    }
    return verified
  }

  const allEntriesForOwner = (): LiveReadingEntry[] => {
    const owner = historyOwner()
    const live = ledger.entries.filter(e => e.binding.owner.userId === owner.userId && e.binding.owner.characterId === owner.characterId)
    const liveIds = new Set(live.map(e => e.binding.id))
    const archived = archivedHistory().filter(e => !liveIds.has(e.binding.id))
    return [...archived, ...live]
  }

  const latestEntryByItem = (): Map<string, LiveReadingEntry> => {
    const map = new Map<string, LiveReadingEntry>()
    for (const entry of allEntriesForOwner()) map.set(entry.binding.book.itemId, entry)
    return map
  }

  const findEntryByBindingId = (bindingId: string): { entry: LiveReadingEntry; isLive: boolean } | null => {
    const owner = historyOwner()
    const live = ledger.entries.find(e => e.binding.id === bindingId && e.binding.owner.userId === owner.userId && e.binding.owner.characterId === owner.characterId)
    if (live) return { entry: live, isLive: true }
    const archived = archivedHistory().find(e => e.binding.id === bindingId)
    return archived ? { entry: archived, isLive: false } : null
  }

  const sameOwner = (a: ReturnType<typeof currentOwner>, b: ReturnType<typeof currentOwner>) =>
    a.userId === b.userId && a.characterId === b.characterId && a.profileId === b.profileId && a.dataRootId === b.dataRootId

  const stateOfEntry = (entry: LiveReadingEntry, isLive: boolean, inspect: (fileId: string) => SourceAvailability): BookReadingView['state'] => {
    if (entry.binding.state === 'revoked' || entry.material.state === 'revoked') return 'revoked'
    if (!isLive || !sameOwner(entry.binding.owner, currentOwner()) || entry.material.state !== 'available') return 'unavailable'
    const source = inspect(entry.material.source.fileId)
    if (!source.available || source.sha256 !== entry.material.source.sha256
      || source.textSha256 !== entry.material.textSha256 || source.totalChars !== entry.material.source.totalChars) {
      return 'unavailable'
    }
    const route = options.route()
    if (entry.material.permitted.route !== route) return 'needs-authorization'
    if (!options.routeReady(route)) return 'unavailable'
    return 'ready'
  }

  const resolveBindPlace = (item: WorldItemRecord): RegisteredWorldPlace | null => {
    const currentPlace = options.world.getPlace(item.place, item.worldId)
    if (currentPlace && currentPlace.source.packId === item.source.packId && currentPlace.source.packVersion === item.source.packVersion
      && currentPlace.souvenirs.some(s => s.id === item.kind && s.reading === 'bind-local-text')) {
      return currentPlace
    }
    const historical = allEntriesForOwner().findLast(e =>
      e.placeSnapshot.id === item.place && e.placeSnapshot.worldId === item.worldId
      && e.placeSnapshot.source.packId === item.source.packId && e.placeSnapshot.source.packVersion === item.source.packVersion
      && e.placeSnapshot.souvenirs.some(s => s.id === item.kind && s.reading === 'bind-local-text'))
    return historical ? structuredClone(historical.placeSnapshot) : null
  }

  const itemSupportsReading = (item: WorldItemRecord, existingEntry?: LiveReadingEntry): boolean => {
    if (existingEntry) return true
    return Boolean(item.instance) && resolveBindPlace(item) !== null
  }

  const view = (): readonly BookReadingView[] => {
    const { items } = options.facts()
    const byItem = latestEntryByItem()
    const seenItems = new Set<string>()
    const result: BookReadingView[] = []
    for (const item of items) {
      const entry = byItem.get(item.id)
      if (!itemSupportsReading(item, entry)) continue
      seenItems.add(item.id)
      if (!entry) {
        const souvenir = options.world.getSouvenir(item.kind, item.worldId)
        const name = sanitizeTitle(item.instance?.name ?? souvenir?.name.zh ?? item.tombstone?.name ?? '薄旧书')
        result.push(bookReadingViewSchema.parse({
          bindingId: 'unbound:' + digest(item.id).slice(0, 32),
          itemId: item.id,
          title: name,
          state: 'needs-material',
          progress: { completedChars: 0, permittedChars: 0, state: 'unread', completeWorkCoverage: false },
        }))
        continue
      }
      const isLive = ledger.entries.some(live => live.binding.id === entry.binding.id)
      const progress = summarizeReadingProgress(entry.binding, entry.material, entry.receipts)
      result.push(bookReadingViewSchema.parse({
        bindingId: entry.binding.id,
        itemId: item.id,
        title: entry.material.title,
        state: stateOfEntry(entry, isLive, projectSource),
        progress,
      }))
    }
    for (const [itemId, entry] of byItem) {
      if (seenItems.has(itemId)) continue
      const isLive = ledger.entries.some(live => live.binding.id === entry.binding.id)
      const progress = summarizeReadingProgress(entry.binding, entry.material, entry.receipts)
      result.push(bookReadingViewSchema.parse({
        bindingId: entry.binding.id,
        itemId,
        title: entry.material.title,
        state: stateOfEntry(entry, isLive, projectSource),
        progress,
      }))
    }
    return result
  }

  const writeDeskNote = (deskPath: string, text: string) => {
    options.desk.write(deskPath, text)
  }

  const rebuild = () => {
    for (const entry of allEntriesForOwner()) {
      for (const note of entry.notes) {
        try {
          const text = readArchivedReadingNote(options.dataDir, note, runtimeOwner)
          writeDeskNote(note.deskPath, text)
        } catch {
          /* Missing or corrupt optional note never deletes journal or crashes room rebuild */
        }
      }
    }
  }

  const cancelActive = (onlyAutonomous = false) => {
    if (!activeRun) return
    if (onlyAutonomous && activeRun.bucket !== 'autonomous') return
    activeGrants.clear()
    activeRun.abort.abort()
  }

  const retireConversation = () => {
    conversationGeneration++
    activeGrants.clear()
    activeRun?.abort.abort()
    options.changed()
  }

  const runReadingStep = (entry: LiveReadingEntry, bucket: 'work' | 'autonomous'): PublicErrorCode | undefined => {
    if (closed || choosingPromise || activeRun || options.blocked()) return 'unavailable'
    const owner = currentOwner()
    if (!sameOwner(entry.binding.owner, owner)) return 'permission-denied'
    if (entry.binding.state !== 'bound' || entry.material.state !== 'available') return 'unavailable'
    const route = options.route()
    if (entry.material.permitted.route !== route) return 'permission-denied'
    if (!options.routeReady(route)) return route === 'isolated' ? 'privacy-unavailable' : 'not-configured'
    const initialSource = inspectSource(entry.material.source.fileId)
    if (!initialSource.available || initialSource.text === null
      || initialSource.sha256 !== entry.material.source.sha256
      || initialSource.textSha256 !== entry.material.textSha256
      || initialSource.totalChars !== entry.material.source.totalChars) {
      return 'file-unreadable'
    }
    const range = nextReadingChunkRange(initialSource.text, entry.material.permitted.ranges, entry.receipts, entry.binding, entry.material)
    if (!range) return 'unavailable'

    const workId = 'reading-work:' + randomUUID()
    const turnId = 'reading-turn:' + randomUUID()
    const stepRevision = effectiveRevision()
    const stepIndex = entry.receipts.length + 1
    const abort = new AbortController()
    const stepState: { dispatchedGrant: ReadingGrant | null; verifiedChunk: ReadingChunk | null } = {
      dispatchedGrant: null,
      verifiedChunk: null,
    }

    const promise = (async () => {
      try {
        const result = await options.runner({
          owner: entry.binding.owner,
          workId,
          route,
          bucket,
          bookTitle: entry.material.title,
          stepIndex,
          turnId,
          revision: stepRevision,
          signal: abort.signal,
          chunk: (() => {
            const sliceText = initialSource.text!.slice(range.start, range.end)
            return {
              grantId: 'pending-grant',
              material: { ...entry.binding.material },
              range,
              text: sliceText,
              sha256: digest(Buffer.from(sliceText, 'utf8')),
            }
          })(),
          bindSession: (sessionId) => {
            const nowMs = options.clock.nowMs()
            const liveSource = inspectSource(entry.material.source.fileId)
            if (!liveSource.available || liveSource.text === null) throw new ReadingFailure('file-unreadable')
            const grant: ReadingGrant = readingGrantSchema.parse({
              schemaVersion: 1,
              id: 'grant:' + randomUUID(),
              owner: currentOwner(),
              bindingId: entry.binding.id,
              material: { ...entry.binding.material },
              activationId,
              conversation: { sessionId, revision: stepRevision, turnId },
              route,
              range,
              issuedAtMs: nowMs,
              expiresAtMs: nowMs + GRANT_TTL_MS,
            })
            activeGrants.set(grant.id, structuredClone(grant))
            validateReadingAccess(grant, {
              owner: currentOwner(),
              binding: entry.binding,
              material: entry.material,
              activeGrant: activeGrants.get(grant.id) ?? null,
              activationId,
              conversation: { sessionId, revision: effectiveRevision(), turnId },
              nowMs,
              route: options.route(),
              source: {
                available: liveSource.available,
                fileId: liveSource.fileId,
                sha256: liveSource.sha256,
                textSha256: liveSource.textSha256,
                totalChars: liveSource.totalChars,
              },
            })
            const chunkText = liveSource.text.slice(range.start, range.end)
            const chunkHash = digest(Buffer.from(chunkText, 'utf8'))
            stepState.verifiedChunk = validateReadingChunk({
              grantId: grant.id,
              material: { ...grant.material },
              range: { ...grant.range },
              text: chunkText,
              sha256: chunkHash,
            }, grant, chunkHash)
            stepState.dispatchedGrant = grant
            return grant
          },
          admitStep: (sessionId, units) => {
            const grant = stepState.dispatchedGrant
            if (closed || abort.signal.aborted || !grant) return false
            if (bucket === 'autonomous' && !options.availableForBackground()) return false
            try {
              const liveSource = inspectSource(entry.material.source.fileId)
              validateReadingAccess(grant, {
                owner: currentOwner(),
                binding: entry.binding,
                material: entry.material,
                activeGrant: activeGrants.get(grant.id) ?? null,
                activationId,
                conversation: { sessionId, revision: effectiveRevision(), turnId },
                nowMs: options.clock.nowMs(),
                route: options.route(),
                source: {
                  available: liveSource.available,
                  fileId: liveSource.fileId,
                  sha256: liveSource.sha256,
                  textSha256: liveSource.textSha256,
                  totalChars: liveSource.totalChars,
                },
              })
            } catch {
              activeGrants.delete(grant.id)
              return false
            }
            if (!options.routeReady(options.route())) {
              activeGrants.delete(grant.id)
              return false
            }
            const budgetError = options.admitBudget(bucket, units)
            if (budgetError) {
              activeGrants.delete(grant.id)
              return false
            }
            return true
          },
        })

        const dispatchedGrant = stepState.dispatchedGrant
        const verifiedChunk = stepState.verifiedChunk
        if (closed || abort.signal.aborted || !dispatchedGrant || !verifiedChunk) return
        if (!activeGrants.has(dispatchedGrant.id) || entry.binding.state !== 'bound' || entry.material.state !== 'available') return

        const bindingKey = digest(entry.binding.id).slice(0, 16)
        const deskPath = `阅读笔记/${bindingKey}/${stepIndex}.md`
        const formattedNote = [
          `# ${entry.material.title} · 第 ${stepIndex} 段随笔`,
          '',
          `区间：${range.start}–${range.end} 字`,
          '',
          result.noteMarkdown.trim(),
          '',
        ].join('\n')
        const noteBytes = Buffer.from(formattedNote, 'utf8')
        const outputSha256 = digest(noteBytes)
        const noteBlobPath = join(notesDir, outputSha256 + '.md')
        if (!existsSync(noteBlobPath)) {
          const tmp = `${noteBlobPath}.${randomUUID()}.tmp`
          const fd = openSync(tmp, 'wx', 0o600)
          try { writeFileSync(fd, noteBytes); fsyncSync(fd) } finally { closeSync(fd) }
          renameSync(tmp, noteBlobPath)
        }
        writeDeskNote(deskPath, formattedNote)
        const outputReceiptId = 'reading-output:' + randomUUID()
        const execution = {
          workId,
          conversation: { sessionId: result.sessionId, revision: stepRevision, turnId },
          inputAtMs: result.inputAtMs,
          completedAtMs: result.completedAtMs,
          successfulInputReceiptId: result.successfulInputReceiptId,
          chunkSha256: verifiedChunk.sha256,
          inputSha256: result.inputSha256,
          outputReceiptId,
          outputSha256,
        }
        const candidateReceipt: ReadingProgressReceipt = {
          schemaVersion: 1,
          id: 'receipt:' + randomUUID(),
          owner: { ...dispatchedGrant.owner },
          bindingId: dispatchedGrant.bindingId,
          material: { ...dispatchedGrant.material },
          grantId: dispatchedGrant.id,
          workId,
          conversation: { ...execution.conversation },
          range: { ...dispatchedGrant.range },
          inputAtMs: execution.inputAtMs,
          completedAtMs: execution.completedAtMs,
          successfulInputReceiptId: execution.successfulInputReceiptId,
          chunkSha256: execution.chunkSha256,
          inputSha256: execution.inputSha256,
          outputReceiptId: execution.outputReceiptId,
          outputSha256: execution.outputSha256,
        }
        const validatedReceipt = validateReadingProgress(candidateReceipt, dispatchedGrant, execution)
        entry.receipts.push(validatedReceipt)
        entry.notes.push({
          receiptId: validatedReceipt.id,
          stepIndex,
          deskPath,
          sha256: outputSha256,
          bytes: noteBytes.length,
        })
        saveLedger()
        options.reconcileLife?.()
      } catch (error) {
        if (!abort.signal.aborted) {
          const code = error instanceof ReadingFailure ? error.code : error instanceof Error && /^[A-Z0-9_:-]+$/i.test(error.message) ? error.message : 'STEP_FAILED'
          if (code !== 'operation-cancelled') console.error('WORLD_READING_STEP_FAILED', code)
        }
      } finally {
        if (stepState.dispatchedGrant) activeGrants.delete(stepState.dispatchedGrant.id)
        activeRun = null
        options.changed()
      }
    })()

    activeRun = { bindingId: entry.binding.id, bucket, abort, promise }
    options.changed()
    return undefined
  }

  const dispatch = (command: AppCommand): PublicErrorCode | undefined => {
    if (!command.type.startsWith('world.reading.')) return 'invalid-command'
    if (!sameHistoryOwner(options.owner(), runtimeOwner)) return 'unavailable'
    const parsed = worldReadingCommandSchema.safeParse({
      type: command.type,
      ...('itemId' in command ? { itemId: command.itemId } : {}),
      ...('coverage' in command ? { coverage: command.coverage } : {}),
      ...('rightsBasis' in command ? { rightsBasis: command.rightsBasis } : {}),
      ...('ranges' in command && command.ranges !== undefined ? { ranges: command.ranges } : {}),
      ...('bindingId' in command ? { bindingId: command.bindingId } : {}),
    })
    if (!parsed.success) return 'invalid-command'
    const input = parsed.data

    if (input.type === 'world.reading.open') {
      const found = findEntryByBindingId(input.bindingId)
      if (!found || !found.entry.notes.length) return 'unavailable'
      const latestNote = found.entry.notes.at(-1)!
      try {
        const text = readArchivedReadingNote(options.dataDir, latestNote, runtimeOwner)
        options.openNote({
          id: found.entry.binding.id,
          artifactId: found.entry.binding.id,
          displayName: `${found.entry.material.title} · 第 ${latestNote.stepIndex} 段随笔`,
          kind: 'markdown',
          status: 'ready',
          createdAtMs: found.entry.receipts.at(-1)?.completedAtMs ?? found.entry.binding.boundAtMs,
          sourceRefs: [],
          source: 'real',
        }, text)
        return undefined
      } catch {
        return 'file-unreadable'
      }
    }

    if (closed || choosingPromise || options.blocked()) return 'unavailable'

    if (input.type === 'world.reading.revoke') {
      const found = findEntryByBindingId(input.bindingId)
      if (!found || !found.isLive) return 'invalid-command'
      if (found.entry.binding.state === 'revoked') return undefined
      for (const [grantId, grant] of activeGrants) {
        if (grant.bindingId === found.entry.binding.id) activeGrants.delete(grantId)
      }
      found.entry.binding.state = 'revoked'
      found.entry.material.state = 'revoked'
      const fileId = found.entry.material.source.fileId
      delete privateSources.files[fileId]
      availabilityCache.delete(fileId)
      try {
        savePrivateSources()
        saveLedger()
      } finally {
        if (activeRun?.bindingId === found.entry.binding.id) activeRun.abort.abort()
      }
      options.reconcileLife?.()
      options.changed()
      return undefined
    }

    if (activeRun) return 'unavailable'

    if (input.type === 'world.reading.read') {
      const found = findEntryByBindingId(input.bindingId)
      if (!found) return 'invalid-command'
      if (!found.isLive) return 'unavailable'
      return runReadingStep(found.entry, 'work')
    }

    // input.type === 'world.reading.bind'
    const { items, outings } = options.facts()
    const item = items.find(r => r.id === input.itemId)
    const instance = item?.instance
    if (!item || !instance) return 'invalid-command'
    const outing = outings.find(o => o.id === item.outingId)
    const placeSnapshot = resolveBindPlace(item)
    if (!outing || !placeSnapshot) return 'invalid-command'

    const bindTask = (async () => {
      try {
        const startOwner = currentOwner()
        const startRoute = options.route()
        const startRevision = effectiveRevision()
        const startGeneration = conversationGeneration
        const selectedPath = await options.chooseFile()
        if (!selectedPath || closed || !sameOwner(currentOwner(), startOwner) || options.route() !== startRoute
          || effectiveRevision() !== startRevision || conversationGeneration !== startGeneration) return
        const verified = readVerifiedLocalText(selectedPath, options.guardedRoots)
        const permittedRanges = input.ranges ?? [{ start: 0, end: verified.totalChars }]
        assertCodePointRangeBoundaries(verified.text, permittedRanges)
        const nowMs = options.clock.nowMs()
        const owner = currentOwner()
        const priorSameBook = ledger.entries.filter(e => e.binding.book.itemId === item.id && sameOwner(e.binding.owner, owner))
        const nextRevision = (priorSameBook.at(-1)?.material.revision ?? 0) + 1
        const fileId = 'file:' + randomUUID()
        const materialId = 'material:' + randomUUID()
        const bindingId = 'binding:' + randomUUID()
        const bookLabel = sanitizeTitle(item.instance?.name ?? placeSnapshot.souvenirs.find(s => s.id === item.kind)?.name.zh ?? item.tombstone?.name ?? '薄旧书')
        const materialTitle = sanitizeTitle(`${bookLabel} · ${input.coverage === 'complete-work' ? '本地全文' : '本地节选'}`)

        const material: ReadingMaterial = readingMaterialSchema.parse({
          schemaVersion: 1,
          id: materialId,
          revision: nextRevision,
          textSha256: verified.textSha256,
          owner,
          title: materialTitle,
          source: {
            kind: 'local-text',
            fileId,
            sha256: verified.sha256,
            byteLength: verified.byteLength,
            mediaType: verified.mediaType,
            totalChars: verified.totalChars,
            coverage: input.coverage,
            selectionReceiptId: 'selection:' + randomUUID(),
          },
          permitted: {
            ranges: permittedRanges,
            route: options.route(),
            rightsBasis: input.rightsBasis,
            rightsReceiptId: 'rights:' + randomUUID(),
          },
          registeredAtMs: nowMs,
          state: 'available',
        })

        const candidateBinding: ReadingBinding = readingBindingSchema.parse({
          schemaVersion: 1,
          id: bindingId,
          owner,
          book: {
            worldId: item.worldId,
            authority: item.authority,
            source: { ...item.source },
            itemId: item.id,
            visitId: item.outingId,
            eventId: instance.eventId,
            placeId: item.place,
            templateId: item.kind,
          },
          material: {
            id: material.id,
            revision: material.revision,
            textSha256: material.textSha256,
          },
          boundAtMs: nowMs,
          state: 'bound',
        })

        const currentFacts = options.facts()
        const currentItem = currentFacts.items.find(r => r.id === item.id)
        const currentOuting = currentFacts.outings.find(o => o.id === item.outingId)
        if (!currentItem || !currentOuting) throw new ReadingFailure('invalid-command')
        const validatedBinding = validateReadingBinding(candidateBinding, material, owner, {
          nowMs,
          place: placeSnapshot,
          outing: currentOuting,
          items: currentFacts.items,
        })

        const entry: LiveReadingEntry = {
          binding: validatedBinding,
          material,
          placeSnapshot: structuredClone(placeSnapshot),
          receipts: [],
          notes: [],
        }
        const superseded = new Set(priorSameBook.filter(old => old.binding.state === 'bound'))
        const pruned = ledger.entries.length >= MAX_LEDGER_ENTRIES ? ledger.entries.find(old =>
          old.binding.state === 'revoked' && old.receipts.length === 0 && old.notes.length === 0) : undefined
        const entries = ledger.entries.filter(old => old !== pruned).map(old => superseded.has(old) ? {
          ...old,
          binding: { ...old.binding, state: 'revoked' as const },
          material: { ...old.material, state: 'revoked' as const },
        } : old)
        entries.push(entry)
        const candidate = ledgerSchema.safeParse({ ...ledger, entries })
        if (!candidate.success) return

        for (const old of superseded) delete privateSources.files[old.material.source.fileId]
        privateSources.files[fileId] = { path: verified.realPath, mediaType: verified.mediaType }
        ledger.entries = candidate.data.entries
        availabilityCache.clear()
        savePrivateSources()
        saveLedger()
        options.reconcileLife?.()
      } catch {
        /* Rejected file or cancelled bind never mutates prior bindings */
      } finally {
        choosingPromise = null
        options.changed()
      }
    })()
    choosingPromise = bindTask
    options.changed()
    return undefined
  }

  const completedToday = (dayKey: string): boolean => {
    for (const entry of allEntriesForOwner()) {
      for (const receipt of entry.receipts) {
        if (calendarDay(options.clock, receipt.completedAtMs) === dayKey) return true
      }
    }
    return false
  }

  const readyUnreadEntry = (): LiveReadingEntry | null => {
    const owner = currentOwner()
    for (const entry of ledger.entries) {
      if (!sameOwner(entry.binding.owner, owner)) continue
      if (stateOfEntry(entry, true, inspectSource) !== 'ready') continue
      const progress = summarizeReadingProgress(entry.binding, entry.material, entry.receipts)
      if (progress.completedChars < progress.permittedChars) return entry
    }
    return null
  }

  const hasReadyUnread = (): boolean => readyUnreadEntry() !== null

  const ensureDailyRead = (dayKey: string): boolean => {
    if (closed || choosingPromise || activeRun || !options.availableForBackground() || completedToday(dayKey)) return false
    const target = readyUnreadEntry()
    if (!target) return false
    return runReadingStep(target, 'autonomous') === undefined
  }

  const archiveEntries = (): readonly ExportableReadingEntry[] =>
    allEntriesForOwner().map(entry => ({
      binding: structuredClone(entry.binding),
      material: structuredClone(entry.material),
      placeSnapshot: structuredClone(entry.placeSnapshot),
      receipts: structuredClone(entry.receipts),
      notes: structuredClone(entry.notes),
    }))

  return {
    view,
    dispatch,
    busy: () => choosingPromise !== null || activeRun !== null,
    activeReading: () => activeRun !== null,
    idle: async () => { await Promise.all([choosingPromise, activeRun?.promise]) },
    foreground: () => cancelActive(true),
    retireConversation,
    rebuild,
    completedToday,
    hasReadyUnread,
    ensureDailyRead,
    archiveEntries,
    /** Exposed only to in-process tests for verifying that volatile grants clear on retirement. */
    activeGrantCount: () => activeGrants.size,
    close: async () => {
      closed = true
      availabilityCache.clear()
      activeGrants.clear()
      activeRun?.abort.abort()
      await Promise.all([choosingPromise, activeRun?.promise])
    },
  }
}

export type WorldReadingService = ReturnType<typeof createWorldReading>
