import { useEffect, useRef, useState } from 'react'
import type {
  AppBridge,
  AppSnapshot,
  AtelierAssetRead,
  BookPageQuery,
  BookPageView,
  CitedArtifactRef,
  LightboxOpenPayload,
} from '../../../shared'
import { resolveCharacterArt, type CharacterArt } from './characterArt'
import { resolveAwayArt } from './life/awayArt'
import { TravelPostcard } from './life/TravelPostcard'
import { AwayScene } from './life/AwayScene'
import { MailMoment } from './life/MailMoment'
import { CharacterPatches } from './deltas/CharacterPatches'
import { uiSrc } from './Character'
import { sendCommand, type CommandBody } from './command'
import { formatClock, formatRemaining } from './format'
import { locationLabel } from './labels'
import { companionCaption, currentAway, placeView, userPresent } from './life/world'
import { useLightSwitch } from './ambience'
import { useLiveFlip } from './live'
import copy from '../voice/book.zh.json'
import { fill } from './life/text'
import { useCountdown } from './useCountdown'
import { COVERED_ENOUGH, type IntroStep } from './wash/intro'
import { FURNITURE } from './wash/furniture'
import { WashRoom, type RoomBrush } from './wash/WashRoom'
import { resolvePackageScene } from './characterPackage'
import { useSafeAtelierImageUrl } from './useSafeAtelierImageUrl'
import { SillItems } from './life/SillItems'
import { HistoryPhoto, type PhotoOverlay } from './history/HistoryPhoto'
import { Tier0ArtifactGraphic } from './PaperArtifacts'
import { WorldDraftCanvas } from './WorldDraftCanvas'
import { VoiceMark } from './VoiceMark'
import { voiceLevel } from '../voice/level'
import { CollaborationPanel } from './CollaborationPanel'
import { SubagentStrip } from './team/SubagentStrip'
import { TeamRoom, teamArtReady } from './team/TeamRoom'
import { teamActive, teamMembers } from './team/teamScene'

const INTRO_ART = { key: 'desk-writing_calm', lighting: 'ambient' } as const
const GREET_ART = { key: 'facing-user_smile', lighting: 'ambient' } as const

