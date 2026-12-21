import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeScopedDraftKey, type CitedArtifactRef } from '../../src/shared'
import { INITIAL_SCOPED_DRAFT_STORE, scopedDraftReducer } from '../../src/renderer/src/book/useScopedDrafts'

describe('Phase 4 ui-next promotion — scoped drafts, CSS U4 floors & diary secrecy', () => {
  it('U2/U3: isolates drafts and artifact citations across 5-tuple channel and seat switches verbatim', () => {
    const privateKey = makeScopedDraftKey({
      bookId: 'local',
      branchId: 'main',
      seatActorId: 'taozi',
      borrowSessionId: 'host',
      channelId: 'private',
    })
    const publicKey = makeScopedDraftKey({
      bookId: 'local',
      branchId: 'main',
      seatActorId: 'taozi',
      borrowSessionId: 'host',
      channelId: 'room_public',
    })
    const shopkeeperKey = makeScopedDraftKey({
      bookId: 'local',
      branchId: 'main',
      seatActorId: 'shopkeeper',
      borrowSessionId: 'borrow-sk1',
      channelId: 'dm.shopkeeper',
    })
    const qingxiKey = makeScopedDraftKey({
      bookId: 'local',
      branchId: 'main',
      seatActorId: 'linwan',
      borrowSessionId: 'borrow-qx1',
      channelId: 'dm.linwan',
    })

    const day13Quote: CitedArtifactRef = {
      refId: 'spec.oak-leaf:v1:d13',
      entityId: 'spec.oak-leaf',
      atTick: 18_720,
      stateRevision: 1,
      pageDay: 13,
      artifactVariant: 'oak-leaf-half-penciled',
      labelAtCitation: '半描的高山栎叶脉纸',
    }

    let state = INITIAL_SCOPED_DRAFT_STORE
    state = scopedDraftReducer(state, { type: 'set_text', key: privateKey, text: '桃子私聊草稿', addressVersion: 1 })
    state = scopedDraftReducer(state, { type: 'add_quote', key: privateKey, quote: day13Quote, addressVersion: 1 })
    state = scopedDraftReducer(state, { type: 'set_text', key: publicKey, text: '书店公开发言草稿', addressVersion: 2 })
    state = scopedDraftReducer(state, { type: 'set_text', key: shopkeeperKey, text: '给旧书店店主的留言', addressVersion: 3 })
    state = scopedDraftReducer(state, { type: 'set_text', key: qingxiKey, text: '晴汐独立借用窗口草稿', addressVersion: 4 })

    // Returning to private seat preserves exact text AND citation without cross-bleeding into any other slot
    expect(state.byKey[privateKey]?.text).toBe('桃子私聊草稿')
    expect(state.byKey[privateKey]?.quotes).toEqual([day13Quote])
    expect(state.byKey[publicKey]?.text).toBe('书店公开发言草稿')
    expect(state.byKey[publicKey]?.quotes).toEqual([])
    expect(state.byKey[shopkeeperKey]?.text).toBe('给旧书店店主的留言')
    expect(state.byKey[shopkeeperKey]?.quotes).toEqual([])
    expect(state.byKey[qingxiKey]?.text).toBe('晴汐独立借用窗口草稿')
    expect(state.byKey[qingxiKey]?.quotes).toEqual([])
  })

  it('U4: production CSS and WorldDraftCanvas enforce min-height >= 360px on wash-demo-canvas', () => {
    const prodCss = readFileSync(join(process.cwd(), 'src/renderer/src/book/stage-next.css'), 'utf8')
    const canvasSrc = readFileSync(join(process.cwd(), 'src/renderer/src/book/WorldDraftCanvas.tsx'), 'utf8')
    expect(prodCss).toContain('min-height: 360px')
    expect(canvasSrc).toContain('minHeight: 360')
  })

  it('removes plaintext diary zip password exposure from DiaryControls', () => {
    const diarySrc = readFileSync(join(process.cwd(), 'src/renderer/src/tools/DiaryControls.tsx'), 'utf8')
    expect(diarySrc).not.toContain('entry.key')
  })
})
