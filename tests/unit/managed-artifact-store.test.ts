import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, writeFileSync, linkSync, mkdirSync, readdirSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { deflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { createManagedArtifactStore, validateArtifactBytes } from '../../src/main/artifacts/managed-store'
import { artifactOfferSchema } from '../../src/shared/artifact-providers'

const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const offer = (bytes: Buffer, mime = 'text/plain') => artifactOfferSchema.parse({ id: 'offered', version: 1, title: '合成制品', mime, bytes: bytes.length, sha256: sha(bytes), sources: [], usage: 'deliverable', worldEffect: 'none', createdAtMs: 1, expiresAtMs: 10000 })
const root = () => mkdtempSync(join(tmpdir(), 'lca-managed-artifact-'))
const crc = (buffer: Buffer) => { let crc = -1; for (const byte of buffer) { crc ^= byte; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0) }; return (crc ^ -1) >>> 0 }
function png(width = 1, height = 1, data = Buffer.from([0, 255, 0, 0, 255])) {
  const chunk = (type: string, content: Buffer) => { const size = Buffer.alloc(4), check = Buffer.alloc(4), tagged = Buffer.concat([Buffer.from(type), content]); size.writeUInt32BE(content.length); check.writeUInt32BE(crc(tagged)); return Buffer.concat([size, tagged, check]) }
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(data)), chunk('IEND', Buffer.alloc(0))])
}
describe('immutable managed artifact bytes', () => {
  it('retires only owned orphan temporaries, including the post-link crash window', () => {
    const data = root(), store = createManagedArtifactStore(data), bytes = Buffer.from('saved bytes'), metadata = offer(bytes)
    store.write(metadata, bytes)
    const blobs = join(data, 'managed-artifacts', 'blobs')
    linkSync(join(blobs, metadata.sha256 + '.blob'), join(blobs, randomUUID() + '.tmp'))
    writeFileSync(join(blobs, randomUUID() + '.tmp'), 'partial')
    writeFileSync(join(blobs, 'unknown.tmp'), 'preserve')
    writeFileSync(join(blobs, 'a'.repeat(36) + '.tmp'), 'preserve-invalid-uuid')
    expect(createManagedArtifactStore(data).read(metadata.sha256)).toEqual(bytes)
    expect(readdirSync(blobs).sort()).toEqual([metadata.sha256 + '.blob', 'unknown.tmp', 'a'.repeat(36) + '.tmp'].sort())
  })
  it('checks the shared parent before creating an owner store through a junction', () => {
    const data = root(), target = root()
    symlinkSync(target, join(data, 'managed-artifacts'), 'junction')
    expect(() => createManagedArtifactStore(data, undefined, { userId: 'u', characterId: 'c' })).toThrow('ARTIFACT_UNAVAILABLE')
    expect(readdirSync(target)).toEqual([])
  })
  it('writes once by verified hash and checks bytes again on every read', () => {
    const data = root(), store = createManagedArtifactStore(data), bytes = Buffer.from('受控的合成文件'), metadata = offer(bytes)
    store.write(metadata, bytes); store.write(metadata, bytes); expect(store.read(metadata.sha256)).toEqual(bytes)
    expect(readdirSync(join(data, 'managed-artifacts/blobs'))).toEqual([metadata.sha256 + '.blob'])
    writeFileSync(join(data, 'managed-artifacts/blobs', metadata.sha256 + '.blob'), 'tampered')
    expect(() => store.read(metadata.sha256)).toThrow('ARTIFACT_UNAVAILABLE')
  })
  it('refuses arbitrary identifiers, links, hardlinks and storage overflow without touching their targets', () => {
    const data = root(), store = createManagedArtifactStore(data, 4), bytes = Buffer.from('test'), metadata = offer(bytes)
    store.write(metadata, bytes); expect(() => store.read('../outside')).toThrow()
    expect(() => store.write(offer(Buffer.from('large')), Buffer.from('large'))).toThrow('ARTIFACT_UNAVAILABLE')
    const other = join(data, 'outside'); writeFileSync(other, 'outside'); const otherHash = sha(Buffer.from('outside'))
    linkSync(other, join(data, 'managed-artifacts/blobs', otherHash + '.blob')); expect(() => store.read(otherHash)).toThrow('ARTIFACT_UNAVAILABLE')
    const linked = root(), target = root(); mkdirSync(join(linked, 'managed-artifacts')); symlinkSync(target, join(linked, 'managed-artifacts/blobs'), 'junction')
    expect(() => createManagedArtifactStore(linked)).toThrow('ARTIFACT_UNAVAILABLE')
  })
  it('rejects inconsistent MIME/hash/length and validates real UTF-8 JSON and calendar boundaries', () => {
    const text = Buffer.from('plain text')
    expect(() => validateArtifactBytes(offer(text, 'image/png'), text)).toThrow()
    expect(() => validateArtifactBytes({ ...offer(text), sha256: 'a'.repeat(64) }, text)).toThrow()
    expect(() => validateArtifactBytes(offer(Buffer.from([0xff, 0xff])), Buffer.from([0xff, 0xff]))).toThrow()
    expect(() => validateArtifactBytes(offer(text, 'application/json'), text)).toThrow()
    const json = Buffer.from('{"ok":true}'); expect(() => validateArtifactBytes(offer(json, 'application/json'), json)).not.toThrow()
    const ics = Buffer.from('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n'); expect(() => validateArtifactBytes(offer(ics, 'text/calendar'), ics)).not.toThrow()
    expect(() => validateArtifactBytes(offer(text, 'application/pdf'), text)).toThrow()
  })
  it('validates actual PNG structure, CRC, dimensions and bounded decompression before storage', () => {
    const good = png(), store = createManagedArtifactStore(root()); store.write(offer(good, 'image/png'), good); expect(store.read(sha(good))).toEqual(good)
    const corrupt = Buffer.from(good); corrupt[40] ^= 1; expect(() => store.write(offer(corrupt, 'image/png'), corrupt)).toThrow()
    const aliased = Buffer.from(good); aliased[12] |= 0x80; aliased.writeUInt32BE(crc(aliased.subarray(12, 29)), 29)
    expect(() => validateArtifactBytes(offer(aliased, 'image/png'), aliased)).toThrow()
    const huge = png(100000, 100000); expect(() => store.write(offer(huge, 'image/png'), huge)).toThrow()
    const wrongSize = png(2, 2); expect(() => store.write(offer(wrongSize, 'image/png'), wrongSize)).toThrow()
    const extra = Buffer.concat([good, Buffer.from('trailing')]); expect(() => store.write(offer(extra, 'image/png'), extra)).toThrow()
  })
})
