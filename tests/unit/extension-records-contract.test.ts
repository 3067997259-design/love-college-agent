import { describe, expect, it } from 'vitest'
import { extensionRecordsSnapshotSchema } from '../../src/shared/extension-records'

const source = { bindingId: 'binding', id: 'source', version: 1, sha256: 'a'.repeat(64) }
const item = { id: 'item', version: 1, source, title: '完整事项', category: '通知', status: { label: '无日期', tone: 'neutral' as const }, fields: [{ label: '说明', value: '2026-11-10 全天；不补成零点。' }], originalIds: ['original'] }
const page = { id: 'collection', title: '事项', cursor: 'page.1', previousCursor: null, asOfMs: 1, complete: false, health: 'partial' as const, summary: '部分来源不可用；仍在读取后续页。', items: [item], tombstones: [] }

describe('provider record projection contract', () => {
  it('keeps undated records and complete text, without claiming a partial page is complete', () => {
    const value = { ...page, items: [{ ...item, title: '长'.repeat(32000) }] }
    expect(extensionRecordsSnapshotSchema.parse(value)).toEqual(value)
    expect(extensionRecordsSnapshotSchema.parse({ ...page, complete: true }).health).toBe('partial')
  })
  it('rejects duplicate identities, malformed source versions and cursor self references', () => {
    for (const value of [
      { ...page, items: [item, item] }, { ...page, tombstones: [{ id: item.id, version: 2 }] },
      { ...page, previousCursor: page.cursor }, { ...page, items: [{ ...item, source: { ...source, version: 0 } }] },
    ]) expect(extensionRecordsSnapshotSchema.safeParse(value).success).toBe(false)
  })
  it('has no arbitrary UI action or renderer RPC and rejects oversized pages without truncating', () => {
    expect(extensionRecordsSnapshotSchema.safeParse({ ...page, onClick: 'execute' }).success).toBe(false)
    expect(extensionRecordsSnapshotSchema.safeParse({ ...page, items: [{ ...item, fields: [{ label: '说明', value: 'x'.repeat(32001) }] }] }).success).toBe(false)
    expect(extensionRecordsSnapshotSchema.safeParse({ ...page, items: Array.from({ length: 4 }, (_, index) => ({ ...item, id: `item.${index}`, title: '长'.repeat(32000) })) }).success).toBe(false)
  })
})
