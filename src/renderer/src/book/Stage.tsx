import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type {
  AppBridge,
  AppSnapshot,
  BookPageQuery,
  BookPageView,
  CitedArtifactRef,
  LightboxOpenPayload,
} from '../../../shared'
import copy from '../voice/book.zh.json'
import { useRootAmbience } from './ambience'
import { AtelierLightbox } from './AtelierLightbox'
import { sendCommand } from './command'
import { useLiveFlip } from './live'
import { LeftPage } from './LeftPage'
import { fill, dayKeyLabel } from './life/text'
import { ProofSlipDrawer, type ProofSlipData } from './ProofSlipDrawer'
import { QuillDock } from './quill/QuillDock'
import { introStepOf, OnboardingPage, type OnboardingStep } from '../onboarding/OnboardingPage'
import { SettingsSpread } from '../tools/SettingsSpread'
import { RightPage } from './RightPage'
import { OldPage, type Quote } from './history/OldPage'
import { useHistoryPhoto, useOldPages } from './history/useHistory'
import { DiaryBook, RibbonKey } from './sheets/DiaryBook'
import { ExtensionGlyph, ExtensionSheet } from './sheets/ExtensionSheet'
import { GiftShelf } from './sheets/GiftShelf'
import { ScheduleChronicle } from './sheets/ScheduleChronicle'
import { PluginCenter } from '../plugins/PluginCenter'
import './book.css'
import './sheets/sheets.css'
import './stage-next.css'

const STAGE_W = 1600
const WIDE_STAGE_W = 1820
const STAGE_H = 1000
const FOLD_BREAKPOINT = 1120

type CoreTab = 'chat' | 'plugins' | 'schedule' | 'gifts' | 'diary' | 'settings'
type Tab = CoreTab | `ext:${string}`
const BEFORE_EXT_TABS: readonly CoreTab[] = ['chat', 'plugins', 'schedule']
const AFTER_EXT_TABS: readonly CoreTab[] = ['gifts', 'diary', 'settings']
const extTabKey = (bindingId: string, sheetId: string): `ext:${string}` => `ext:${bindingId}:${sheetId}`

/** Three-posture viewport observer: `spread` (1600×1000) / `wide-leaf` (1820×1000) / `folded-single` (<1120px 1:1). */
function useViewportPosture(wideLeaf: boolean) {
  const ref = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: STAGE_W, height: STAGE_H })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return
      setSize({ width: entry.contentRect.width, height: entry.contentRect.height })
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const folded = size.width > 0 && size.width < FOLD_BREAKPOINT
  const designW = wideLeaf && !folded ? WIDE_STAGE_W : STAGE_W
  const scale = folded ? 1 : Math.min(size.width / designW, size.height / STAGE_H)
  return { ref, folded, scale }
}

