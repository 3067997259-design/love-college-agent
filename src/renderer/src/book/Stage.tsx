import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { AppBridge, AppSnapshot } from '../../../shared'
import copy from '../voice/book.zh.json'
import { useRootAmbience } from './ambience'
import { useLiveFlip } from './live'
import { LeftPage } from './LeftPage'
import { IllustrationAlbum } from './IllustrationAlbum'
import { fill, dayKeyLabel } from './life/text'
import { QuillDock } from './quill/QuillDock'
import { introStepOf, OnboardingPage, type OnboardingStep } from '../onboarding/OnboardingPage'
import { SettingsPage } from '../tools/SettingsPage'
import { RightPage } from './RightPage'
import { OldPage, type Quote } from './history/OldPage'
import { useHistoryPhoto, useOldPages } from './history/useHistory'
import { DiaryBook, RibbonKey } from './sheets/DiaryBook'
import { ExtensionGlyph, ExtensionSheet } from './sheets/ExtensionSheet'
import { GiftShelf } from './sheets/GiftShelf'
import { ScheduleSheet } from './sheets/ScheduleSheet'
import { PluginCenter } from '../plugins/PluginCenter'
import './book.css'
import './sheets/sheets.css'

const STAGE_W = 1600
const STAGE_H = 1000
type CoreTab = 'chat' | 'plugins' | 'schedule' | 'gifts' | 'diary' | 'settings'
type Tab = CoreTab | `ext:${string}`
const BEFORE_EXT_TABS: readonly CoreTab[] = ['chat', 'plugins', 'schedule']
const AFTER_EXT_TABS: readonly CoreTab[] = ['gifts', 'diary', 'settings']
const extTabKey = (bindingId: string, sheetId: string): `ext:${string}` => `ext:${bindingId}:${sheetId}`

/** 书按固定的设计尺寸排版，整体缩放到窗口；书外露出的是书桌（美术规格 §6.1） */
function useFitScale() {
  const ref = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(1)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      setScale(Math.min(width / STAGE_W, height / STAGE_H))
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  return { ref, scale }
}

