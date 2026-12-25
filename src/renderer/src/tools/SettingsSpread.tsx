import React, { useEffect, useState } from 'react'
import type { AppBridge, AppSnapshot, AtelierMode } from '../../../shared'
import { sendCommand, type CommandBody } from '../book/command'
import { InlineErrorCard } from '../design/InlineErrorCard'
import { BackupControls } from './BackupControls'
import { CharacterControls } from './CharacterControls'
import { ConversationVersionControls } from './ConversationVersionControls'
import { DiaryControls } from './DiaryControls'
import { DocumentControls } from './DocumentControls'
import { LegacyFlowRecords } from './LegacyFlowRecords'
import { LifeControls } from './LifeControls'
import { MailboxControls } from './MailboxControls'
import { MemoryControls } from './MemoryControls'
import { ModelControls } from './ModelControls'
import { NotificationControls } from './NotificationControls'
import { OpticalControls } from './OpticalControls'
import { ProfileControls } from './ProfileControls'
import { ResourceControls } from './ResourceControls'
import { VoiceControls } from './VoiceControls'
import './settings-spread.css'

type HostSectionId = 'models' | 'profile' | 'rhythm' | 'storage'
type SettingsNavKey = HostSectionId | `ext:${string}`

/**
 * Dual-page Settings Spread (promoted from ui-next):
 * - Left page: clean index + quick extension toggles (`✓ / +`)
 * - Right page: focused single pane (`模型与语音`, `称呼与隐私`, `作息与额度 + 本机画室 Atelier`, `书本与存档`, or enabled extension)
 * - Removes hackathon `booth` clutter and microdollar fields; uses `<InlineErrorCard>` for transparent errors.
 */