export function LeftPage({
  snapshot,
  bridge,
  intro = null,
  furniture,
  onOpenDiary,
  historyPhoto = null,
  viewingBookPage = null,
  onReturnToLivePage,
  onJumpToWorldDay,
  onNavigateBookPage,
  onOpenLightbox,
  onCiteArtifact,
  showSpeech = true,
}: {
  snapshot: AppSnapshot
  bridge: AppBridge
  intro?: IntroStep | null
  furniture?: { painted: readonly string[]; onPaint: (id: string) => void; onTap?: () => void }
  onOpenDiary?: (dayKey: string) => void
  historyPhoto?: PhotoOverlay | null
  viewingBookPage?: BookPageView | null
  onReturnToLivePage?: () => void
  onJumpToWorldDay?: (dayOfBook: number) => void
  onNavigateBookPage?: (query: BookPageQuery) => void
  onOpenLightbox?: (payload: LightboxOpenPayload) => void
  onCiteArtifact?: (citation: CitedArtifactRef) => void
  showSpeech?: boolean
}) {
  const { companion, pomodoro, messages, capabilities, worldLive, liveVisualSlot } = snapshot
  const [commandFailed, setCommandFailed] = useState(false)
  const [parallax, setParallax] = useState({ x: 0, y: 0 })
  const [draftOpen, setDraftOpen] = useState(false)

  const command = async (body: CommandBody) => {
    const result = await sendCommand(bridge, snapshot.epoch, body)
    setCommandFailed(!result.ok)
  }

  const remaining = useCountdown(snapshot)
  const lightSwitch = useLightSwitch(companion)
  const away = companion.locationId !== 'room'
  const joined = userPresent(currentAway(snapshot.life?.outings, companion.locationId))
  const [dismissed, setDismissed] = useState<string>()
  const preview = snapshot.life?.preview
  const moved = useLiveFlip(snapshot.epoch, companion.locationId)
  const arriving = moved && !away
  const pose = away ? 'empty' : companion.pose
  const art: CharacterArt = intro ? (intro === 'done' ? GREET_ART : INTRO_ART) : resolveCharacterArt(companion)
  const packageArt = resolvePackageScene(snapshot, art)
  const importedScene = packageArt?.src
  const awayArt = !intro && away && !importedScene ? resolveAwayArt(companion) : null
  const mailReady = capabilities.find((c) => c.id === 'mail')?.status === 'ready'
  const newMail = mailReady && companion.mailboxUnseen > 0
  const mailIcon = uiSrc('mail')
  const lastLine = [...messages].reverse().find((m) => m.role === 'assistant')
  const timerOn = pomodoro.phase !== 'idle'
  const helpers = teamMembers(snapshot.collaboration)
  const helpersActive = teamActive(helpers)
  const teamPossible = !intro && !away && pose !== 'sleeping' && !companion.lightsOut && !historyPhoto && !importedScene && teamArtReady && helpers.length > 0
  const [manualShot, setManualShot] = useState<'close' | 'team' | null>(null)
  const wasActive = useRef(helpersActive)
  useEffect(() => {
    if (helpersActive && !wasActive.current) setManualShot(null)
    wasActive.current = helpersActive
  }, [helpersActive])
  const team = teamPossible && manualShot === 'team'
  const [panelRequest, setPanelRequest] = useState(0)
  const backup = snapshot.backup
  const restoreId = backup?.status === 'restored' ? (backup.restoreId ?? backup.operationId ?? null) : null
  const roomRef = useRef<HTMLDivElement>(null)
  useEffect(() => voiceLevel.subscribe((_level, mouth) => {
    if (roomRef.current) roomRef.current.dataset.mouth = mouth
  }), [])

  const brushRef = useRef<RoomBrush | null>(null)
  const pressing = useRef<string | null>(null)
  const at = (event: React.PointerEvent<SVGElement>) => {
    const box = (event.currentTarget.ownerSVGElement ?? event.currentTarget).getBoundingClientRect()
    return { x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height }
  }
  const handOver = (id: string) => {
    pressing.current = null
    brushRef.current?.end()
    furniture?.onPaint(id)
  }
  const release = () => {
    if (!pressing.current) return
    pressing.current = null
    const done = brushRef.current?.end()
    if (done && done.moved < 0.02 && done.coverage < COVERED_ENOUGH) furniture?.onTap?.()
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLElement>) => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    const rect = e.currentTarget.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    const nx = ((e.clientX - rect.left) / rect.width - 0.5) * 2
    const ny = ((e.clientY - rect.top) / rect.height - 0.5) * 2
    setParallax({
      x: Math.max(-3.5, Math.min(3.5, nx * 3.5)),
      y: Math.max(-3.5, Math.min(3.5, ny * 3.5)),
    })
  }

  const activeVisualSlot = viewingBookPage?.visualSlot ?? liveVisualSlot
  const tier1Status = activeVisualSlot?.tier1Atelier.status ?? 'off'
  const adoptedCandidate = activeVisualSlot?.tier1Atelier.adoptedCandidate ?? null
  const pendingCandidate = activeVisualSlot?.tier1Atelier.pendingCandidates[0] ?? null
  const activeDraft = viewingBookPage?.worldDraft ?? worldLive?.activeDraft ?? null
  const showDraftCanvas = !intro && !viewingBookPage && (draftOpen || (activeDraft && activeDraft.stage !== 'blank'))
  const [adoptedAsset, setAdoptedAsset] = useState<AtelierAssetRead | null>(null)

  useEffect(() => {
    const token = adoptedCandidate?.viewToken
    if (!token || adoptedCandidate?.mediaUrl || !bridge.readAtelierAsset) {
      setAdoptedAsset(null)
      return
    }
    let cancelled = false
    void bridge.readAtelierAsset(token).then((res) => {
      if (!cancelled) setAdoptedAsset(res)
    }).catch(() => {
      if (!cancelled) setAdoptedAsset(null)
    })
    return () => { cancelled = true }
  }, [adoptedCandidate?.viewToken, adoptedCandidate?.mediaUrl, bridge])

  const adoptedImgUrl = useSafeAtelierImageUrl(adoptedCandidate?.mediaUrl ?? adoptedAsset?.dataUrl ?? null)
  const herName = snapshot.onboarding?.characterName ?? '桃子'
  const seat = worldLive?.terminalSeat
  const activeChannel = seat?.channels.find((ch) => ch.channelId === seat.activeChannelId)
  const citationAskLabel = seat && !seat.isHostCompanion
    ? `拿这张问${seat.seatActorLabel} ›`
    : activeChannel?.kind === 'room_public'
      ? '拿这张在现场提起 ›'
      : `拿这张问${herName} ›`
  const defaultDraftLabel = `${worldLive?.taozi.placeLabel ?? '海堤'}铅笔小径`

  const scene = importedScene ? (
    <div className="character character-color">
      <img className="character-art" data-character-package alt="" src={importedScene} draggable={false} />
    </div>
  ) : (
    <>
      <WashRoom
        art={art}
        restoreId={intro ? null : restoreId}
        intro={intro && intro !== 'done' ? intro : null}
        paintFurniture={intro ? furniture?.painted : undefined}
        lightSwitch={lightSwitch}
        brushRef={brushRef}
      />
      {awayArt && <AwayScene snapshot={snapshot} moved={moved} occluded={Boolean(historyPhoto) || team} />}
    </>
  )

  return (
    <section
      className="page page-left"
      aria-label="她在的地方"
      data-intro={intro ?? undefined}
      onPointerMove={handlePointerMove}
      onPointerLeave={() => setParallax({ x: 0, y: 0 })}
      style={{ '--px': `${parallax.x.toFixed(2)}px`, '--py': `${parallax.y.toFixed(2)}px` } as React.CSSProperties}
    >
      {!intro && (
        <button
          type="button"
          className="pull-cord room-ui"
          data-on={!companion.lightsOut}
          aria-label={companion.lightsOut ? '拉线开灯' : '拉线熄灯'}
          title={companion.lightsOut ? '开灯：计时、世界与后台活动继续' : '熄灯：暂停计时、世界演进与后台活动'}
          onClick={() => { void command({ type: 'lights.set', lightsOut: !companion.lightsOut }) }}
        >
          <span className="pull-cord-string" aria-hidden><span className="pull-cord-bead" /></span>
        </button>
      )}

      {!intro && worldLive && (
        <div className="left-world-ribbon" aria-label="世界时空状态">
          <span>
            <strong>{viewingBookPage ? `${viewingBookPage.placeLabel}（第 ${viewingBookPage.moment.dayOfBook} 页）` : worldLive.taozi.placeLabel}</strong>
            {' · '}第 {worldLive.worldNow.dayOfBook} 页
          </span>
          <span className="left-world-ribbon-right">
            {worldLive.terminalSeat.isHostCompanion
              && !worldLive.worldNow.lightsOutFrozen
              && worldLive.taozi.occupation !== 'pomodoro_focus'
              && (worldLive.taozi.attendance === 'co_attending' ? (
                <button
                  type="button"
                  className="ribbon-attend-btn"
                  onClick={() => { void command({ type: 'world.attendance.leave' }) }}
                >
                  结束同行
                </button>
              ) : !worldLive.taozi.inRoom ? (
                <button
                  type="button"
                  className="ribbon-attend-btn"
                  onClick={() => { void command({ type: 'world.attendance.invite', placeId: worldLive.taozi.placeId }) }}
                >
                  ✦ 陪她同行
                </button>
              ) : null)}
            <span
              className="left-world-status-pill"
              data-focus={worldLive.taozi.occupation === 'pomodoro_focus'}
            >
              {worldLive.taozi.occupation === 'pomodoro_focus'
                ? '◉ 在地专注陪读'
                : worldLive.terminalSeat.isHostCompanion
                  ? (worldLive.taozi.attendance === 'co_attending' ? '✦ 同行中' : worldLive.worldNow.lightsOutFrozen ? '○ 已熄灯冻结' : '● 实况')
                  : `❖ ${worldLive.terminalSeat.seatActorLabel}借用终端`}
            </span>
          </span>
        </div>
      )}

      <div
        ref={roomRef}
        className="room"
        data-photo-scene={intro ? undefined : true}
        data-session-id={intro ? undefined : snapshot.scope.sessionId}
        data-shot={team ? 'team' : 'close'}
        data-location={intro ? 'room' : companion.locationId}
        data-pose={intro ? art.key.split('_')[0] : awayArt ? 'away' : pose}
        data-lighting={team ? 'ambient' : awayArt ? awayArt.lighting : packageArt?.lighting ?? art.lighting}
        data-away={awayArt ? companion.locationId : undefined}
        data-arriving={(!intro && arriving) || undefined}
      >
        {scene}
        {!intro && !importedScene && teamArtReady && helpers.length > 0 && (
          <TeamRoom snapshot={snapshot} bridge={bridge} members={helpers} visible={team} onMore={() => setPanelRequest((n) => n + 1)} />
        )}
        {!intro && !awayArt && !importedScene && !team && <CharacterPatches art={art} snapshot={snapshot} />}
        {intro ? (
          furniture && (
            <svg className="furniture-hits" viewBox="0 0 1 1" preserveAspectRatio="none" aria-label="房间里的家具">
              {FURNITURE.map((item) => {
                const done = furniture.painted.includes(item.id)
                return (
                  <polygon
                    key={item.id}
                    className="furniture-hit"
                    data-done={done}
                    points={item.points.map((p) => p.join(',')).join(' ')}
                    role="button"
                    aria-label={done ? `${item.name}（已上色）` : `给${item.name}上色`}
                    tabIndex={done ? -1 : 0}
                    onPointerDown={(event) => {
                      if (done || event.button !== 0) return
                      if (!brushRef.current) { furniture.onPaint(item.id); return }
                      event.currentTarget.setPointerCapture(event.pointerId)
                      pressing.current = item.id
                      if (brushRef.current.begin(item.id, at(event)) >= COVERED_ENOUGH) handOver(item.id)
                    }}
                    onPointerMove={(event) => {
                      if (pressing.current !== item.id) { if (!done) brushRef.current?.hover(at(event)); return }
                      if ((brushRef.current?.to(at(event)) ?? 0) >= COVERED_ENOUGH) handOver(item.id)
                    }}
                    onPointerUp={release}
                    onPointerCancel={release}
                    onPointerLeave={() => { if (!pressing.current) brushRef.current?.hover(null) }}
                    onKeyDown={(event) => {
                      if (!done && (event.key === 'Enter' || event.key === ' ')) {
                        event.preventDefault()
                        furniture.onPaint(item.id)
                      }
                    }}
                  >
                    <title>{item.name}</title>
                  </polygon>
                )
              })}
            </svg>
          )
        ) : (
          <>
            {!awayArt && (
              <div className="wall-clock room-ui" data-photo-omit data-phase={pomodoro.phase} data-status={pomodoro.status}>
                <span className="wall-clock-time">{timerOn ? formatRemaining(remaining) : formatClock(snapshot.clock.nowMs)}</span>
                {timerOn && <span className="wall-clock-phase">{pomodoro.phase === 'focus' ? '专注' : '休息'}</span>}
              </div>
            )}
            {!away && pose !== 'sleeping' && <DoorSign snapshot={snapshot} onCommand={command} failed={commandFailed} />}
            {newMail && !awayArt && !team && (
              <div className="mail-slot room-ui" title={`${companion.mailboxUnseen} 封新邮件`}>
                <span className="mail-letter" data-icon={mailIcon ? true : undefined}>
                  {mailIcon ? <img className="mail-icon" src={mailIcon} alt="" draggable={false} /> : null}
                </span>
              </div>
            )}
            {newMail && !awayArt && !historyPhoto && !team && <MailMoment snapshot={snapshot} />}
            {away && !awayArt && <AwayNote snapshot={snapshot} writing={moved} />}
            {!away && !awayArt && !team && <SillItems snapshot={snapshot} bridge={bridge} onOpenDiary={(dayKey) => onOpenDiary?.(dayKey)} />}
            <div className="room-tint" /><div className="room-lamp" />
          </>
        )}
      </div>

      {/* Dual-time historical page view (non-spoiling Tier 0 paper + adopted plate + narrative + live-cameo-pip) */}
      {!intro && viewingBookPage && (
        <div className="historical-page-plate" role="region" aria-label={`第 ${viewingBookPage.moment.dayOfBook} 页历史画页`}>
          <div className="historical-plate-head">
            <div className="historical-title-group">
              <strong>
                📖 第 {viewingBookPage.moment.dayOfBook} 页 · {viewingBookPage.placeLabel}
              </strong>
              {onNavigateBookPage ? (
                <select
                  className="historical-perspective-tag"
                  aria-label="书页观察视角"
                  value={viewingBookPage.moment.observerId}
                  onChange={(e) => {
                    const nextObs = e.target.value
                    onNavigateBookPage({
                      branchId: viewingBookPage.moment.branchId,
                      dayOfBook: viewingBookPage.moment.dayOfBook,
                      atTick: viewingBookPage.moment.atTick,
                      ...(viewingBookPage.moment.eventId ? { eventId: viewingBookPage.moment.eventId } : {}),
                      observerId: nextObs,
                    })
                  }}
                >
                  <option value="taozi">👁 {herName}所见</option>
                  {viewingBookPage.actors.map((actor) => (
                    <option key={actor.actorId} value={actor.actorId}>
                      👁 {actor.appellationAtPage}所见
                    </option>
                  ))}
                  <option value="__public_camera__">◎ 第三人称纪事</option>
                </select>
              ) : (
                <span className="historical-perspective-tag">
                  {viewingBookPage.visualSlot?.perspective === 'third_person'
                    ? '◎ 第三人称纪事'
                    : `👁 ${viewingBookPage.moment.observerId === 'taozi' ? herName : (viewingBookPage.actors.find(a => a.actorId === viewingBookPage.moment.observerId)?.appellationAtPage ?? viewingBookPage.moment.observerId)}所见`}
                </span>
              )}
            </div>
            <div className="historical-nav-btns">
              {onNavigateBookPage && (
                <button
                  type="button"
                  className="btn-paper-ghost"
                  data-page-full-day
                  onClick={() =>
                    onNavigateBookPage({
                      branchId: viewingBookPage.moment.branchId,
                      dayOfBook: viewingBookPage.moment.dayOfBook,
                    })
                  }
                >
                  ↩ 本页全天
                </button>
              )}
              {viewingBookPage.previousDay !== null && onJumpToWorldDay && (
                <button
                  type="button"
                  className="btn-paper-ghost"
                  onClick={() => onJumpToWorldDay(viewingBookPage.previousDay!)}
                >
                  ‹ 第 {viewingBookPage.previousDay} 页
                </button>
              )}
              {viewingBookPage.nextDay !== null && onJumpToWorldDay && (
                <button
                  type="button"
                  className="btn-paper-ghost"
                  onClick={() => onJumpToWorldDay(viewingBookPage.nextDay!)}
                >
                  第 {viewingBookPage.nextDay} 页 ›
                </button>
              )}
              {onReturnToLivePage && (
                <button type="button" className="live-cameo-pip" onClick={onReturnToLivePage}>
                  ● 回到此刻实况（{worldLive?.taozi.placeLabel ?? '书房'}）
                </button>
              )}
            </div>
          </div>

          {adoptedCandidate && (
            <div className="historical-adopted-plate">
              <button
                type="button"
                className="historical-adopted-hit"
                onClick={() =>
                  onOpenLightbox?.({
                    purpose: 'inspect_original',
                    slotId: viewingBookPage.visualSlot?.slotId ?? `page:${viewingBookPage.moment.dayOfBook}`,
                    entityId: adoptedCandidate.candidateId,
                    stateRevision: adoptedCandidate.sceneRevision,
                    artifactVariant: 'adopted-illustration',
                    labelAtPage: `第 ${viewingBookPage.moment.dayOfBook} 页已采用插画（${viewingBookPage.placeLabel}）`,
                    pageDay: viewingBookPage.moment.dayOfBook,
                    caption: `场景 ${adoptedCandidate.sceneId} · rev ${adoptedCandidate.sceneRevision}`,
                    mediaUrl: adoptedImgUrl,
                  })
                }
                title="点击放大查看本页已采用插画"
              >
                {adoptedImgUrl ? (
                  <img
                    className="historical-adopted-img"
                    src={adoptedImgUrl}
                    alt={`第 ${viewingBookPage.moment.dayOfBook} 页已采用插画`}
                    draggable={false}
                  />
                ) : (
                  <span className="historical-adopted-loading">🖼 正在载入本页已采用插画…</span>
                )}
              </button>
              <small>✓ 本页已采用画室插画（点图放大细看）</small>
            </div>
          )}

          {viewingBookPage.actors.length > 0 && (
            <div className="historical-actors-strip" aria-label="当页在场与结识记录">
              {viewingBookPage.actors.map((actor) => (
                <div key={actor.actorId} className="historical-actor-chip">
                  <span>
                    ❖ <strong>{actor.appellationAtPage}</strong>
                    {actor.roleNote ? ` · ${actor.roleNote}` : ''}
                  </span>
                  {actor.todayMarginalia && (
                    <details className="actor-marginalia-inline">
                      <summary>今日旁注</summary>
                      <small>
                        第 {actor.todayMarginalia.recognizedDay} 页记作「{actor.todayMarginalia.recognizedLabel}」
                      </small>
                    </details>
                  )}
                </div>
              ))}
            </div>
          )}

          {viewingBookPage.entries.length > 0 && (
            <ul className="historical-entries-list" aria-label="当页记事">
              {viewingBookPage.entries.map((entry) => (
                <li key={entry.id} data-entry-id={entry.id}>
                  <span className="entry-bullet" aria-hidden>•</span>
                  <span>{entry.placeLabel ? `[${entry.placeLabel}] ` : ''}{entry.summary}</span>
                  {onNavigateBookPage && (
                    <button
                      type="button"
                      className="btn-paper-ghost historical-entry-jump"
                      data-entry-jump={entry.id}
                      onClick={() => {
                        const preferredObserver = entry.witnessIds.includes(viewingBookPage.moment.observerId)
                          ? viewingBookPage.moment.observerId
                          : (entry.witnessIds.find((w) => w !== 'user') ?? viewingBookPage.moment.observerId)
                        onNavigateBookPage({
                          branchId: viewingBookPage.moment.branchId,
                          dayOfBook: viewingBookPage.moment.dayOfBook,
                          atTick: entry.atTick,
                          eventId: entry.id,
                          observerId: preferredObserver,
                        })
                      }}
                    >
                      {viewingBookPage.moment.eventId === entry.id ? '● 此刻' : '查看此刻'}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}

          {viewingBookPage.worldDraft && viewingBookPage.worldDraft.stage !== 'blank' && (
            <div className="historical-draft-preview">
              <WorldDraftCanvas
                placeLabel={viewingBookPage.placeLabel}
                stage={viewingBookPage.worldDraft.stage}
                label={viewingBookPage.worldDraft.label}
                surfaceTraces={viewingBookPage.worldDraft.surfaceTraces}
                disabled
              />
            </div>
          )}

          <div className="historical-artifacts-grid">
            {viewingBookPage.artifacts.length === 0 ? (
              viewingBookPage.entries.length === 0
              && !adoptedCandidate
              && (!viewingBookPage.worldDraft || viewingBookPage.worldDraft.stage === 'blank') ? (
                <p className="sheet-empty">这一页留着安静的空白，没有额外收录的记事或纸上物证。</p>
              ) : null
            ) : (
              viewingBookPage.artifacts.map((artItem) => (
                <div key={artItem.entityId} className="historical-artifact-card">
                  <button
                    type="button"
                    className="historical-artifact-hit"
                    onClick={() =>
                      onOpenLightbox?.({
                        purpose: 'inspect_original',
                        slotId: viewingBookPage.visualSlot?.slotId ?? `page:${viewingBookPage.moment.dayOfBook}`,
                        entityId: artItem.entityId,
                        stateRevision: artItem.stateRevision,
                        artifactVariant: artItem.artifactVariant,
                        labelAtPage: artItem.labelAtPage,
                        pageDay: viewingBookPage.moment.dayOfBook,
                        caption: artItem.descriptionAtPage,
                        ...(artItem.todayMarginalia
                          ? {
                              todayMarginalia: {
                                recognizedLabel: artItem.todayMarginalia.laterLabel,
                                recognizedDay: artItem.todayMarginalia.laterDay,
                              },
                            }
                          : {}),
                      })
                    }
                    title="点击放大查看当页原件（不含未来剧透）"
                  >
                    <Tier0ArtifactGraphic
                      artifact={{
                        variant: artItem.artifactVariant,
                        label: artItem.labelAtPage,
                        stateRevision: artItem.stateRevision,
                      }}
                      compact
                    />
                  </button>
                  <div className="historical-artifact-foot">
                    <span>{artItem.labelAtPage}（v{artItem.stateRevision}）</span>
                    {onCiteArtifact && (
                      <button
                        type="button"
                        className="link-dot-btn"
                        onClick={() =>
                          onCiteArtifact({
                            refId: `${artItem.entityId}:v${artItem.stateRevision}:d${viewingBookPage.moment.dayOfBook}`,
                            entityId: artItem.entityId,
                            atTick: viewingBookPage.moment.atTick,
                            stateRevision: artItem.stateRevision,
                            pageDay: viewingBookPage.moment.dayOfBook,
                            artifactVariant: artItem.artifactVariant,
                            labelAtCitation: artItem.labelAtPage,
                          })
                        }
                      >
                        {citationAskLabel}
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Interactive pencil draft canvas overlay (Coastal Footpath 3-record lifecycle + U4 fix) */}
      {showDraftCanvas && (
        <div className="historical-page-plate" role="region" aria-label="世界铅笔草稿画布">
          <div className="historical-plate-head">
            <strong>✎ 执笔点景 · {worldLive?.taozi.placeLabel ?? '海岸'}</strong>
            <button type="button" className="btn-paper-ghost" onClick={() => setDraftOpen(false)}>
              收起画布
            </button>
          </div>
          <WorldDraftCanvas
            placeLabel={worldLive?.taozi.placeLabel ?? '海堤'}
            stage={activeDraft?.stage ?? 'blank'}
            label={activeDraft?.label ?? defaultDraftLabel}
            surfaceTraces={activeDraft?.surfaceTraces ?? []}
            disabled={companion.lightsOut}
            onSketch={() => {
              void command({
                type: 'world.draft.sketch',
                placeId: worldLive?.taozi.placeId ?? 'coast',
                label: defaultDraftLabel,
              })
            }}
            onErase={() => {
              if (activeDraft) void command({ type: 'world.draft.erase', draftId: activeDraft.draftId })
            }}
            onCommit={() => {
              if (activeDraft) void command({ type: 'world.draft.commit', draftId: activeDraft.draftId })
            }}
          />
        </div>
      )}

      {/* Atelier Tier 1 candidate corner bookmark, adopted viewer & quadruple-coded status pill */}
      {!intro && activeVisualSlot && pendingCandidate && onOpenLightbox && (
        <button
          type="button"
          className="atelier-corner-bookmark"
          onClick={() =>
            onOpenLightbox({
              purpose: 'review_candidate',
              slotId: activeVisualSlot.slotId,
              pageDay: activeVisualSlot.dayOfBook,
              candidate: pendingCandidate,
              tier0FallbackLabel: activeVisualSlot.tier0Paper.placeLabel,
            })
          }
        >
          {pendingCandidate.placement === 'historical-late'
            ? `◇ 迟到候选 (${activeVisualSlot.tier1Atelier.historicalLateCount})，点此审图`
            : '🎨 画室新候选到了，点此审图'}
        </button>
      )}

      {!intro && !viewingBookPage && activeVisualSlot && adoptedCandidate && !pendingCandidate && onOpenLightbox && (
        <button
          type="button"
          className="atelier-adopted-badge"
          onClick={() =>
            onOpenLightbox({
              purpose: 'inspect_original',
              slotId: activeVisualSlot.slotId,
              entityId: adoptedCandidate.candidateId,
              stateRevision: adoptedCandidate.sceneRevision,
              artifactVariant: 'adopted-illustration',
              labelAtPage: `第 ${activeVisualSlot.dayOfBook} 页已采用插画（${activeVisualSlot.tier0Paper.placeLabel}）`,
              pageDay: activeVisualSlot.dayOfBook,
              caption: `场景 ${adoptedCandidate.sceneId} · rev ${adoptedCandidate.sceneRevision}`,
              mediaUrl: adoptedImgUrl,
            })
          }
        >
          {adoptedImgUrl && <img className="atelier-adopted-thumb" src={adoptedImgUrl} alt="" draggable={false} />}
          <span>🖼 本页已采用插画 · 点此细看</span>
        </button>
      )}

      {!intro && activeVisualSlot && !pendingCandidate && (tier1Status === 'queued' || tier1Status === 'rendering' || tier1Status === 'refused_local_only' || tier1Status === 'failed') && (
        <div
          className="atelier-status-pill"
          data-atelier-status={tier1Status}
          role="status"
          title={activeVisualSlot.tier1Atelier.refusalReason ?? undefined}
        >
          {tier1Status === 'queued'
            ? '⏳ 画室排队冲印中…'
            : tier1Status === 'rendering'
              ? '⏳ 画室正在冲印…'
              : tier1Status === 'refused_local_only'
                ? `◇ 已留在离线纸面：${activeVisualSlot.tier1Atelier.refusalReason ?? '未外发'}`
                : '⚠ 冲印未通过（已保留离线纸面）'}
        </div>
      )}

      {!intro && activeVisualSlot?.canRequestRender && !pendingCandidate && (
        <button
          type="button"
          className="atelier-stamp-btn"
          onClick={() => {
            void command({
              type: 'atelier.slot.render',
              slotId: activeVisualSlot.slotId,
              branchId: activeVisualSlot.branchId,
              dayOfBook: activeVisualSlot.dayOfBook,
              atTick: activeVisualSlot.atTick,
              ...(activeVisualSlot.eventId ? { eventId: activeVisualSlot.eventId } : {}),
              observerId: activeVisualSlot.observerId,
            })
          }}
        >
          {adoptedCandidate ? '🎨 重新冲印这一刻' : '🎨 冲印这一刻'}
        </button>
      )}

      {!intro && !viewingBookPage && !showDraftCanvas && worldLive && (
        <button
          type="button"
          className="atelier-stamp-btn"
          style={{ top: activeVisualSlot?.canRequestRender ? 96 : 62 }}
          onClick={() => setDraftOpen(true)}
        >
          ✎ 铅笔草稿
        </button>
      )}

      {!intro && historyPhoto && <HistoryPhoto view={historyPhoto} />}
      {!intro && !historyPhoto && !team && preview && dismissed !== preview.id && (
        <TravelPostcard key={preview.id} preview={preview} close={() => setDismissed(preview.id)} />
      )}
      {!intro && !historyPhoto && !team && helpers.length > 0 && (
        <SubagentStrip snapshot={snapshot} bridge={bridge} members={helpers} onMore={() => setPanelRequest((n) => n + 1)} />
      )}
      {!intro && !historyPhoto && (
        <CollaborationPanel
          snapshot={snapshot}
          bridge={bridge}
          openRequest={panelRequest}
          shot={teamPossible ? { team, onToggle: () => setManualShot(team ? 'close' : 'team') } : undefined}
        />
      )}

      {!intro && lastLine && historyPhoto?.mode !== 'page' && <VoiceMark snapshot={snapshot} bridge={bridge} messageId={lastLine.id} />}
      {!intro && showSpeech && lastLine && historyPhoto?.mode !== 'page' && (
        <p className="speech" data-status={lastLine.status} data-absent={(away && !joined) || pose === 'sleeping' || undefined}>
          {lastLine.text}
          {lastLine.status === 'streaming' && <span className="speech-caret" />}
        </p>
      )}
    </section>
  )
}

function AwayNote({ snapshot, writing }: { snapshot: AppSnapshot; writing: boolean }) {
  const place = snapshot.companion.locationId
  const outing = currentAway(snapshot.life?.outings, place)
  const name = locationLabel(place, snapshot.world, outing?.worldId)
  const went = companionCaption(outing, name) ?? placeView(snapshot.world, place, outing?.worldId)?.note ?? fill(copy.note.wentOther, { place: name })
  const back = outing ? fill(copy.note.back, { time: formatClock(outing.returnsAtMs) }) : null
  const label = userPresent(outing) ? [went, back].join('，') : fill(back ? copy.note.titleBack : copy.note.title, { place: name, time: outing ? formatClock(outing.returnsAtMs) : '' })
  return (
    <p className="away-note" data-writing={writing} title={label} aria-label={label}>
      <span className="away-note-line" aria-hidden>{went}</span>
      {back && <span className="away-note-line away-note-time" aria-hidden>{back}</span>}
    </p>
  )
}

function DoorSign({ snapshot, onCommand, failed }: { snapshot: AppSnapshot; onCommand: (body: CommandBody) => Promise<void>; failed: boolean }) {
  const { companion, pomodoro } = snapshot
  const quiet = companion.mode === 'quiet'
  const endsFocus = quiet && pomodoro.phase === 'focus' && pomodoro.status !== 'idle' && !companion.lightsOut
  const [asking, setAsking] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const sign = useRef<HTMLButtonElement>(null)
  const stay = useRef<HTMLButtonElement>(null)
  useEffect(() => { if (!endsFocus) setAsking(false) }, [endsFocus])
  useEffect(() => {
    if (!asking) return
    stay.current?.focus()
    const onDown = (event: PointerEvent) => { if (!ref.current?.contains(event.target as Node)) setAsking(false) }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { setAsking(false); sign.current?.focus() } }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('pointerdown', onDown); document.removeEventListener('keydown', onKey) }
  }, [asking])
  const flip = () => {
    if (endsFocus) { setAsking((open) => !open); return }
    void onCommand({ type: 'mode.set', mode: quiet ? 'rest' : 'quiet' })
  }
  const title = endsFocus ? '专注中她安静陪着，点开可以提前结束这一段' : quiet ? '安静陪着：暂停主动搭话与语音，点一下恢复' : '常伴：点一下切换为安静陪着'
  return (
    <div className="door room-ui" data-photo-omit ref={ref}>
      <button
        ref={sign}
        type="button"
        className="door-sign"
        data-mode={companion.mode}
        data-quiet={quiet}
        aria-haspopup={endsFocus ? 'dialog' : undefined}
        aria-expanded={endsFocus ? asking : undefined}
        title={title}
        onClick={flip}
      >
        {quiet ? '安静陪着' : '常伴'}
      </button>
      {failed && <span className="notice-mark door-notice" title="没切换过去，稍后再试">！</span>}
      {asking && (
        <div className="door-menu door-confirm" role="dialog" aria-label="提前结束专注？">
          <p>这一段专注还没走完</p>
          <button type="button" onClick={() => { setAsking(false); void onCommand({ type: 'mode.set', mode: 'rest' }) }}>
            提前结束这一段<small>不算完成，接着短休息</small>
          </button>
          <button ref={stay} type="button" onClick={() => { setAsking(false); sign.current?.focus() }}>继续专注</button>
        </div>
      )}
    </div>
  )
}
