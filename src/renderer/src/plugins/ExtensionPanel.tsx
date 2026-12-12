import { useEffect, useRef, useState } from 'react'
import type { AppBridge, AppSnapshot, ExtensionOperation } from '../../../shared'
import type { ExtensionError } from '../../../shared/extension-contract'
import { sendCommand, type CommandBody } from '../book/command'
import { SettingsIssue } from '../tools/SettingsIssue'

const actionLabel = { install: '安装', enable: '启用', disable: '停用', remove: '移除', restart: '重启', reconcile: '重新检查' }
const bridgeFailure: Partial<Record<ExtensionError, string>> = { 'integrity-mismatch': '文件与批准时不同', 'scope-mismatch': '存档或角色不匹配', 'unsupported-capability': '缺少所需能力', 'unsupported-version': '版本不兼容', 'dependency-missing': '依赖未就绪', 'dependency-cycle': '依赖关系成环', conflict: '扩展发生冲突', timeout: '等待超时', unavailable: '连接已断开' }
export function operationLabel(operation: ExtensionOperation): string {
  if (operation.outcome === 'unknown') return '结果不明，先刷新看看再操作'
  if (operation.outcome === 'failed') return operation.pendingBuilds?.length ? '构建脚本需要单独批准' : '未完成'
  if (operation.outcome === 'cancelled') return '已取消'
  if (operation.outcome === 'succeeded') return '已完成'
  return { preparing: '准备中', 'awaiting-approval': '等待你批准', running: '进行中', cancelling: '正在取消', reconciling: '正在检查', settled: '等待回执' }[operation.phase]
}

