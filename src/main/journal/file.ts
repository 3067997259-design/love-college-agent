import { closeSync, constants, copyFileSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { validateRecontinue } from '../recontinue/policy'
import { join } from 'node:path'
import type { Clock } from '../clock'
import type { Scope } from '../../shared'
import { inputSchema, parseRecord, type JournalInput, type JournalRecord } from './schema'

export interface Journal {
  readonly scope: Scope
  records(): readonly JournalRecord[]
  append(input: JournalInput): JournalRecord
  close(): void
}

export function sessionDayKey(clock: Clock, atMs = clock.nowMs()) { return clock.iso(atMs + 4 * 60 * 60 * 1000).slice(0, 10) }
export function journalLocation(dataDir: string, owner: Pick<Scope, 'userId' | 'characterId'>, clock: Clock) {
  const ownerKey = createHash('sha256').update(JSON.stringify([owner.userId, owner.characterId])).digest('hex')
  return { folder: join(dataDir, 'journals', ownerKey), dayKey: sessionDayKey(clock) }
}

export function parseJournalContent(content: string, owner: Pick<Scope, 'userId' | 'characterId'>): JournalRecord[] {
  if (content && !content.endsWith('\n')) throw new Error('JOURNAL_INCOMPLETE')
  const records = content ? content.slice(0, -1).split('\n').map((line) => parseRecord(JSON.parse(line))) : []
  for (let index = 0; index < records.length; index++) {
    if (records[index].seq !== index + 1 || (index > 0 && records[index].type === 'session/header')) throw new Error('JOURNAL_CORRUPT')
    if (records[index].type === 'conversation/recontinued') validateRecontinue(records.slice(0, index), records[index])
  }
  const header = records[0]
  if (header && (header.type !== 'session/header' || header.userId !== owner.userId || header.characterId !== owner.characterId)) throw new Error('JOURNAL_SCOPE_MISMATCH')
  return records
}

function writeLine(fd: number, line: Buffer) {
  let offset = 0
  while (offset < line.length) {
    const written = writeSync(fd, line, offset, line.length - offset)
    if (written <= 0) throw new Error('JOURNAL_WRITE_FAILED')
    offset += written
  }
  fsyncSync(fd)
}

// A gap can span several observations. Publish the exact old page + one line
// by same-directory rename. A crash leaves either complete version readable,
// never a partial final record. Only boundary writes pay for a page copy.
function appendBoundary(path: string, bytes: number, line: Buffer) {
  const original = lstatSync(path)
  const check = () => {
    const page = lstatSync(path)
    if (!page.isFile() || page.ino !== original.ino || page.dev !== original.dev || page.size !== bytes ||
        page.mtimeMs !== original.mtimeMs) throw new Error('JOURNAL_CHANGED')
  }
  check()
  const temp = path + '.' + randomUUID() + '.pending'
  copyFileSync(path, temp, constants.COPYFILE_EXCL)
  try {
    const next = openSync(temp, 'a+')
    try { writeLine(next, line) } finally { closeSync(next) }
    check()
    renameSync(temp, path)
  } catch (error) {
    unlinkSync(temp)
    throw error
  }
}

/** One Electron owner per data directory; journal fsync precedes every projection write. */
export function openJournal(dataDir: string, owner: Pick<Scope, 'userId' | 'characterId'>, clock: Clock, resumeDayKey?: string): Journal {
  const location = journalLocation(dataDir, owner, clock); const folder = location.folder; const dayKey = resumeDayKey ?? location.dayKey
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dayKey)) throw new Error('JOURNAL_DAY_INVALID')
  mkdirSync(folder, { recursive: true })
  // Shanghai local day starting at 04:00; runtime owner decides when it is safe to rotate.
  const path = join(folder, `${dayKey}.jsonl`)
  let fd = openSync(path, 'a+')
  let closed = false
  let poisoned = false
  let bytes = fstatSync(fd).size
  let records: JournalRecord[]
  // Readers treat the fact source as read-only; hand them the same frozen array
  // until the next durable append instead of cloning the whole day on every view.
  let snapshot: readonly JournalRecord[] | undefined
  try {
    records = parseJournalContent(readFileSync(fd, 'utf8'), owner)
  } catch { closeSync(fd); throw new Error('JOURNAL_READ_FAILED') }
  const append = (input: JournalInput): JournalRecord => {
    if (closed || poisoned) throw new Error('JOURNAL_NOT_WRITABLE')
    const parsed = inputSchema.safeParse(input)
    if (!parsed.success || (records.length > 0 && input.type === 'session/header')) throw new Error('JOURNAL_INVALID_EVENT')
    validateRecontinue(records, parsed.data)
    if (input.type === 'context/compact' && (input.fromSeq <= 1 || input.toSeq < input.fromSeq || input.toSeq > records.length)) throw new Error('JOURNAL_INVALID_RANGE')
    const record: JournalRecord = { ...parsed.data, version: 1, seq: records.length + 1, atMs: clock.nowMs() }
    const line = Buffer.from(JSON.stringify(record) + '\n', 'utf8')
    if (line.length > 2 * 1024 * 1024) throw new Error('JOURNAL_EVENT_TOO_LARGE')
    try {
      if (fstatSync(fd).size !== bytes) throw new Error('JOURNAL_CHANGED')
      if (record.type === 'life/delta' && record.calendar) {
        // Windows requires both handles closed at replacement.
        const source = fstatSync(fd)
        closeSync(fd)
        fd = -1
        if (lstatSync(path).ino !== source.ino) throw new Error('JOURNAL_CHANGED')
        appendBoundary(path, bytes, line)
        fd = openSync(path, 'a+')
      } else writeLine(fd, line)
      bytes += line.length
      records.push(record)
      snapshot = undefined
      return structuredClone(record)
    } catch { poisoned = true; throw new Error('JOURNAL_WRITE_FAILED') }
  }
  if (records.length === 0) {
    try { append({ type: 'session/header', ...owner, sessionId: randomUUID() }) }
    catch { closeSync(fd); throw new Error('JOURNAL_WRITE_FAILED') }
  }
  const header = records[0] as Extract<JournalRecord, { type: 'session/header' }>
  return {
    scope: Object.freeze({ ...owner, sessionId: header.sessionId }),
    records: () => snapshot ??= Object.freeze([...records]) as readonly JournalRecord[], append,
    close: () => { if (!closed) { closed = true; if (fd !== -1) closeSync(fd) } },
  }
}

export function commandHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}