export function SettingsSpread({
  snapshot,
  bridge,
  folded = false,
  onBackToChat,
  onOpenPlugins,
}: {
  snapshot: AppSnapshot
  bridge: AppBridge
  folded?: boolean
  onBackToChat?: () => void
  onOpenPlugins?: () => void
}): React.JSX.Element {
  const [activeKey, setActiveKey] = useState<SettingsNavKey>('models')
  const [errorCode, setErrorCode] = useState<string>('')
  const [atelierCapInput, setAtelierCapInput] = useState<number>(snapshot.atelier?.dailyCap ?? 6)

  useEffect(() => {
    if (snapshot.atelier?.dailyCap !== undefined) {
      setAtelierCapInput(snapshot.atelier.dailyCap)
    }
  }, [snapshot.atelier?.dailyCap])

  const dispatchCmd = async (body: CommandBody) => {
    const res = await sendCommand(bridge, snapshot.epoch, body)
    setErrorCode(res.ok ? '' : res.code)
  }

  const chatReady = snapshot.capabilities.find((c) => c.id === 'chat')?.status === 'ready'
  const atelier = snapshot.atelier
  const totalPages = snapshot.worldLive?.bookDayRange.totalDays ?? 1
  const extensions = snapshot.extensions?.items ?? []
  const enabledExtensions = extensions.filter((e) => e.enabledIntent)

  const hostSections: readonly { id: HostSectionId; title: string; badge: string }[] = [
    { id: 'models', title: '模型与语音', badge: chatReady ? '✓ 已连通' : '○ 待配置' },
    { id: 'profile', title: '称呼与隐私', badge: snapshot.privacy.mode === 'isolated' ? '独立脱敏' : '本机保存' },
    { id: 'rhythm', title: '作息与额度', badge: atelier?.connected ? `画室 ${atelier.mode === 'off' ? '关' : '开'}` : '每日重置' },
    { id: 'storage', title: '书本与存档', badge: `${totalPages} 页` },
  ]

  const atelierStatusBadge = !atelier || atelier.status === 'disconnected'
    ? atelier?.source === 'builtin'
      ? { label: '◇ 内置待命（按需唤醒）', state: 'idle' }
      : { label: '○ 未连接', state: 'idle' }
    : atelier.status === 'connecting'
      ? { label: '唤醒中…', state: 'testing' }
      : atelier.status === 'paused_external_escalation'
        ? { label: '⚠ 需确认外发预算', state: 'failed' }
        : atelier.status === 'error'
          ? { label: '⚠ 连接未通过', state: 'failed' }
          : atelier.status === 'ready_external'
            ? { label: '✓ 已连通（外发模式）', state: 'ok' }
            : { label: '✓ 已连通（本机预览）', state: 'ok' }

  const activeExt = activeKey.startsWith('ext:')
    ? enabledExtensions.find((e) => `ext:${e.id}` === activeKey)
    : undefined

  const navPanel = (
    <div className="settings-index-inner">
      <header className="settings-index-head">
        <div>
          <h2>设置</h2>
          <p>日常配好即可安心使用，扩展按启用状态自动收放</p>
        </div>
        {onBackToChat && (
          <button type="button" className="btn-paper-ghost" onClick={onBackToChat}>
            返回对话 ›
          </button>
        )}
      </header>

      <div className="settings-nav-block">
        <span className="settings-nav-kicker">基础设置</span>
        <nav className="settings-nav-list" aria-label="基础设置分区">
          {hostSections.map((sec) => (
            <button
              key={sec.id}
              type="button"
              className="settings-nav-item"
              data-active={activeKey === sec.id}
              onClick={() => setActiveKey(sec.id)}
            >
              <strong>{sec.title}</strong>
              <span className="nav-item-badge">{sec.badge}</span>
            </button>
          ))}
        </nav>
      </div>

      {enabledExtensions.length > 0 && (
        <div className="settings-nav-block">
          <div className="settings-kicker-row">
            <span className="settings-nav-kicker">已启用扩展（{enabledExtensions.length}）</span>
            <small>由 lca.json 声明</small>
          </div>
          <nav className="settings-nav-list" aria-label="已启用扩展配置">
            {enabledExtensions.map((ext) => (
              <button
                key={ext.id}
                type="button"
                className="settings-nav-item"
                data-active={activeKey === `ext:${ext.id}`}
                onClick={() => setActiveKey(`ext:${ext.id}`)}
              >
                <strong>{ext.name}</strong>
                <span className="nav-item-badge">{ext.applied}</span>
              </button>
            ))}
          </nav>
        </div>
      )}

      {extensions.length > 0 && (
        <footer className="settings-ext-quick-toggles">
          <span className="settings-nav-kicker">扩展启停快检</span>
          <div className="quick-toggle-chips">
            {extensions.map((ext) => {
              const on = ext.enabledIntent
              return (
                <button
                  key={ext.id}
                  type="button"
                  className="ext-switch-chip"
                  data-on={on || undefined}
                  onClick={() => {
                    void dispatchCmd({
                      type: on ? 'extension.disable' : 'extension.enable',
                      extensionId: ext.id,
                      expectedRevision: ext.revision,
                      fingerprint: ext.source.fingerprint,
                    })
                    if (on && activeKey === `ext:${ext.id}`) setActiveKey('models')
                  }}
                >
                  <span>{on ? '✓' : '+'}</span>
                  <span>{ext.name}</span>
                </button>
              )
            })}
          </div>
          {onOpenPlugins && (
            <button type="button" className="btn-paper-ghost" onClick={onOpenPlugins}>
              打开完整插件中心 ›
            </button>
          )}
        </footer>
      )}
    </div>
  )

  const detailPanel = (
    <div className="settings-detail-inner">
      {folded && (
        <div className="folded-settings-pills">
          {hostSections.map((sec) => (
            <button key={sec.id} type="button" data-active={activeKey === sec.id} onClick={() => setActiveKey(sec.id)}>
              {sec.title}
            </button>
          ))}
          {onBackToChat && (
            <button type="button" className="back-pill" onClick={onBackToChat}>
              返回对话
            </button>
          )}
        </div>
      )}

      {errorCode && <InlineErrorCard code={errorCode} bridge={bridge} onDismiss={() => setErrorCode('')} />}

      {activeKey === 'models' && (
        <div className="settings-pane-stack">
          <header className="pane-title-bar">
            <h3>模型与语音</h3>
            <span>模型配置由主进程独占管理，保存立即生效</span>
          </header>

          <section className="clean-setting-card">
            <ModelControls bridge={bridge} snapshot={snapshot} />
          </section>

          <section className="clean-setting-card">
            <VoiceControls bridge={bridge} snapshot={snapshot} />
          </section>

          <section className="clean-setting-card">
            <MailboxControls bridge={bridge} snapshot={snapshot} />
          </section>
        </div>
      )}

      {activeKey === 'profile' && (
        <div className="settings-pane-stack">
          <header className="pane-title-bar">
            <h3>称呼与隐私</h3>
            <span>凭据与私人存档仅保存在本机</span>
          </header>

          <section className="clean-setting-card">
            <ProfileControls bridge={bridge} snapshot={snapshot} />
          </section>

          <section className="clean-setting-card">
            <DocumentControls bridge={bridge} snapshot={snapshot} />
          </section>

          {snapshot.notifications && (
            <section className="clean-setting-card">
              <NotificationControls bridge={bridge} snapshot={snapshot} />
            </section>
          )}
        </div>
      )}

      {activeKey === 'rhythm' && (
        <div className="settings-pane-stack">
          <header className="pane-title-bar">
            <h3>作息、额度与本机画室</h3>
            <span>每日 04:00 重置额度（世界自主占比 25%）</span>
          </header>

          {/* Product-grade local Atelier RC1 / V3 connection card */}
          <section className="clean-setting-card" data-settings-card="atelier">
            <div className="setting-card-top">
              <div>
                <span className="slot-label">本机画室连接（LCA-Atelier V3 · visual-snapshot/2）</span>
                <strong className="slot-summary">
                  {atelier?.source === 'builtin'
                    ? `${atelier.workspaceLabel ?? '内置画室 V3'}${atelier.daemonRunning ? ' · 运行中' : ' · 休眠零内存'}`
                    : atelier?.workspaceLabel
                      ? `外部目录：${atelier.workspaceLabel}`
                      : '未选择本机画室目录（离线纸面可完整阅读）'}
                </strong>
              </div>
              <span className="conn-status-pill" data-state={atelierStatusBadge.state}>
                {atelierStatusBadge.label}
              </span>
            </div>

            {atelier?.release && (
              <small>
                协议版本：{atelier.release}（epoch {atelier.targetEpoch ?? 1} · {atelier.targetMode ?? 'local'}）｜ 今日已冲印 {atelier.usedToday} / {atelier.dailyCap} 张
              </small>
            )}
            {atelier && (atelier.connected || atelier.inFlightCount > 0 || atelier.pendingReviewCount > 0 || (atelier.recoveredOrderCount ?? 0) > 0 || (atelier.unreconciledOrderCount ?? 0) > 0) && (
              <small data-atelier-queue-summary>
                队列与恢复：⏳ 在途 {atelier.inFlightCount} 张 ｜ 🎨 待审候选 {atelier.pendingReviewCount} 张
                {(atelier.recoveredOrderCount ?? 0) > 0 ? ` ｜ ✓ 重启已找回 ${atelier.recoveredOrderCount} 单` : ''}
                {(atelier.unreconciledOrderCount ?? 0) > 0 ? ` ｜ ◇ 待对账 ${atelier.unreconciledOrderCount} 单` : ''}
              </small>
            )}

            <div className="compact-inline-row">
              <div className="inline-btn-group">
                {atelier?.builtinAvailable ? (
                  <button
                    type="button"
                    className="btn-paper-primary"
                    data-action="open-builtin-atelier-studio"
                    onClick={() => { void dispatchCmd({ type: 'atelier.studio.open' }) }}
                  >
                    打开内置画室工作台（配 Key / 编排工作流）
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn-paper-primary"
                    onClick={() => { void dispatchCmd({ type: 'atelier.workspace.pick' }) }}
                  >
                    选择本机 Atelier 目录…
                  </button>
                )}
                {atelier?.source === 'external' && atelier?.builtinAvailable && (
                  <button
                    type="button"
                    className="btn-paper-ghost"
                    onClick={() => { void dispatchCmd({ type: 'atelier.workspace.use_builtin' }) }}
                  >
                    切回内置画室
                  </button>
                )}
                {atelier?.connected && !atelier?.builtinAvailable && (
                  <button
                    type="button"
                    className="btn-paper-ghost"
                    onClick={() => { void dispatchCmd({ type: 'atelier.workspace.disconnect' }) }}
                  >
                    断开连接
                  </button>
                )}
              </div>

              <label className="inline-select-label">
                <span>冲印模式</span>
                <select
                  aria-label="画室冲印模式"
                  value={atelier?.mode ?? 'off'}
                  onChange={(e) => {
                    void dispatchCmd({
                      type: 'atelier.mode.set',
                      mode: e.target.value as AtelierMode,
                      dailyCap: atelierCapInput,
                    })
                  }}
                >
                  <option value="off">关闭（仅离线纸面，零后台开销）</option>
                  <option value="manual_stamp">手动点「冲印这一刻」（推荐）</option>
                  <option value="daily_budget_auto">每日限额内自动冲印</option>
                </select>
              </label>

              <label className="inline-select-label">
                <span>每日上限（张）</span>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={atelierCapInput}
                  onChange={(e) => {
                    const next = Math.max(1, Math.min(100, Number(e.target.value) || 6))
                    setAtelierCapInput(next)
                    void dispatchCmd({ type: 'atelier.mode.set', mode: atelier?.mode ?? 'off', dailyCap: next })
                  }}
                />
              </label>
            </div>

            {atelier?.builtinAvailable && (
              <details className="clean-sub-details">
                <summary>高级：改挂外部自定义画室目录</summary>
                <div className="inline-btn-group top-gap">
                  <button
                    type="button"
                    className="btn-paper-ghost"
                    onClick={() => { void dispatchCmd({ type: 'atelier.workspace.pick' }) }}
                  >
                    选择外部 Atelier 目录…
                  </button>
                  {atelier.source === 'external' && (
                    <button
                      type="button"
                      className="btn-paper-primary"
                      onClick={() => { void dispatchCmd({ type: 'atelier.workspace.use_builtin' }) }}
                    >
                      ✓ 恢复使用内置画室
                    </button>
                  )}
                </div>
              </details>
            )}

            {atelier?.status === 'paused_external_escalation' && (
              <div className="atelier-external-gate" role="alert">
                <strong>⚠ 检测到画室从本机模式切换为外发模式（external）</strong>
                <p>在获得你的明确确认前，已暂停所有冲印请求并保留离线纸面。确认允许本次外发预算吗？</p>
                <div className="inline-btn-group">
                  <button
                    type="button"
                    className="btn-paper-primary"
                    onClick={() => { void dispatchCmd({ type: 'atelier.external.confirm', confirm: true }) }}
                  >
                    ✓ 确认允许外发冲印
                  </button>
                  <button
                    type="button"
                    className="btn-paper-ghost"
                    onClick={() => { void dispatchCmd({ type: 'atelier.external.confirm', confirm: false }) }}
                  >
                    保持关闭（留在本地）
                  </button>
                </div>
              </div>
            )}

            {atelier?.lastError && (
              <InlineErrorCard error={atelier.lastError} bridge={bridge} />
            )}
          </section>

          <section className="clean-setting-card">
            <LifeControls bridge={bridge} snapshot={snapshot} />
          </section>

          <section className="clean-setting-card">
            <ResourceControls bridge={bridge} snapshot={snapshot} />
          </section>

          <section className="clean-setting-card">
            <DiaryControls bridge={bridge} snapshot={snapshot} />
            <LegacyFlowRecords bridge={bridge} snapshot={snapshot} />
          </section>
        </div>
      )}

      {activeKey === 'storage' && (
        <div className="settings-pane-stack">
          <header className="pane-title-bar">
            <h3>书本、记忆与存档</h3>
            <span>含完整多分支 world.sqlite 快照，不含任何密钥</span>
          </header>

          <section className="clean-setting-card">
            <MemoryControls bridge={bridge} snapshot={snapshot} />
          </section>

          <section className="clean-setting-card">
            <BackupControls bridge={bridge} snapshot={snapshot} />
          </section>

          <section className="clean-setting-card">
            <CharacterControls bridge={bridge} snapshot={snapshot} />
            <ConversationVersionControls bridge={bridge} snapshot={snapshot} />
          </section>

          <details className="clean-sub-details">
            <summary>高级与开发调试选项</summary>
            <div className="top-gap">
              {snapshot.worldLive && (
                <div className="compact-route-row" data-setting="builtin-resident-seeds">
                  <div>
                    <strong>载入内置常驻角色种子（晴汐）</strong>
                    <small>开局保持纯桃子极简海岸；旧书店或河湾上游走通后，晴汐按自身作息自然出没</small>
                  </div>
                  <label className="paper-toggle">
                    <input
                      type="checkbox"
                      checked={snapshot.worldLive.worldNow.builtinResidentSeedsEnabled !== false}
                      onChange={(e) => {
                        void dispatchCmd({ type: 'world.builtin_seeds.set', enabled: e.target.checked })
                      }}
                    />
                    <span>{snapshot.worldLive.worldNow.builtinResidentSeedsEnabled !== false ? '✓ 已启用' : '○ 已关闭'}</span>
                  </label>
                </div>
              )}
              <OpticalControls bridge={bridge} snapshot={snapshot} />
              {snapshot.runtime && (
                <div className="compact-route-row top-gap">
                  <div>
                    <strong>开发调试沙盒</strong>
                    <small>使用独立假数据与虚拟时钟（不触碰你的正式书册）</small>
                  </div>
                  <label className="paper-toggle">
                    <input
                      type="checkbox"
                      checked={snapshot.runtime.developer.requestedEnabled}
                      onChange={(e) => { void dispatchCmd({ type: 'developer.set', enabled: e.target.checked }) }}
                    />
                    <span>{snapshot.runtime.developer.requestedEnabled ? '已请求开启' : '关闭'}</span>
                  </label>
                  {snapshot.runtime.developer.restartRequired && (
                    <button type="button" className="btn-paper-primary" onClick={() => { void dispatchCmd({ type: 'app.restart' }) }}>
                      重启生效
                    </button>
                  )}
                </div>
              )}
              <div className="compact-route-row top-gap">
                <div>
                  <strong>重新浏览新手指引</strong>
                  <small>仅重置引导标记，不清空任何聊天与世界记录</small>
                </div>
                <button type="button" className="btn-paper-ghost" onClick={() => { void dispatchCmd({ type: 'onboarding.reset' }) }}>
                  重新引导
                </button>
              </div>
            </div>
          </details>
        </div>
      )}

      {activeExt && (
        <div className="settings-pane-stack">
          <header className="pane-title-bar">
            <h3>扩展：{activeExt.name}</h3>
            <span>状态：{activeExt.applied}</span>
          </header>
          <section className="clean-setting-card">
            <p>来源：{activeExt.source.label}（{activeExt.kind}{activeExt.version ? ` v${activeExt.version}` : ''}）</p>
            <div className="inline-btn-group">
              <button
                type="button"
                className="btn-paper-ghost"
                onClick={() => {
                  void dispatchCmd({
                    type: 'extension.disable',
                    extensionId: activeExt.id,
                    expectedRevision: activeExt.revision,
                    fingerprint: activeExt.source.fingerprint,
                  })
                  setActiveKey('models')
                }}
              >
                停用此扩展
              </button>
              {onOpenPlugins && (
                <button type="button" className="btn-paper-primary" onClick={onOpenPlugins}>
                  在插件中心管理 ›
                </button>
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  )

  if (folded) {
    return (
      <section className="page page-right settings-single-folded settings-surface" aria-label="设置" data-settings="user">
        {detailPanel}
      </section>
    )
  }

  return (
    <>
      <section className="page page-left settings-left-page settings-surface" aria-label="设置目录">
        {navPanel}
      </section>
      <section className="page page-right settings-right-page settings-surface" aria-label="设置详情" data-settings="user">
        {detailPanel}
      </section>
    </>
  )
}
