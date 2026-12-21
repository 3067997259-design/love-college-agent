import { useCallback, useEffect, useReducer, useRef } from 'react'
import { makeScopedDraftKey } from '../../../shared/world-runtime'
import type { CitedArtifactRef, ScopedDraftKey } from '../../../shared'

export interface ScopedDraftSlot {
  text: string
  quotes: CitedArtifactRef[]
  attachments: string[]
  addressVersion: number
}

export interface ScopedDraftTuple {
  bookId: string
  branchId: string
  seatActorId: string
  borrowSessionId: string
  channelId: string
  addressVersion: number
}

export interface ScopedDraftStoreState {
  byKey: Record<string, ScopedDraftSlot>
  driftNotice: string | null
  pendingConfirmKey: ScopedDraftKey | null
}

type ScopedDraftAction =
  | { type: 'set_text'; key: ScopedDraftKey; text: string; addressVersion: number }
  | { type: 'add_quote'; key: ScopedDraftKey; quote: CitedArtifactRef; addressVersion: number }
  | { type: 'remove_quote'; key: ScopedDraftKey; refId: string }
  | { type: 'clear_quotes'; key: ScopedDraftKey }
  | { type: 'clear_slot'; key: ScopedDraftKey }
  | { type: 'set_drift'; notice: string | null; pendingConfirmKey?: ScopedDraftKey | null }
  | { type: 'ack_confirm' }

const EMPTY_SLOT = (addressVersion = 1): ScopedDraftSlot => ({
  text: '',
  quotes: [],
  attachments: [],
  addressVersion,
})

export function scopedDraftReducer(
  state: ScopedDraftStoreState,
  action: ScopedDraftAction,
): ScopedDraftStoreState {
  switch (action.type) {
    case 'set_text': {
      const prev = state.byKey[action.key] ?? EMPTY_SLOT(action.addressVersion)
      return {
        ...state,
        byKey: {
          ...state.byKey,
          [action.key]: {
            ...prev,
            text: action.text,
            addressVersion: action.addressVersion,
          },
        },
        pendingConfirmKey: null,
      }
    }
    case 'add_quote': {
      const prev = state.byKey[action.key] ?? EMPTY_SLOT(action.addressVersion)
      const exists = prev.quotes.some(q => q.refId === action.quote.refId)
      const quotes = exists ? prev.quotes : [...prev.quotes, action.quote]
      return {
        ...state,
        byKey: {
          ...state.byKey,
          [action.key]: {
            ...prev,
            quotes,
            addressVersion: action.addressVersion,
          },
        },
      }
    }
    case 'remove_quote': {
      const prev = state.byKey[action.key]
      if (!prev) return state
      return {
        ...state,
        byKey: {
          ...state.byKey,
          [action.key]: {
            ...prev,
            quotes: prev.quotes.filter(q => q.refId !== action.refId),
          },
        },
      }
    }
    case 'clear_quotes': {
      const prev = state.byKey[action.key]
      if (!prev || prev.quotes.length === 0) return state
      return {
        ...state,
        byKey: {
          ...state.byKey,
          [action.key]: { ...prev, quotes: [] },
        },
      }
    }
    case 'clear_slot': {
      const prev = state.byKey[action.key]
      return {
        ...state,
        byKey: {
          ...state.byKey,
          [action.key]: EMPTY_SLOT(prev?.addressVersion ?? 1),
        },
        driftNotice: null,
        pendingConfirmKey: null,
      }
    }
    case 'set_drift':
      return {
        ...state,
        driftNotice: action.notice,
        pendingConfirmKey: action.pendingConfirmKey ?? null,
      }
    case 'ack_confirm':
      return {
        ...state,
        driftNotice: null,
        pendingConfirmKey: null,
      }
  }
}

export const INITIAL_SCOPED_DRAFT_STORE: ScopedDraftStoreState = {
  byKey: {},
  driftNotice: null,
  pendingConfirmKey: null,
}

/**
 * Five-tuple isolated composer draft & citation hook (`bookId:branchId:seatActorId:borrowSessionId:channelId`).
 * Eliminates U2 (cross-channel quote bleed) and U3 (seat switch draft leak), and enforces pre-send
 * confirmation whenever `addressVersion` or recipient seat changes while a draft exists.
 */
