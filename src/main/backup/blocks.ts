import { createHash } from 'node:crypto'
import { closeSync, fstatSync, openSync, readSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { deflateRaw, inflateRaw } from 'node:zlib'
import { privateWriteParent } from './paths'
import { BackupFailure, BLOCK_BYTES, MAX_BLOCK_STORED, MAX_BOOK_BYTES, MAX_BOOK_FILES, MAX_BOOK_STORED,
  MAX_INDEX_BYTES, MAX_UNPACKED_BYTES, bookManifestSchema, type BookManifest, type SaveManifest } from './schema'

// Layout: magic, consecutive raw DEFLATE streams, UTF-8 index, SHA-256(index), uint32LE(index length).
// Offsets and boundaries are derived from the ordered file table, never supplied by the archive.
const magic = Buffer.from('LCASAVE3')
const footerBytes = 36
const compress = promisify(deflateRaw)
const expand = promisify(inflateRaw)
type FileEntry = SaveManifest['files'][number]
export type BookHeader = Omit<BookManifest, 'blocks'>
const invalid = () => new BackupFailure('backup-invalid')
const tooLarge = () => new BackupFailure('file-too-large')
const digest = (value: Buffer) => createHash('sha256').update(value).digest()
const groupOf = (path: string) => path.startsWith('journals/') ? path.slice(path.lastIndexOf('/') + 1).slice(0, 7) : 'data'

function readAt(fd: number, position: number, size: number) {
  const data = Buffer.allocUnsafe(size)
  for (let n = 0; n < size;) {
    const read = readSync(fd, data, n, size - n, position + n)
    if (!read) throw invalid()
    n += read
  }
  return data
}

export function hasBookHeader(fd: number) {
  return fstatSync(fd).size >= magic.length && readAt(fd, 0, magic.length).equals(magic)
}

export function checkBookSize(files: readonly FileEntry[]) {
  let total = 0, other = 0, last = ''
  for (const file of files) {
    total += file.bytes
    if (file.path.startsWith('journals/')) {
      if (last >= file.path) throw invalid()
      last = file.path
    } else other += file.bytes
  }
  if (total > MAX_BOOK_BYTES || other > MAX_UNPACKED_BYTES || files.length > MAX_BOOK_FILES) throw tooLarge()
  return total
}

// Bind each block to this archive, owner, continuity root, month and ordinal.
// Integrity checks detect corruption and mixups. They do not authenticate the writer.
function blockHash(book: BookHeader, index: number, group: string, compressed: Buffer) {
  const scope = [book.archiveId, book.source, book.owner.userId, book.owner.characterId, book.continuity?.dataRootId, index, group]
  return createHash('sha256').update(JSON.stringify(scope)).update(compressed).digest('hex')
}

export async function writeBook(fd: number, header: BookHeader, load: (file: FileEntry) => Buffer) {
  checkBookSize(header.files)
  const blocks: BookManifest['blocks'] = []
  let length = magic.length
  writeFileSync(fd, magic)
  const pending = Buffer.allocUnsafe(BLOCK_BYTES)
  let group = '', used = 0
  async function flush() {
    if (!used) return
    const compressed = await compress(pending.subarray(0, used), { level: 6 })
    length += compressed.length
    if (compressed.length > MAX_BLOCK_STORED || length > MAX_BOOK_STORED) throw tooLarge()
    blocks.push({ group, bytes: used, stored: compressed.length, sha256: blockHash(header, blocks.length, group, compressed) })
    writeFileSync(fd, compressed)
    used = 0
  }
  for (const file of header.files) {
    if (group !== groupOf(file.path)) await flush()
    group = groupOf(file.path)
    const data = load(file)
    if (data.length !== file.bytes || digest(data).toString('hex') !== file.sha256) throw new BackupFailure('export-failed')
    for (let offset = 0; offset < data.length;) {
      const n = data.copy(pending, used, offset, offset + BLOCK_BYTES - used)
      used += n
      offset += n
      if (used === BLOCK_BYTES) await flush()
    }
  }
  await flush()
  const manifest = bookManifestSchema.parse({ ...header, blocks })
  const index = Buffer.from(JSON.stringify(manifest))
  if (index.length > MAX_INDEX_BYTES || length + index.length + footerBytes > MAX_BOOK_STORED) throw tooLarge()
  const footer = Buffer.alloc(footerBytes)
  digest(index).copy(footer)
  footer.writeUInt32LE(index.length, 32)
  writeFileSync(fd, index)
  writeFileSync(fd, footer)
  return manifest
}

export function readBookIndex(fd: number) {
  const size = fstatSync(fd).size
  if (size > MAX_BOOK_STORED) throw tooLarge()
  if (size < magic.length + footerBytes || !hasBookHeader(fd)) throw invalid()
  const footer = readAt(fd, size - footerBytes, footerBytes)
  const length = footer.readUInt32LE(32)
  const start = size - footerBytes - length
  if (length > MAX_INDEX_BYTES || start < magic.length) throw invalid()
  const index = readAt(fd, start, length)
  if (!digest(index).equals(footer.subarray(0, 32))) throw invalid()
  const book = bookManifestSchema.parse(JSON.parse(index.toString('utf8')))
  checkBookSize(book.files)
  let cursor = magic.length, block = 0, used = 0, group = ''
  const consume = () => {
    if (!used) return
    const current = book.blocks[block++]
    if (current?.bytes !== used || current.group !== group) throw invalid()
    cursor += current.stored
    used = 0
  }
  for (const file of book.files) {
    if (group !== groupOf(file.path)) consume()
    group = groupOf(file.path)
    used += file.bytes
    while (used >= BLOCK_BYTES) {
      const remaining = used - BLOCK_BYTES
      used = BLOCK_BYTES
      consume()
      used = remaining
    }
  }
  consume()
  if (cursor !== start || block !== book.blocks.length) throw invalid()
  return book
}

/** The caller verifies the complete owner/path allowlist before the first write. */
export async function extractBook(fd: number, book: BookManifest, payload: string) {
  let cursor = magic.length, ordinal = 0, offset = 0
  let data: Buffer = Buffer.alloc(0)
  for (const file of book.files) {
    const hash = createHash('sha256')
    const out = openSync(privateWriteParent(payload, join(payload, file.path)), 'wx', 0o600)
    try {
      for (let left = file.bytes; left > 0;) {
        if (offset === data.length) {
          const block = book.blocks[ordinal]
          const packed = readAt(fd, cursor, block.stored)
          if (blockHash(book, ordinal, block.group, packed) !== block.sha256) throw invalid()
          data = await expand(packed, { maxOutputLength: block.bytes })
          if (data.length !== block.bytes) throw invalid()
          cursor += packed.length
          ordinal++
          offset = 0
        }
        const part = data.subarray(offset, offset + left)
        writeFileSync(out, part)
        hash.update(part)
        offset += part.length
        left -= part.length
      }
      if (hash.digest('hex') !== file.sha256) throw invalid()
    } finally { closeSync(out) }
  }
  if (offset !== data.length || ordinal !== book.blocks.length) throw invalid()
}
