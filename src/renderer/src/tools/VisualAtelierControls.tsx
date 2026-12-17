import { useState } from 'react'
import type { AppBridge, AppSnapshot } from '../../../shared'
import type { VisualAtelierCommand, VisualAtelierEventKind } from '../../../shared/visual-atelier'

const STATE_LABELS: Readonly<Record<string, string>> = {
  created: '○ 已建档（未发）',
  reserved: '○ 已预留（未发）',
  needs_confirm: '△ 待重新确认',
  submitting: '◐ 提交中',
  needs_lookup: '▲ 失联待核对（只读找回）',
  queued: '◐ 排队等图',
  running: '◐ 绘制等图',
  observation_paused: '‖ 自动观察已暂停（未判失败）',
  delivered: '◑ 已交付待领图',
  ready: '● 已入册',
  failed: '✕ 终态失败（无图）',
  rejected: '✕ 终态未通过（无图）',
  unknown: '▲ 终态未知（待人工核账）',
  withdrawn: '○ 已撤回',
  scope_rejected: '✕ 作用域不符（未挂当前书）',
}

const LATE_REASON_LABELS: Readonly<Record<string, string>> = {
  'event-advanced': '事件已推进',
  'revision-superseded': '修订已更新',
  'intent-replaced': '意图已替代',
}

const EVENT_BUTTONS: readonly { kind: VisualAtelierEventKind; label: string }[] = [
  { kind: 'empty', label: '空图书馆 (empty)' },
  { kind: 'aisle', label: '书架够书 (aisle)' },
  { kind: 'duo', label: '过道递书 (duo)' },
  { kind: 'after-duo', label: '双人后一幕 (推进槽位)' },
  { kind: 'unrelated', label: '无关小事 (不推进槽位)' },
]