export function Stage({ snapshot, bridge, settings = false }: { snapshot: AppSnapshot; bridge: AppBridge; settings?: boolean }) {
  const { ref, scale } = useFitScale()
  const { companion } = snapshot
  useRootAmbience(companion)
  const [step, setStep] = useState<OnboardingStep>('cover')
  const [previewDone, setPreviewDone] = useState(false)
  const needed = snapshot.onboarding?.status === 'needed' || (!previewDone && previewOnboarding() !== null)
  const onboarding = needed ? step : null
  // 新手流程里点过的家具（按先后）：左页据此一件件上色，右页列出来
  const [painted, setPainted] = useState<string[]>([])
  // 只点了一下家具、没涂上：右页提示要按住拖；涂成一件就收起
  const [tapped, setTapped] = useState(false)
  useLayoutEffect(() => { if (needed) { setStep('cover'); setPainted([]); setTapped(false) } }, [needed, snapshot.scope.characterId])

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
  useEffect(() => { setQuote(null) }, [snapshot.epoch])
  const turnTab = (next: Tab) => { old.close(); setTab(next) }
  const historyPhoto = useHistoryPhoto(snapshot, tab === 'chat' ? old.view : null)
  const unread = useChatUnread(snapshot, tab === 'chat')
  const openDiary = (id: string) => { turnTab('diary'); setDiaryFocus(id) }
  const renderCoreBookmark = (id: CoreTab) => {
    const active = id === tab
    return (
      <button key={id} type="button" className="bookmark" data-active={active} data-unread={id === 'chat' && unread}
        aria-current={active ? 'page' : undefined} disabled={id === 'settings' && !settings}
        aria-label={id === 'chat' && unread ? `${copy.tabs.chat}（${copy.chatUnread}）` : undefined}
        onClick={() => turnTab(id)}>
        {copy.tabs[id]}
      </button>
    )
  }
  // 最近解锁的那一篇还没翻开过：钥匙夹在书签丝带上
  const latest = snapshot.diary?.entries.findLast((entry) => entry.unlocked)
  const ribbonKey = !onboarding && latest?.unlocked && !opened.has(latest.id) ? latest : null
  // 钥匙只在这次运行里刚解锁时“落”到丝带上；开书、重启时它本来就挂着
  const keyArriving = useLiveFlip(snapshot.epoch, ribbonKey?.id ?? '')

  return (
    <div className="stage" ref={ref} data-mode={companion.mode} data-phase={snapshot.pomodoro.phase}
      data-pose={companion.pose} data-location={companion.locationId} data-daypart={companion.daypart} data-lights-out={companion.lightsOut}>
      <h1 className="visually-hidden">Love, College &amp; Agent</h1>
      <div className="stage-inner" style={{ transform: `translate(-50%, -50%) scale(${scale})` }}>
        <div className="book">
          {/* 金色护角，呼应斗篷上的小金扣 */}
          {(['tl', 'tr', 'bl', 'br'] as const).map((c) => <span key={c} className={`corner corner-${c}`} aria-hidden />)}
          {/* 中缝垂下的丝带书签：就是她头发上那条 */}
          <span className="ribbon" aria-hidden />
          {ribbonKey && <RibbonKey label={fill(copy.diary.ribbonKey, { date: dayKeyLabel(ribbonKey.dayKey) })} arriving={keyArriving} onOpen={() => openDiary(ribbonKey.id)} />}
          <LeftPage snapshot={snapshot} bridge={bridge} intro={onboarding ? introStepOf(onboarding) : null}
            furniture={onboarding === 'alive' ? { painted, onPaint: (id) => { setTapped(false); setPainted((list) => list.includes(id) ? list : [...list, id]) }, onTap: () => setTapped(true) } : undefined}
            onOpenDiary={(dayKey) => { const entry = snapshot.diary?.entries.find((item) => item.dayKey === dayKey); if (entry) openDiary(entry.id) }}
            historyPhoto={onboarding ? null : historyPhoto} showSpeech={tab !== 'chat'} />
          {!onboarding && !old.view && snapshot.illustrations && <IllustrationAlbum
            key={snapshot.epoch} epoch={snapshot.epoch} album={snapshot.illustrations} bridge={bridge} />}
          <div className="gutter" aria-hidden />
          {onboarding
            ? <OnboardingPage snapshot={snapshot} bridge={bridge} step={onboarding} painted={painted} tapped={tapped}
              onStep={setStep} onDone={() => setPreviewDone(true)} />
            : <>
              <RightPage snapshot={snapshot} bridge={bridge} hidden={tab !== 'chat' || !!old.view} onOpenShelf={() => turnTab('gifts')} onOpenPlugins={() => turnTab('plugins')}
                onTurnBack={old.past.length ? () => old.open(old.past.at(-1)!.sessionId) : undefined}
                quote={quote} onClearQuote={() => setQuote(null)} onRestoreQuote={setQuote} />
              {tab === 'chat' && old.view && (
                <OldPage key={old.view.info.sessionId} info={old.view.info} page={old.view.page} failed={old.view.failed} older={old.neighbor(-1)} newer={old.neighbor(1)}
                  optical={snapshot.opticalMemory?.enabled && bridge.readOpticalMemory
                    ? { frames: snapshot.opticalMemory.frames.filter((frame) => frame.sessionId === old.view!.info.sessionId), read: (frameId) => bridge.readOpticalMemory!(frameId) }
                    : null}
                  onTurn={old.open} onToday={old.close} onQuote={(next) => { setQuote(next); old.close() }} />
              )}
              {tab === 'plugins' && <PluginCenter snapshot={snapshot} bridge={bridge} />}
              {tab === 'gifts' && <GiftShelf snapshot={snapshot} bridge={bridge} />}
              {tab === 'diary' && <DiaryBook snapshot={snapshot} bridge={bridge} focusId={diaryFocus} onOpened={(id) => { markOpened(id); setDiaryFocus(null) }} />}
              {tab === 'schedule' && <ScheduleSheet snapshot={snapshot} bridge={bridge} />}
              {activeExtSheet && <ExtensionSheet snapshot={snapshot} bridge={bridge} sheet={activeExtSheet} />}
              {tab === 'settings' && settings && <SettingsPage snapshot={snapshot} bridge={bridge} onOpenPlugins={() => turnTab('plugins')} />}
            </>}
          {!onboarding && <QuillDock snapshot={snapshot} bridge={bridge} onSettings={tab === 'settings'} />}
          {!onboarding && (
            <nav className="bookmarks" aria-label="书签">
              {BEFORE_EXT_TABS.map(renderCoreBookmark)}
              {extSheets.map((sheet) => {
                const key = extTabKey(sheet.bindingId, sheet.declaration.id)
                const active = key === tab
                const hasAttention = !active && (
                  (snapshot.extensionPorts?.decisions ?? []).some((item) => item.bindingId === sheet.bindingId && item.state === 'pending')
                  || (snapshot.extensionPorts?.events ?? []).some((item) => item.bindingId === sheet.bindingId && item.bookStatus === 'queued')
                )
                return (
                  <button key={key} type="button" className="bookmark bookmark-ext" data-active={active} data-unread={hasAttention}
                    data-plugin-id={sheet.pluginId} data-sheet-id={sheet.declaration.id}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => turnTab(key)}>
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
    </div>
  )
}

/**
 * 不在对话页时，对话里来了新东西（她的话、候选、交付、礼物）：对话书签上点一个墨点。
 * 只数条目，不读内容；翻回对话就清掉。
 */
function useChatUnread(snapshot: AppSnapshot, onChat: boolean): boolean {
  const count = snapshot.messages.filter((m) => m.role === 'assistant').length + snapshot.candidates.length + snapshot.deliveries.length
    + (snapshot.gifts?.items.filter((gift) => gift.status === 'given').length ?? 0)
  const seen = useRef({ epoch: snapshot.epoch, count })
  if (onChat || seen.current.epoch !== snapshot.epoch) seen.current = { epoch: snapshot.epoch, count }
  return !onChat && count > seen.current.count
}

/** 翻开过的日记：只是“钥匙还挂不挂在书签上”的本机记号，存不了也不影响内容；正文从不落到这里 */
const OPENED_KEY = 'lca.diary.opened'
function useOpenedDiaries(): [ReadonlySet<string>, (id: string) => void] {
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => {
    try { return new Set(JSON.parse(localStorage.getItem(OPENED_KEY) ?? '[]') as string[]) } catch { return new Set() }
  })
  const mark = (id: string) => setOpened((current) => {
    if (current.has(id)) return current
    const next = new Set([...current, id])
    try { localStorage.setItem(OPENED_KEY, JSON.stringify([...next].slice(-200))) } catch { /* 记不住就下次再挂一次钥匙 */ }
    return next
  })
  return [opened, mark]
}

/** Browser-only art preview; real entry is owned by snapshot.onboarding. */
function previewOnboarding(): OnboardingStep | null {
  if ('lca' in window) return null
  return new URLSearchParams(location.search).has('onboarding') ? 'cover' : null
}

/** 浏览器预览可以直接翻到某个书签：?tab=gifts 或 ?tab=ext:first */
function previewTab(): Tab {
  if ('lca' in window) return 'chat'
  const tab = new URLSearchParams(location.search).get('tab')
  if (!tab) return 'chat'
  if (tab === 'plugins' || tab === 'schedule' || tab === 'gifts' || tab === 'diary' || tab === 'settings') return tab
  if (tab === 'ext') return 'ext:first'
  if (tab.startsWith('ext:')) return tab as `ext:${string}`
  return 'chat'
}