export function Stage({
  snapshot,
  bridge,
  settings = false,
}: {
  snapshot: AppSnapshot
  bridge: AppBridge
  settings?: boolean
}) {
  const [wideLeaf, setWideLeaf] = useState(false)
  const [peekLeftInFolded, setPeekLeftInFolded] = useState(false)
  const { ref, folded, scale } = useViewportPosture(wideLeaf)
  const { companion } = snapshot
  useRootAmbience(companion)

  const [step, setStep] = useState<OnboardingStep>('cover')
  const [previewDone, setPreviewDone] = useState(false)
  const needed = snapshot.onboarding?.status === 'needed' || (!previewDone && previewOnboarding() !== null)
  const onboarding = needed ? step : null
  const [painted, setPainted] = useState<string[]>([])
  const [tapped, setTapped] = useState(false)
  useLayoutEffect(() => {
    if (needed) {
      setStep('cover')
      setPainted([])
      setTapped(false)
    }
  }, [needed, snapshot.scope.characterId])

  const [rawTab, setTab] = useState<Tab>(() => snapshot.life?.bookLab ? 'schedule' : previewTab())
  const extSheets = snapshot.extensionPorts?.sheets ?? []
  const activeExtSheet = rawTab.startsWith('ext:')
    ? extSheets.find((sheet) => extTabKey(sheet.bindingId, sheet.declaration.id) === rawTab || rawTab === 'ext:first')
    : undefined
  const tab: Tab = activeExtSheet ? extTabKey(activeExtSheet.bindingId, activeExtSheet.declaration.id) : rawTab.startsWith('ext:') ? 'chat' : rawTab

  const [diaryFocus, setDiaryFocus] = useState<string | null>(null)
  const [opened, markOpened] = useOpenedDiaries()
  const old = useOldPages(snapshot, bridge)
  const [quote, setQuote] = useState<Quote | null>(null)
  const [pendingCitation, setPendingCitation] = useState<CitedArtifactRef | null>(null)
  const [viewingBookPage, setViewingBookPage] = useState<BookPageView | null>(null)
  const [lightbox, setLightbox] = useState<LightboxOpenPayload | null>(null)
  const [proofSlip, setProofSlip] = useState<ProofSlipData | null>(null)
  const [passingFileName, setPassingFileName] = useState<string | null>(null)

  useEffect(() => {
    setQuote(null)
    setPendingCitation(null)
  }, [snapshot.epoch])

  const turnTab = (next: Tab) => {
    old.close()
    setTab(next)
    setPeekLeftInFolded(false)
  }

  const openBookPage = async (query: BookPageQuery) => {
    if (!bridge.readBookPage) return
    try {
      const page = await bridge.readBookPage(query)
      if (page) {
        const collapseToLive = page.moment.isLiveHead
          && page.moment.observerId === 'taozi'
          && query.atTick === undefined
          && !query.eventId
        setViewingBookPage(collapseToLive ? null : page)
        turnTab('chat')
      }
    } catch {
      // Keep current page intact if historical read fails
    }
  }

  const jumpToWorldDay = async (dayOfBook: number) => {
    await openBookPage({ dayOfBook })
  }

  const activeBranchId = snapshot.worldLive?.worldNow.branchId
  const atelierSyncKey = snapshot.atelier
    ? `${snapshot.atelier.status}:${snapshot.atelier.mode}:${snapshot.atelier.usedToday}:${snapshot.atelier.inFlightCount}:${snapshot.atelier.pendingReviewCount}:${snapshot.atelier.recoveredOrderCount ?? 0}`
    : 'none'

  useEffect(() => {
    if (!viewingBookPage || !bridge.readBookPage) return
    let cancelled = false
    const targetBranch = activeBranchId ?? viewingBookPage.moment.branchId
    const branchSwitched = targetBranch !== viewingBookPage.moment.branchId
    const query = branchSwitched
      ? { branchId: targetBranch, dayOfBook: viewingBookPage.moment.dayOfBook, observerId: viewingBookPage.moment.observerId }
      : {
          branchId: targetBranch,
          dayOfBook: viewingBookPage.moment.dayOfBook,
          atTick: viewingBookPage.moment.atTick,
          ...(viewingBookPage.moment.eventId ? { eventId: viewingBookPage.moment.eventId } : {}),
          observerId: viewingBookPage.moment.observerId,
        }
    void bridge.readBookPage(query).then((page) => {
      if (cancelled || !page) return
      setViewingBookPage(page)
    }).catch(() => {
      // Preserve current historical view on transient read error
    })
    return () => { cancelled = true }
  }, [
    atelierSyncKey,
    activeBranchId,
    bridge,
    viewingBookPage?.moment.branchId,
    viewingBookPage?.moment.dayOfBook,
    viewingBookPage?.moment.atTick,
    viewingBookPage?.moment.eventId,
    viewingBookPage?.moment.observerId,
  ])

  const triggerFilePass = (fileName: string) => {
    setPassingFileName(fileName)
  }

  const historyPhoto = useHistoryPhoto(snapshot, tab === 'chat' ? old.view : null)
  const unread = useChatUnread(snapshot, tab === 'chat')
  const openDiary = (id: string) => {
    turnTab('diary')
    setDiaryFocus(id)
  }

  const renderCoreBookmark = (id: CoreTab) => {
    const active = id === tab
    return (
      <button
        key={id}
        type="button"
        className="bookmark"
        data-active={active}
        data-unread={id === 'chat' && unread}
        aria-current={active ? 'page' : undefined}
        disabled={id === 'settings' && !settings}
        aria-label={id === 'chat' && unread ? `${copy.tabs.chat}（${copy.chatUnread}）` : undefined}
        onClick={() => turnTab(id)}
      >
        {copy.tabs[id]}
      </button>
    )
  }

  const latest = snapshot.diary?.entries.findLast((entry) => entry.unlocked)
  const ribbonKey = !onboarding && latest?.unlocked && !opened.has(latest.id) ? latest : null
  const keyArriving = useLiveFlip(snapshot.epoch, ribbonKey?.id ?? '')

  const handleDecideCandidate = (
    slotId: string,
    candidateId: string,
    decision: 'adopt' | 'stash' | 'reject',
    opts?: { solidifyDebut?: boolean },
  ) => {
    void sendCommand(bridge, snapshot.epoch, {
      type: 'atelier.candidate.decide',
      slotId,
      candidateId,
      decision,
      ...(opts?.solidifyDebut !== undefined ? { solidifyDebut: opts.solidifyDebut } : {}),
    })
  }

  const livePlaceLabel = snapshot.worldLive?.taozi.placeLabel ?? (companion.locationId === 'room' ? '书房' : companion.locationId)
  const liveSummary = snapshot.worldLive?.taozi.activitySummary ?? (companion.mode === 'quiet' ? '安静陪读' : '常伴')

  const rightContent = onboarding ? (
    <OnboardingPage
      snapshot={snapshot}
      bridge={bridge}
      step={onboarding}
      painted={painted}
      tapped={tapped}
      onStep={setStep}
      onDone={() => setPreviewDone(true)}
    />
  ) : (
    <>
      <RightPage
        snapshot={snapshot}
        bridge={bridge}
        hidden={tab !== 'chat' || !!old.view}
        wideLeaf={wideLeaf}
        onToggleWideLeaf={() => setWideLeaf((w) => !w)}
        onOpenShelf={() => turnTab('gifts')}
        onOpenPlugins={() => turnTab('plugins')}
        onTurnBack={old.past.length ? () => old.open(old.past.at(-1)!.sessionId) : undefined}
        onJumpToWorldDay={(day) => { void jumpToWorldDay(day) }}
        viewingBookPage={viewingBookPage}
        onReturnToLivePage={() => setViewingBookPage(null)}
        incomingCitation={pendingCitation}
        onConsumeCitation={() => setPendingCitation(null)}
        quote={quote}
        onClearQuote={() => setQuote(null)}
        onRestoreQuote={setQuote}
        onFilePassed={triggerFilePass}
        onOpenProofSlip={setProofSlip}
      />
      {tab === 'chat' && old.view && (
        <OldPage
          key={old.view.info.sessionId}
          info={old.view.info}
          page={old.view.page}
          failed={old.view.failed}
          older={old.neighbor(-1)}
          newer={old.neighbor(1)}
          optical={
            snapshot.opticalMemory?.enabled && bridge.readOpticalMemory
              ? {
                  frames: snapshot.opticalMemory.frames.filter((frame) => frame.sessionId === old.view!.info.sessionId),
                  read: (frameId) => bridge.readOpticalMemory!(frameId),
                }
              : null
          }
          onTurn={old.open}
          onToday={old.close}
          onQuote={(next) => {
            setQuote(next)
            old.close()
          }}
        />
      )}
      {tab === 'plugins' && <PluginCenter snapshot={snapshot} bridge={bridge} />}
      {tab === 'gifts' && <GiftShelf snapshot={snapshot} bridge={bridge} />}
      {tab === 'diary' && (
        <DiaryBook
          snapshot={snapshot}
          bridge={bridge}
          focusId={diaryFocus}
          onOpened={(id) => {
            markOpened(id)
            setDiaryFocus(null)
          }}
        />
      )}
      {tab === 'schedule' && (
        <ScheduleChronicle
          snapshot={snapshot}
          bridge={bridge}
          onJumpToDay={(day) => { void jumpToWorldDay(day) }}
          onOpenLightbox={setLightbox}
          onSelectResidentSeat={(actorId) => {
            void sendCommand(bridge, snapshot.epoch, { type: 'world.seat.select', seatActorId: actorId })
            turnTab('chat')
          }}
        />
      )}
      {activeExtSheet && <ExtensionSheet snapshot={snapshot} bridge={bridge} sheet={activeExtSheet} />}
      {tab === 'settings' && settings && folded && (
        <SettingsSpread
          snapshot={snapshot}
          bridge={bridge}
          folded
          onBackToChat={() => turnTab('chat')}
          onOpenPlugins={() => turnTab('plugins')}
        />
      )}
    </>
  )

  const leftPageNode = (
    <LeftPage
      snapshot={snapshot}
      bridge={bridge}
      intro={onboarding ? introStepOf(onboarding) : null}
      furniture={
        onboarding === 'alive'
          ? {
              painted,
              onPaint: (id) => {
                setTapped(false)
                setPainted((list) => (list.includes(id) ? list : [...list, id]))
              },
              onTap: () => setTapped(true),
            }
          : undefined
      }
      onOpenDiary={(dayKey) => {
        const entry = snapshot.diary?.entries.find((item) => item.dayKey === dayKey)
        if (entry) openDiary(entry.id)
      }}
      historyPhoto={onboarding ? null : historyPhoto}
      viewingBookPage={onboarding ? null : viewingBookPage}
      onReturnToLivePage={() => setViewingBookPage(null)}
      onJumpToWorldDay={(day) => { void jumpToWorldDay(day) }}
      onNavigateBookPage={(query) => { void openBookPage(query) }}
      onOpenLightbox={setLightbox}
      onCiteArtifact={(refItem) => {
        setPendingCitation(refItem)
        setPeekLeftInFolded(false)
        turnTab('chat')
      }}
      showSpeech={tab !== 'chat'}
    />
  )

  return (
    <div
      className="stage"
      ref={ref}
      data-posture={folded ? 'folded-single' : wideLeaf ? 'wide-leaf' : 'spread'}
      data-mode={companion.mode}
      data-phase={snapshot.pomodoro.phase}
      data-pose={companion.pose}
      data-location={companion.locationId}
      data-daypart={companion.daypart}
      data-lights-out={companion.lightsOut}
    >
      <h1 className="visually-hidden">Love, College &amp; Agent</h1>

      {folded ? (
        <div className="folded-notebook-shell">
          <header className="folded-cameo-bar">
            <div className="folded-cameo-status">
              <strong>
                {snapshot.worldLive && !snapshot.worldLive.terminalSeat.isHostCompanion
                  ? `❖ ${snapshot.worldLive.terminalSeat.seatActorLabel}（借用终端）`
                  : `${snapshot.onboarding?.characterName ?? '桃子'} · ${livePlaceLabel}`}
              </strong>
              <span>{liveSummary}</span>
            </div>
            <div className="folded-cameo-actions">
              {!onboarding && tab !== 'settings' && (
                <button type="button" onClick={() => setPeekLeftInFolded((v) => !v)}>
                  {peekLeftInFolded ? '回对话' : '看场景'}
                </button>
              )}
              {!onboarding && (
                <button type="button" onClick={() => turnTab(tab === 'schedule' ? 'chat' : 'schedule')}>
                  {tab === 'schedule' ? '对话' : '日程'}
                </button>
              )}
              {!onboarding && settings && (
                <button type="button" onClick={() => turnTab(tab === 'settings' ? 'chat' : 'settings')}>
                  {tab === 'settings' ? '回对话' : '设置'}
                </button>
              )}
            </div>
          </header>
          <div className="folded-page-host">
            {peekLeftInFolded && !onboarding && tab !== 'settings' ? leftPageNode : rightContent}
          </div>
        </div>
      ) : (
        <div
          className={`stage-inner ${wideLeaf && tab !== 'settings' ? 'wide-leaf' : ''}`}
          style={{ transform: `translate(-50%, -50%) scale(${scale})` }}
        >
          <div className={`book ${wideLeaf && tab !== 'settings' ? 'book-wide-leaf' : ''} ${tab === 'settings' ? 'book-settings-spread' : ''}`}>
            {(['tl', 'tr', 'bl', 'br'] as const).map((c) => (
              <span key={c} className={`corner corner-${c}`} aria-hidden />
            ))}
            <span className="ribbon" aria-hidden />
            {ribbonKey && (
              <RibbonKey
                label={fill(copy.diary.ribbonKey, { date: dayKeyLabel(ribbonKey.dayKey) })}
                arriving={keyArriving}
                onOpen={() => openDiary(ribbonKey.id)}
              />
            )}

            {passingFileName && (
              <div className="gutter-passing-file" aria-hidden onAnimationEnd={() => setPassingFileName(null)}>
                <span>📎 {passingFileName}</span>
                <small>递进她的工作桌</small>
              </div>
            )}

            {tab === 'settings' && settings && !onboarding ? (
              <div className="settings-spread-pair">
                <SettingsSpread
                  snapshot={snapshot}
                  bridge={bridge}
                  onBackToChat={() => turnTab('chat')}
                  onOpenPlugins={() => turnTab('plugins')}
                />
              </div>
            ) : (
              <>
                {leftPageNode}
                <div className="gutter" aria-hidden />
                {rightContent}
              </>
            )}

            {!onboarding && <QuillDock snapshot={snapshot} bridge={bridge} onSettings={tab === 'settings'} />}
            {!onboarding && (
              <nav className="bookmarks" aria-label="书签">
                {BEFORE_EXT_TABS.map(renderCoreBookmark)}
                {extSheets.map((sheet) => {
                  const key = extTabKey(sheet.bindingId, sheet.declaration.id)
                  const active = key === tab
                  const hasAttention =
                    !active &&
                    ((snapshot.extensionPorts?.decisions ?? []).some(
                      (item) => item.bindingId === sheet.bindingId && item.state === 'pending',
                    ) ||
                      (snapshot.extensionPorts?.events ?? []).some(
                        (item) => item.bindingId === sheet.bindingId && item.bookStatus === 'queued',
                      ))
                  return (
                    <button
                      key={key}
                      type="button"
                      className="bookmark bookmark-ext"
                      data-active={active}
                      data-unread={hasAttention}
                      data-plugin-id={sheet.pluginId}
                      data-sheet-id={sheet.declaration.id}
                      aria-current={active ? 'page' : undefined}
                      onClick={() => turnTab(key)}
                    >
                      <ExtensionGlyph glyph={sheet.declaration.glyph} />
                      <span>{sheet.declaration.tabLabel}</span>
                    </button>
                  )
                })}
                {AFTER_EXT_TABS.map(renderCoreBookmark)}
              </nav>
            )}
          </div>
        </div>
      )}

      <AtelierLightbox
        payload={lightbox}
        bridge={bridge}
        onClose={() => setLightbox(null)}
        onDecideCandidate={handleDecideCandidate}
      />

      <ProofSlipDrawer receipt={proofSlip} onClose={() => setProofSlip(null)} />
    </div>
  )
}