export function VisualAtelierControls({ bridge, snapshot }: { bridge: AppBridge; snapshot: AppSnapshot }) {
  const va = snapshot.visualAtelier
  const [busy, setBusy] = useState(false)
  const [dispatchErr, setDispatchErr] = useState('')
  if (!va) return null

  const run = async (cmd: VisualAtelierCommand) => {
    setBusy(true)
    setDispatchErr('')
    try {
      const ack = await bridge.dispatch({
        ...cmd,
        protocolVersion: 1,
        epoch: snapshot.epoch,
        requestId: crypto.randomUUID(),
      })
      if (ack.status === 'rejected') setDispatchErr(ack.error.code)
    } catch {
      setDispatchErr('connection-failed')
    } finally {
      setBusy(false)
    }
  }

  const caps = va.capabilities
  const statusBadge = !va.rootBound
    ? '○ 未绑定安装根'
    : va.enabled
      ? (va.paused ? '‖ 已启用 · 暂停新单' : '● 已启用 · 本机模式')
      : '○ 总开关已关闭'

  return <section className="visual-atelier-controls" aria-label="本机画室隔离联调" data-visual-atelier>
    <h2>本机画室隔离联调（RC1）</h2>
    <p data-va-status>
      <strong>{statusBadge}</strong>
      {va.rootFingerprintShort ? ` · 根指纹 ${va.rootFingerprintShort}` : ''}
      {va.workspaceShortId ? ` · 工作区 ${va.workspaceShortId}` : ''}
      {` · 分支 ${va.activeBranchId}`}
    </p>

    <div>
      <button type="button" disabled={busy} onClick={() => void run({ type: 'developer.visual04a.pick-root' })}>选择安装根</button>
      <button type="button" disabled={busy || !va.rootBound} onClick={() => void run({ type: 'developer.visual04a.pick-workspace' })}>选择隔离工作区</button>
      {va.workspaceBound && <button type="button" disabled={busy} onClick={() => void run({ type: 'developer.visual04a.clear-workspace' })}>改回默认库</button>}
      {va.rootBound && <button type="button" disabled={busy} onClick={() => void run({ type: 'developer.visual04a.unbind-root' })}>解绑安装根</button>}
      <button type="button" disabled={busy || !va.rootBound} onClick={() => void run({ type: 'developer.visual04a.check-capabilities' })}>检查只读能力</button>
    </div>

    {caps ? (
      <p data-va-capabilities>
        协议 {caps.protocol} · 工作流 {caps.workflow} · 格式 {caps.supportsScene ? 'lca.scene/1 ✓' : '缺少 lca.scene/1 ✕'} ·
        目标 {caps.release}#e{caps.epoch} · 模式 {caps.mode === 'local' ? 'local（本机）' : 'external（已拦截）'} · 工作区 {caps.workspaceShort}
      </p>
    ) : (
      <p>尚未检查能力。原路径仅在系统原生弹窗核对，不进入界面。</p>
    )}

    {va.blockedReason && <p role="status" data-va-blocked>当前阻止：{va.blockedReason}</p>}

    <div>
      {!va.enabled ? (
        <button
          type="button"
          data-va-enable
          disabled={busy || !va.confirmToken || Boolean(va.blockedReason)}
          onClick={() => va.confirmToken && void run({
            type: 'developer.visual04a.set-enabled',
            enabled: true,
            confirmToken: va.confirmToken,
          })}
        >
          确认本机模式并开启
        </button>
      ) : (
        <>
          <button type="button" data-va-disable disabled={busy} onClick={() => void run({ type: 'developer.visual04a.set-enabled', enabled: false })}>
            关闭总开关
          </button>
          <button
            type="button"
            data-va-pause
            disabled={busy}
            onClick={() => void run({ type: 'developer.visual04a.set-paused', paused: !va.paused })}
          >
            {va.paused ? '恢复新单' : '暂停新单'}
          </button>
        </>
      )}
    </div>
    <p>暂停只阻止新单发出，不代表画室已撤销上游任务；已接单仍可只读核对。</p>

    {va.lastError && (
      <div role="alert" data-va-error>
        <p>⚠ {va.lastError.summary}</p>
        <details>
          <summary>展开状态码与原因</summary>
          <code>{va.lastError.code}{va.lastError.http != null ? ` · HTTP ${va.lastError.http}` : ''}</code>
        </details>
      </div>
    )}
    {dispatchErr && <p role="alert">⚠ 指令未受理：{dispatchErr}</p>}

    <h3>受控合成图书馆见闻</h3>
    <div>
      {EVENT_BUTTONS.map(btn => (
        <button
          key={btn.kind}
          type="button"
          data-va-emit={btn.kind}
          disabled={busy}
          onClick={() => void run({ type: 'developer.visual04a.emit-event', event: btn.kind })}
        >
          写入：{btn.label}
        </button>
      ))}
    </div>

    {va.liveSlot && (
      <p data-va-live-slot>
        当前实时槽位：{va.liveSlot.slotId} · {va.liveSlot.eventId} · {va.liveSlot.sceneId} · 修订 r{va.liveSlot.revision} · 代次 g{va.liveSlot.intentGen}（{va.liveSlot.label}）
      </p>
    )}

    {va.events.length > 0 && (
      <div>
        <label>
          已写入见闻
          <select
            data-va-event-select
            value={va.selectedEventKey ?? ''}
            onChange={e => e.target.value && void run({ type: 'developer.visual04a.select-event', eventKey: e.target.value })}
          >
            {va.events.map(ev => (
              <option key={ev.eventKey} value={ev.eventKey}>
                {ev.label} · {ev.sceneId} r{ev.revision}{ev.orderable ? '' : '（只推进）'}
              </option>
            ))}
          </select>
        </label>
      </div>
    )}

    {va.selectedSummary && (
      <div data-va-selected-summary>
        <p>
          待提交摘要：{va.selectedSummary.placeTitle} · {va.selectedSummary.label} ·
          视角 {va.selectedSummary.perspective === 'first_person' ? '第一人称' : '第三人称'} ·
          人物数 {va.selectedSummary.subjectsCount} · 槽位 {va.selectedSummary.slotId} r{va.selectedSummary.revision} g{va.selectedSummary.intentGen}
        </p>
        {va.selectedSummary.reason && <p>{va.selectedSummary.reason}</p>}
        <div>
          <button
            type="button"
            data-va-submit
            disabled={busy || !va.confirmToken || !va.selectedSummary.canSubmit}
            onClick={() => va.confirmToken && void run({
              type: 'developer.visual04a.submit',
              confirmToken: va.confirmToken,
            })}
          >
            确认并提交新单
          </button>
          <button
            type="button"
            data-va-redraw
            disabled={busy || !va.confirmToken || !va.selectedSummary.canSubmit}
            onClick={() => va.confirmToken && void run({
              type: 'developer.visual04a.submit',
              confirmToken: va.confirmToken,
              redraw: true,
            })}
          >
            明确重画（新意图）
          </button>
        </div>
      </div>
    )}

    <label>
      <input
        type="checkbox"
        data-va-drop-duo
        disabled={busy || !va.rootBound}
        checked={va.oneShotDropDuoArmed}
        onChange={e => void run({ type: 'developer.visual04a.arm-drop-duo', armed: e.target.checked })}
      />
      一次性丢执演练：截断下一笔合成 duo 成功回执并暂停自动核对（用后失效）
    </label>

    <h3>订单与核对（能力 {va.counts.capabilities} / 提交 {va.counts.submitAttempts} / 受理 {va.counts.accepted} / 找回 {va.counts.lookup} / 查单 {va.counts.status} / 领图 {va.counts.image}）</h3>
    {va.orders.length === 0 ? (
      <p>尚无本机画室订单。</p>
    ) : (
      <ul data-va-orders>
        {va.orders.map(ord => (
          <li key={ord.orderId} data-va-order-state={ord.state} data-va-order-placement={ord.placement ?? 'none'}>
            <strong>{ord.label}</strong>（{ord.opAliasShort} · r{ord.revision} g{ord.intentGen} · {ord.perspective === 'first_person' ? '第一人称' : '第三人称'}）
            {' · '}<span>{STATE_LABELS[ord.state] ?? ord.state}</span>
            {ord.placement === 'current-candidate' && ' · ★ 当前候选'}
            {ord.placement === 'historical-late' && ` · ◷ 迟到归档（${ord.lateReason ? (LATE_REASON_LABELS[ord.lateReason] ?? ord.lateReason) : '历史'}）`}
            {ord.release ? ` · ${ord.release}` : ''}
            {ord.cause ? ` · [${ord.cause}${ord.httpStatus != null ? ` / HTTP ${ord.httpStatus}` : ''}]` : ''}
            {ord.recordedState === 'delivered' ? ' · 曾交付（原件现缺失）' : ''}
            <div>
              {ord.canReconcile && (
                <button
                  type="button"
                  data-va-reconcile={ord.orderId}
                  disabled={busy}
                  onClick={() => void run({
                    type: 'developer.visual04a.reconcile',
                    orderId: ord.orderId,
                    ...(ord.state === 'unknown' ? { manualUnknown: true } : {}),
                  })}
                >
                  {ord.state === 'unknown' ? '核账后只读查单' : ord.hasRunId ? '只读查单' : '原键只读找回'}
                </button>
              )}
              {ord.canReclaim && (
                <button
                  type="button"
                  data-va-reclaim={ord.orderId}
                  disabled={busy}
                  onClick={() => void run({ type: 'developer.visual04a.reclaim', orderId: ord.orderId })}
                >
                  复领原图
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
    )}
  </section>
}