export function ExtensionPanel({ snapshot, bridge, search }: { snapshot: AppSnapshot; bridge: AppBridge; search: string }) {
  const view = snapshot.extensions
  const [pending, setPending] = useState(false), [error, setError] = useState('')
  const refreshed = useRef('')
  const skillBusy = snapshot.skills?.status === 'loading'
  useEffect(() => {
    if (skillBusy || refreshed.current === snapshot.epoch) return
    refreshed.current = snapshot.epoch
    if (view?.status === 'ready') return
    void sendCommand(bridge, snapshot.epoch, { type: 'extension.refresh' }).then((result) => { if (!result.ok) setError(result.code) })
  }, [bridge, snapshot.epoch, skillBusy, view?.status])
  const send = async (body: CommandBody) => {
    setPending(true); setError('')
    const result = await sendCommand(bridge, snapshot.epoch, body)
    setPending(false); if (!result.ok) setError(result.code)
  }
  if (!view) return <p className="plugin-empty">扩展运行时暂不可用。</p>
  const active = view.operations.some((op) => op.outcome === 'pending')
  const uncertain = view.operations.some((op) => op.outcome === 'unknown')
  const busy = pending || active || view.status === 'reconciling' || snapshot.skills?.status === 'loading'
  const items = view.items.filter((item) => !search.trim() || item.name.toLowerCase().includes(search.trim().toLowerCase()))
  const shownOperations = view.operations.filter((op, index) => index >= view.operations.length - 4 || op.outcome === 'unknown' || op.outcome === 'pending').slice().reverse()
  const proposal = view.proposal
  const hasPendingRestart = view.items.some((item) => item.restartReason)
  return <section className="extension-panel" aria-label="DSH 扩展管理">
    <div className="plugin-section-head"><h3 className="plugin-section">DSH 扩展</h3>
      <button type="button" className="btn btn-small btn-ghost" disabled={busy} onClick={() => void send({ type: 'extension.refresh' })}>刷新扩展</button>
      <button type="button" className="btn btn-small btn-ghost" disabled={busy || uncertain} onClick={() => void send({ type: 'extension.restart' })}>重启扩展运行时</button>
      <button type="button" className="btn btn-small btn-ghost" disabled={busy || uncertain} onClick={() => void send({ type: 'extension.pick' })}>添加 DSH 扩展</button>
    </div>
    <p className="plugin-meta">随当前存档记录启用状态 · 新装扩展默认停用，确认后再开启</p>
    {view.status !== 'ready' && <p className="plugin-notice" role="status">{view.status === 'reconciling' ? '正在核对扩展状态……' : view.status === 'failed' ? '暂时没有读到扩展状态，点上方刷新再看。' : '还没连上扩展运行时，点上方刷新看看。'}</p>}
    {hasPendingRestart && <p className="plugin-notice" role="status">开关变动已记下，点「重启扩展运行时」后生效。</p>}
    {proposal && (!view.items.some((item) => item.name === proposal.name && item.installation === 'installed') || view.items.some((item) => item.name === proposal.name && item.bridge && item.source.fingerprint !== proposal.fingerprint && !item.enabledIntent && !item.restartReason && item.applied === 'disabled')) && <div className="plugin-approval" aria-label="待安装扩展">
      <strong>{proposal.name} {proposal.version}</strong><p>{proposal.sourceLabel} · 装入当前存档</p>
      <details className="plugin-details"><summary>来源指纹</summary><code>{proposal.fingerprint}</code></details>
      <button type="button" className="btn btn-small btn-primary" disabled={busy || uncertain} onClick={() => void send({ type: 'extension.install', proposalId: proposal.id, fingerprint: proposal.fingerprint })}>申请安装</button>
    </div>}
    {[false, true].map((protectedGroup) => {
      const rows = items.filter((item) => item.protected === protectedGroup).map((item) => {
        const badgeTone = item.restartReason ? 'pending' : item.applied
        const badgeText = item.protected
          ? (item.applied === 'disabled' && !item.enabledIntent ? '未随本应用启用' : `内置 · ${item.restartReason ? '待重启' : { ready: '运行中', disabled: '未启用', failed: '加载异常', unknown: '待核对' }[item.applied]}`)
          : item.restartReason ? '待重启生效' : { ready: '运行中', disabled: '已停用', failed: '加载异常', unknown: '待核对' }[item.applied]
        return <li className="plugin-row extension-row" key={item.id} data-extension-id={item.id}>
          <details>
            <summary><strong>{item.name}</strong><span className="extension-badge" data-tone={badgeTone}>{badgeText}</span></summary>
            <div className="plugin-config">
              <p className="plugin-meta">{item.version ?? '未标版本'} · {item.source.label.replace('本地 bundle', '本机扩展包')}</p>
              <p className="plugin-meta">{item.protected && !item.enabledIntent && item.applied === 'disabled' ? '运行环境随附的备选组件，当前无需加载。' : `当前设为${item.enabledIntent ? '启用' : '停用'} · 实际${{ ready: '已加载', disabled: '未加载', failed: '加载异常', unknown: '待核对' }[item.applied]}`}</p>
              {item.bridge && <p className="plugin-meta" role="status">{({ inactive: '尚未激活', preparing: '正在核对配置与权限', activating: '正在激活', active: '桥接就绪', paused: '已暂停', stopping: '正在收起', failed: '激活或清理受阻' })[item.bridge.phase]}{item.bridge.stop === 'restart-required' ? `；需重启扩展运行时（涉及 ${item.bridge.affectedSessions} 个会话）` : ''}{item.bridge.error ? `（${bridgeFailure[item.bridge.error] ?? '配置或运行有误'}）` : ''}</p>}
              {!!item.configSchema?.length && item.bridge && <div className="extension-config-box">
                <p className="plugin-meta">所需配置：{item.configSchema.map((field) => `${field.label}${field.required ? '（必填）' : ''}`).join('、')}</p>
                <button type="button" className="btn btn-small btn-ghost" disabled={busy || uncertain || item.enabledIntent || item.bridge.admitsCalls || item.bridge.stop === 'pending' || item.bridge.stop === 'restart-required'} onClick={() => void send({ type: 'extension.binding.configure', instanceId: item.bridge!.instance.instanceId, expectedRevision: item.revision })}>导入配置文件</button>
                <p className="plugin-meta">先停用扩展再更换配置；私密字段只由主进程读取，不在书页展示。</p>
              </div>}
              <details className="plugin-details"><summary>来源指纹</summary><code>{item.source.fingerprint}</code></details>
              {item.protected ? <p className="plugin-meta">随应用内置维护，无需手动开关。</p> : <div className="card-actions">
                <button type="button" className="btn btn-small btn-ghost" disabled={busy || uncertain || view.status !== 'ready'} onClick={() => void send({ type: item.enabledIntent ? 'extension.disable' : 'extension.enable', extensionId: item.id, expectedRevision: item.revision, fingerprint: item.source.fingerprint })}>{item.enabledIntent ? '停用' : '启用'}</button>
                <button type="button" className="btn btn-small btn-ghost" disabled={busy || uncertain || view.status !== 'ready' || item.enabledIntent || item.applied !== 'disabled'} onClick={() => void send({ type: 'extension.remove', extensionId: item.id, expectedRevision: item.revision, fingerprint: item.source.fingerprint })}>移除</button>
                {(item.enabledIntent || item.applied !== 'disabled') && <p className="plugin-meta">停用并重启扩展运行时后，才可移除。</p>}
              </div>}
              <SettingsIssue code={item.error?.code} />
            </div>
          </details>
        </li>
      })
      if (!protectedGroup) return rows.length > 0 ? <ul className="plugin-list" key="installed">{rows}</ul> : <p className="plugin-empty" key="installed-empty">{search ? '没有匹配的已安装扩展。' : '还没有安装外部扩展包。'}</p>
      // 内置组件与未加载的备选组件分组折叠，避免挤占已安装扩展列表。
      const core = items.filter((item) => item.protected && !(item.applied === 'disabled' && !item.enabledIntent)).map((item) => <li className="plugin-row extension-row" key={item.id} data-extension-id={item.id}>
        <details>
          <summary><strong>{item.name}</strong><span className="extension-badge" data-tone={item.applied}>{`内置 · ${item.restartReason ? '待重启' : { ready: '运行中', disabled: '未启用', failed: '加载异常', unknown: '待核对' }[item.applied]}`}</span></summary>
          <div className="plugin-config">
            <p className="plugin-meta">{item.version ?? '未标版本'} · {item.source.label}</p>
            <p className="plugin-meta">随应用内置维护，无需手动开关。</p>
            <details className="plugin-details"><summary>来源指纹</summary><code>{item.source.fingerprint}</code></details>
            <SettingsIssue code={item.error?.code} />
          </div>
        </details>
      </li>)
      const dormant = items.filter((item) => item.protected && item.applied === 'disabled' && !item.enabledIntent).map((item) => <li className="plugin-row extension-row" key={item.id} data-extension-id={item.id}>
        <details>
          <summary><strong>{item.name}</strong><span className="extension-badge" data-tone="disabled">未启用备选</span></summary>
          <div className="plugin-config">
            <p className="plugin-meta">{item.version ?? '未标版本'} · {item.source.label}</p>
            <p className="plugin-meta">运行环境自带的备选组件，当前配置无需加载。</p>
            <details className="plugin-details"><summary>来源指纹</summary><code>{item.source.fingerprint}</code></details>
          </div>
        </details>
      </li>)
      if (core.length + dormant.length === 0) return null
      return <details className="extension-core" key="core"><summary>内置运行组件（{core.length + dormant.length}）</summary>
        <p className="plugin-meta">这些组件随应用一同维护，状态由启动配置决定。</p>
        <ul className="plugin-list">{core}</ul>
        {dormant.length > 0 && <details className="extension-core-disabled"><summary>未加载的备选组件（{dormant.length}）</summary><ul className="plugin-list">{dormant}</ul></details>}
      </details>
    })}
    {!!shownOperations.length && <details className="extension-history" open={active || uncertain || undefined}>
      <summary>最近操作记录（{shownOperations.length}）</summary>
      <ul className="plugin-list">{shownOperations.map((op) => <li className="extension-operation" key={op.id} data-operation={op.id} data-outcome={op.outcome}>
        <p><strong>{actionLabel[op.action]} {op.extensionId ?? '扩展运行时'}</strong> · <span role="status">{operationLabel(op)}</span></p>
        {!!op.pendingBuilds?.length && <p className="plugin-meta">构建脚本：{op.pendingBuilds.join('、')}</p>}
        {op.cancellable && op.outcome === 'pending' && <button type="button" className="btn btn-small btn-ghost" disabled={pending || op.phase === 'cancelling'} onClick={() => void send({ type: 'extension.cancel', operationId: op.id, expectedRevision: op.revision })}>取消操作</button>}
        {op.outcome === 'unknown' && <button type="button" className="btn btn-small btn-primary" disabled={busy} onClick={() => void send({ type: 'extension.reconcile', operationId: op.id, expectedRevision: op.revision })}>重新检查这次操作</button>}
        {op.outcome === 'failed' && !op.pendingBuilds?.length && <SettingsIssue code={op.error?.code} />}
      </li>)}</ul>
      <p className="plugin-meta">取消请求发出后需等当前步骤收尾；已经送达的外部动作不会自动撤回。</p>
    </details>}
    <SettingsIssue code={error} />
  </section>
}