function useChatUnread(snapshot: AppSnapshot, onChat: boolean): boolean {
  const count =
    snapshot.messages.filter((m) => m.role === 'assistant').length +
    snapshot.candidates.length +
    snapshot.deliveries.length +
    (snapshot.gifts?.items.filter((gift) => gift.status === 'given').length ?? 0)
  const seen = useRef({ epoch: snapshot.epoch, count })
  if (onChat || seen.current.epoch !== snapshot.epoch) seen.current = { epoch: snapshot.epoch, count }
  return !onChat && count > seen.current.count
}

const OPENED_KEY = 'lca.diary.opened'
function useOpenedDiaries(): [ReadonlySet<string>, (id: string) => void] {
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(OPENED_KEY) ?? '[]') as string[])
    } catch {
      return new Set()
    }
  })
  const mark = (id: string) =>
    setOpened((current) => {
      if (current.has(id)) return current
      const next = new Set([...current, id])
      try {
        localStorage.setItem(OPENED_KEY, JSON.stringify([...next].slice(-200)))
      } catch {
        // Ignore storage failure
      }
      return next
    })
  return [opened, mark]
}

function previewOnboarding(): OnboardingStep | null {
  if ('lca' in window) return null
  return new URLSearchParams(location.search).has('onboarding') ? 'cover' : null
}

function previewTab(): Tab {
  if ('lca' in window) return 'chat'
  const tab = new URLSearchParams(location.search).get('tab')
  if (!tab) return 'chat'
  if (tab === 'plugins' || tab === 'schedule' || tab === 'gifts' || tab === 'diary' || tab === 'settings') return tab
  if (tab === 'ext') return 'ext:first'
  if (tab.startsWith('ext:')) return tab as `ext:${string}`
  return 'chat'
}