export function useScopedDrafts(tuple: ScopedDraftTuple, seatLabel: string, initialText = '') {
  const activeKey = makeScopedDraftKey({
    bookId: tuple.bookId,
    branchId: tuple.branchId,
    seatActorId: tuple.seatActorId,
    borrowSessionId: tuple.borrowSessionId,
    channelId: tuple.channelId,
  })

  const [state, dispatch] = useReducer(
    scopedDraftReducer,
    initialText,
    (seed): ScopedDraftStoreState => (
      seed
        ? {
            byKey: {
              [activeKey]: {
                text: seed,
                quotes: [],
                attachments: [],
                addressVersion: tuple.addressVersion,
              },
            },
            driftNotice: null,
            pendingConfirmKey: null,
          }
        : INITIAL_SCOPED_DRAFT_STORE
    ),
  )
  const prevRef = useRef<{ key: ScopedDraftKey; seatActorId: string; seatLabel: string; addressVersion: number }>({
    key: activeKey,
    seatActorId: tuple.seatActorId,
    seatLabel,
    addressVersion: tuple.addressVersion,
  })

  useEffect(() => {
    const prev = prevRef.current
    if (prev.key !== activeKey || prev.addressVersion !== tuple.addressVersion) {
      const prevSlot = state.byKey[prev.key]
      const prevHasContent = Boolean(prevSlot && (prevSlot.text.trim().length > 0 || prevSlot.quotes.length > 0))
      const curSlot = state.byKey[activeKey]
      const curHasContent = Boolean(curSlot && (curSlot.text.trim().length > 0 || curSlot.quotes.length > 0))
      if (prev.seatActorId !== tuple.seatActorId && prevHasContent) {
        dispatch({
          type: 'set_drift',
          notice: `对话席位已切换至「${seatLabel}」，刚才写给「${prev.seatLabel}」的草稿与引用已独立留在原页，没有带过来。`,
          pendingConfirmKey: curHasContent ? activeKey : null,
        })
      } else if (prev.key !== activeKey && prevHasContent) {
        dispatch({
          type: 'set_drift',
          notice: '已切换频道，原频道的未发出草稿与引用已各自收好。',
          pendingConfirmKey: curHasContent ? activeKey : null,
        })
      } else {
        dispatch({ type: 'set_drift', notice: null, pendingConfirmKey: null })
      }
      prevRef.current = {
        key: activeKey,
        seatActorId: tuple.seatActorId,
        seatLabel,
        addressVersion: tuple.addressVersion,
      }
    }
  }, [activeKey, tuple.seatActorId, tuple.addressVersion, seatLabel, state.byKey])

  const currentSlot = state.byKey[activeKey] ?? EMPTY_SLOT(tuple.addressVersion)

  const setText = useCallback(
    (text: string) => dispatch({ type: 'set_text', key: activeKey, text, addressVersion: tuple.addressVersion }),
    [activeKey, tuple.addressVersion],
  )
  const addQuote = useCallback(
    (quote: CitedArtifactRef) => dispatch({ type: 'add_quote', key: activeKey, quote, addressVersion: tuple.addressVersion }),
    [activeKey, tuple.addressVersion],
  )
  const removeQuote = useCallback(
    (refId: string) => dispatch({ type: 'remove_quote', key: activeKey, refId }),
    [activeKey],
  )
  const clearQuotes = useCallback(
    () => dispatch({ type: 'clear_quotes', key: activeKey }),
    [activeKey],
  )
  const clearCurrent = useCallback(
    () => dispatch({ type: 'clear_slot', key: activeKey }),
    [activeKey],
  )
  const acknowledgeDrift = useCallback(() => dispatch({ type: 'ack_confirm' }), [])

  const otherSlotsWithDraft = Object.entries(state.byKey)
    .filter(([k, slot]) => k !== activeKey && (slot.text.trim().length > 0 || slot.quotes.length > 0))
    .map(([k]) => k as ScopedDraftKey)

  const needsRecipientConfirm = state.pendingConfirmKey === activeKey
    && (currentSlot.text.trim().length > 0 || currentSlot.quotes.length > 0)

  return {
    activeKey,
    text: currentSlot.text,
    quotes: currentSlot.quotes,
    attachments: currentSlot.attachments,
    addressVersion: tuple.addressVersion,
    driftNotice: state.driftNotice,
    needsRecipientConfirm,
    otherSlotsWithDraft,
    setText,
    addQuote,
    removeQuote,
    clearQuotes,
    clearCurrent,
    acknowledgeDrift,
  }
}
