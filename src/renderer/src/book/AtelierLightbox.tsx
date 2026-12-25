import React, { useEffect, useRef, useState } from 'react'
import type { AppBridge, AtelierAssetRead, LightboxOpenPayload } from '../../../shared'
import { Tier0ArtifactGraphic } from './PaperArtifacts'
import { useSafeAtelierImageUrl } from './useSafeAtelierImageUrl'

/**
 * Four-purpose spoiler-free Lightbox (fixes U1 permanently):
 * - `inspect_original`: renders ONLY the exact `pageDay` & `stateRevision` artifact.
 *   NEVER displays future revision tabs or Day 102 spoilers in DOM or alt text.
 *   Optional collapsed `<details>` marginalia appears only when `todayMarginalia` is explicitly provided.
 * - `review_candidate`: fetches verified PNG via `bridge.readAtelierAsset(viewToken)`, shows placement badge,
 *   and provides `adopt / stash / reject` actions.
 * - `receive_gift`: displays in-book gift card (no unauthorized host writes).
 * - `propose_world_detail`: explicitly disabled in v1.
 * Restores focus to the triggering element upon `Esc` or close.
 */
export function AtelierLightbox({
  payload,
  bridge,
  onClose,
  onDecideCandidate,
}: {
  payload: LightboxOpenPayload | null
  bridge?: Pick<AppBridge, 'readAtelierAsset'>
  onClose: () => void
  onDecideCandidate?: (
    slotId: string,
    candidateId: string,
    decision: 'adopt' | 'stash' | 'reject',
    options?: { solidifyDebut?: boolean },
  ) => void
}): React.JSX.Element | null {
  const [zoom, setZoom] = useState<1 | 1.45>(1)
  const [asset, setAsset] = useState<AtelierAssetRead | null>(null)
  const [decisionNote, setDecisionNote] = useState('')
  const [solidifyDebut, setSolidifyDebut] = useState<boolean>(true)
  const prevFocusRef = useRef<HTMLElement | null>(null)
  const closeBtnRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!payload) return
    prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setZoom(1)
    setDecisionNote('')
    setAsset(null)
    if (payload.purpose === 'review_candidate') {
      setSolidifyDebut(payload.candidate.defaultSolidifyDebut ?? true)
    } else {
      setSolidifyDebut(true)
    }
    closeBtnRef.current?.focus()

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      prevFocusRef.current?.focus?.()
    }
  }, [payload, onClose])

  useEffect(() => {
    if (!payload || payload.purpose !== 'review_candidate') return
    if (payload.candidate.mediaUrl) return
    if (!bridge?.readAtelierAsset) return
    let cancelled = false
    void bridge.readAtelierAsset(payload.candidate.viewToken).then((res) => {
      if (!cancelled) setAsset(res)
    }).catch(() => {
      if (!cancelled) setAsset(null)
    })
    return () => { cancelled = true }
  }, [payload, bridge])

  const rawImgUrl = !payload
    ? null
    : payload.purpose === 'review_candidate'
      ? (payload.candidate.mediaUrl ?? asset?.dataUrl ?? null)
      : payload.purpose === 'inspect_original' || payload.purpose === 'receive_gift'
        ? (payload.mediaUrl ?? null)
        : null
  const imgUrl = useSafeAtelierImageUrl(rawImgUrl)

  if (!payload) return null

  const titleByPurpose = {
    inspect_original: `原件细看 · 第 ${payload.purpose === 'inspect_original' ? payload.pageDay : ''} 页`,
    review_candidate: `画室候选审图 · 第 ${payload.purpose === 'review_candidate' ? payload.pageDay : ''} 页`,
    receive_gift: '书内信物与礼物',
    propose_world_detail: '细节提案（首版未开放）',
  }[payload.purpose]

  return (
    <div
      className="atelier-lightbox-backdrop"
      data-lightbox-purpose={payload.purpose}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <section className="atelier-lightbox" role="dialog" aria-modal="true" aria-label={titleByPurpose}>
        <header className="lightbox-head">
          <div>
            <span className="proof-kicker">
              {payload.purpose === 'inspect_original'
                ? '当页原件只读查看（不混入后续版本）'
                : payload.purpose === 'review_candidate'
                  ? '隔离审图台（关闭即释放预览令牌，采用前不影响主画页）'
                  : payload.purpose === 'receive_gift'
                    ? '书内收礼记录'
                    : '受限功能'}
            </span>
            <h3>{titleByPurpose}</h3>
          </div>
          <div className="lightbox-controls">
            {payload.purpose !== 'propose_world_detail' && (
              <button
                type="button"
                className="btn-paper-ghost"
                onClick={() => setZoom((z) => (z === 1 ? 1.45 : 1))}
              >
                {zoom === 1 ? '🔍 放大 145%' : '缩小回 100%'}
              </button>
            )}
            <button ref={closeBtnRef} type="button" className="btn-paper-primary" onClick={onClose}>
              返回书页 (Esc)
            </button>
          </div>
        </header>

        <div className="lightbox-stage">
          <div className="lightbox-canvas-wrap" style={{ transform: `scale(${zoom})` }}>
            {payload.purpose === 'inspect_original' && (
              imgUrl ? (
                <img className="lightbox-photo" src={imgUrl} alt={payload.labelAtPage} draggable={false} />
              ) : (
                <Tier0ArtifactGraphic
                  artifact={{
                    variant: payload.artifactVariant,
                    label: payload.labelAtPage,
                    stateRevision: payload.stateRevision,
                  }}
                />
              )
            )}

            {payload.purpose === 'review_candidate' && (
              imgUrl ? (
                <img
                  className="lightbox-photo"
                  src={imgUrl}
                  alt={`第 ${payload.pageDay} 页画室候选插画`}
                  draggable={false}
                />
              ) : (
                <div className="lightbox-placeholder">
                  <p>正在校验并读取隔离候选画片……</p>
                  <small>回退纸面：{payload.tier0FallbackLabel}</small>
                </div>
              )
            )}

            {payload.purpose === 'receive_gift' && (
              imgUrl ? (
                <img className="lightbox-photo" src={imgUrl} alt={payload.label} draggable={false} />
              ) : (
                <div className="lightbox-placeholder">
                  <strong>{payload.label}</strong>
                  <small>{payload.sourceSummary ?? '来自书内相处记录'}</small>
                </div>
              )
            )}

            {payload.purpose === 'propose_world_detail' && (
              <div className="lightbox-placeholder">
                <p>通过灯箱直接提交世界细节提案在当前版本暂未开放。</p>
                <small>原因码：{payload.reason}</small>
              </div>
            )}
          </div>
        </div>

        <footer className="lightbox-foot">
          {payload.purpose === 'inspect_original' && (
            <>
              <dl className="lightbox-facts">
                <div>
                  <dt>当页记录</dt>
                  <dd>
                    {payload.labelAtPage}（第 {payload.pageDay} 页 · v{payload.stateRevision}）
                  </dd>
                </div>
                {payload.caption && (
                  <div>
                    <dt>外观说明</dt>
                    <dd>{payload.caption}</dd>
                  </div>
                )}
              </dl>
              {payload.todayMarginalia && (
                <details className="lightbox-marginalia">
                  <summary>今天的旁注（折叠，不改写旧页）</summary>
                  <p>
                    后来在第 {payload.todayMarginalia.recognizedDay} 页记作「{payload.todayMarginalia.recognizedLabel}」
                    {payload.todayMarginalia.note ? `：${payload.todayMarginalia.note}` : '。'}
                  </p>
                </details>
              )}
            </>
          )}

          {payload.purpose === 'review_candidate' && (
            <>
              <dl className="lightbox-facts">
                <div>
                  <dt>归属校验</dt>
                  <dd>
                    {payload.candidate.placement === 'historical-late'
                      ? `◇ 历史迟到候选（${payload.candidate.lateReason ?? 'event-advanced'}，保留在历史候选栏）`
                      : '✓ 本页候选（尺寸 ' + payload.candidate.width + '×' + payload.candidate.height + '）'}
                  </dd>
                </div>
                <div>
                  <dt>场景版本</dt>
                  <dd>
                    <code>{payload.candidate.sceneId}</code> · rev {payload.candidate.sceneRevision}
                  </dd>
                </div>
              </dl>
              {payload.candidate.debutCharacters && payload.candidate.debutCharacters.length > 0 && (
                <label className="lightbox-debut-toggle" data-debut-solidify-box>
                  <input
                    type="checkbox"
                    checked={solidifyDebut}
                    onChange={(e) => setSolidifyDebut(e.target.checked)}
                  />
                  <span>
                    <strong>
                      {solidifyDebut ? '✓ ' : '☐ '}
                      同时存为新登场居民（{payload.candidate.debutCharacters.map((d) => d.label).join('、')}）的常驻定妆参考
                    </strong>
                    <small>
                      {payload.candidate.defaultSolidifyDebut === false
                        ? '本图景别偏远景或局部特写，默认不锁定五官参考；若画面正脸清晰可手动勾选。'
                        : '勾选后，后续书页再画到该居民时自动沿用此图的五官与造型。'}
                    </small>
                  </span>
                </label>
              )}
              <div className="lightbox-decision-bar">
                {decisionNote ? (
                  <span className="decision-receipt" role="status">{decisionNote}</span>
                ) : (
                  <>
                    <button
                      type="button"
                      className="btn-paper-primary"
                      onClick={() => {
                        const hasDebut = Boolean(payload.candidate.debutCharacters && payload.candidate.debutCharacters.length > 0)
                        onDecideCandidate?.(
                          payload.slotId,
                          payload.candidate.candidateId,
                          'adopt',
                          hasDebut ? { solidifyDebut } : undefined,
                        )
                        setDecisionNote(
                          hasDebut
                            ? (solidifyDebut ? '✓ 已用作本页插画并保存新居民定妆参考' : '✓ 已仅用作本页插画（未锁定定妆）')
                            : '✓ 已用作本页插画',
                        )
                      }}
                    >
                      ✓ 用作本页插画
                    </button>
                    <button
                      type="button"
                      className="btn-paper-ghost"
                      onClick={() => {
                        onDecideCandidate?.(payload.slotId, payload.candidate.candidateId, 'stash')
                        setDecisionNote('已暂放候选，当前纸面保持不变')
                      }}
                    >
                      暂放
                    </button>
                    <button
                      type="button"
                      className="btn-paper-ghost"
                      onClick={() => {
                        onDecideCandidate?.(payload.slotId, payload.candidate.candidateId, 'reject')
                        setDecisionNote('已退回该候选')
                      }}
                    >
                      退回不采用
                    </button>
                  </>
                )}
              </div>
            </>
          )}

          {payload.purpose === 'receive_gift' && (
            <dl className="lightbox-facts">
              <div>
                <dt>信物名称</dt>
                <dd>{payload.label}（状态：{payload.status}）</dd>
              </div>
              {payload.sourceSummary && (
                <div>
                  <dt>出处</dt>
                  <dd>{payload.sourceSummary}</dd>
                </div>
              )}
            </dl>
          )}
        </footer>
      </section>
    </div>
  )
}
