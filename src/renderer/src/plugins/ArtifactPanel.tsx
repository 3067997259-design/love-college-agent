import { useEffect, useRef, useState } from 'react'
import type { AppBridge, AppSnapshot } from '../../../shared'
import type { ArtifactProviderCommand, ArtifactProvidersView, ArtifactTaskState } from '../../../shared/artifact-providers'
import { sendCommand } from '../book/command'

const kinds = { file: '文件', image: '图片', audio: '声音', video: '视频', model: '三维模型' }
const states: Record<ArtifactTaskState['status'], string> = { reserved: '等待发出', submitting: '正在提交', pending: '正在生成', ready: '已保存在本机', failed: '未完成', cancelled: '已取消', outcome_unknown: '结果待核对' }
type Artifact = ArtifactProvidersView['artifacts'][number]

function ArtifactPreview({ entry, bridge }: { entry: Artifact; bridge: AppBridge }) {
  const [opened, setOpened] = useState(false), [text, setText] = useState<{ value: string; truncated: boolean } | null>(null), [url, setUrl] = useState<string | null>(null), [error, setError] = useState(false)
  const token = entry.available && !entry.hidden ? entry.viewToken : null
  const access = !!token, latestToken = useRef(token)
  useEffect(() => { latestToken.current = token }, [token])
  useEffect(() => {
    let cancelled = false, objectUrl: string | null = null
    setText(null); setUrl(null); setError(false)
    if (opened && access && bridge.readArtifact) void (async () => {
      try {
        const bytes = new Uint8Array(entry.descriptor.bytes)
        for (let offset = 0; offset < bytes.length;) {
          const currentToken = latestToken.current
          if (!currentToken) throw new Error('unavailable')
          const reply = await bridge.readArtifact!(currentToken, offset)
          if (cancelled) return
          if (!reply.ok || reply.ref.id !== entry.descriptor.ref.id || reply.ref.sha256 !== entry.descriptor.ref.sha256 || reply.offset !== offset || reply.totalBytes !== bytes.length || reply.mime !== entry.descriptor.mime) throw new Error('unavailable')
          const chunk = Uint8Array.from(atob(reply.base64), char => char.charCodeAt(0))
          if (!chunk.length || chunk.length > 1048576 || offset + chunk.length > bytes.length) throw new Error('invalid')
          bytes.set(chunk, offset); offset += chunk.length
        }
        const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(value => value.toString(16).padStart(2, '0')).join('')
        if (cancelled) return
        if (digest !== entry.descriptor.ref.sha256) throw new Error('integrity')
        if (entry.descriptor.mime === 'image/png') { objectUrl = URL.createObjectURL(new Blob([bytes], { type: 'image/png' })); setUrl(objectUrl) }
        else { const full = new TextDecoder('utf-8', { fatal: true }).decode(bytes); setText({ value: full.slice(0, 24000), truncated: full.length > 24000 }) }
      } catch { if (!cancelled) setError(true) }
    })()
    return () => { cancelled = true; if (objectUrl) URL.revokeObjectURL(objectUrl) }
  }, [opened, access, entry.descriptor.bytes, entry.descriptor.ref.id, entry.descriptor.ref.sha256, entry.descriptor.mime, bridge])
  return <div className="artifact-preview">
    <button type="button" className="btn btn-small btn-ghost" disabled={!token || !bridge.readArtifact} aria-expanded={opened && !!token} onClick={() => setOpened(value => !value)}>{opened ? '收起预览' : '查看文件'}</button>
    {opened && token && <>{error ? <p role="status">文件暂时无法读取，请重新打开检查。</p> : text !== null ? <><pre>{text.value}</pre>{text.truncated && <p className="plugin-meta">预览显示前 24000 字；完整文件仍保存在本机。</p>}</> : url ? <img src={url} alt={entry.descriptor.title} /> : <p role="status">正在校验文件……</p>}</>}
  </div>
}

export function ArtifactPanel({ snapshot, bridge, search }: { snapshot: AppSnapshot; bridge: AppBridge; search: string }) {
  const view = snapshot.artifactProviders, [pending, setPending] = useState(false), [error, setError] = useState(false)
  if (!view || (view.providers.length === 0 && view.tasks.length === 0 && view.artifacts.length === 0)) return null
  const send = async (body: ArtifactProviderCommand) => { setPending(true); setError(false); try { const result = await sendCommand(bridge, snapshot.epoch, body); setError(!result.ok) } finally { setPending(false) } }
  const visible = (title: string) => !search.trim() || title.toLowerCase().includes(search.trim().toLowerCase())
  const shownArtifacts = view.artifacts.filter(entry => visible(entry.descriptor.title))
  return <section className="artifact-panel" aria-label="生成与文件">
    <div className="plugin-section-head">
      <h3 className="plugin-section">生成与文件</h3>
      <span className="plugin-meta">{view.policy.dailyCalls === 0 ? '未开放外部生成 · 本地文件可随时翻看' : `今日可用 ${view.policy.dailyCalls} 次`}</span>
    </div>
    {view.providers.length > 0 && <div className="artifact-providers-grid">
      {(Object.keys(kinds) as (keyof typeof kinds)[]).filter(kind => view.providers.some(item => item.declaration.kinds.includes(kind))).map(kind => {
        const selection = view.selections.find(item => item.kind === kind), providers = view.providers.filter(item => item.declaration.kinds.includes(kind))
        const key = (provider: NonNullable<typeof selection>['provider']) => provider ? `${provider.bindingId}:${provider.id}:${provider.version}:${provider.instance.generation}` : ''
        return <label className="artifact-provider" key={kind}><span>{kinds[kind]}服务</span>
          <select aria-label={`${kinds[kind]}供应者`} disabled={pending} value={key(selection?.provider ?? null)} onChange={event => void send({ type: 'provider.select', kind, provider: providers.find(item => key(item.binding) === event.target.value)?.binding ?? null, expectedRevision: selection?.revision ?? 0 })}>
            <option value="">不使用</option>
            {providers.map(item => <option key={key(item.binding)} value={key(item.binding)} disabled={!item.available}>{item.declaration.name}{item.available ? '' : '（暂不可用）'}</option>)}
            {selection?.provider && !providers.some(item => key(item.binding) === key(selection.provider)) && <option value={key(selection.provider)} disabled>原选择暂不可用</option>}
          </select>
        </label>
      })}
    </div>}
    {error && <p className="plugin-notice" role="alert">刚才的选择没能生效，刷新状态后再试一次。</p>}
    {view.tasks.length > 0 && <details className="artifact-tasks"><summary>生成记录（{view.tasks.length}）</summary>
      {view.tasks.map(task => {
        const provider = view.providers.find(item => item.binding.id === task.provider.id && item.binding.bindingId === task.provider.bindingId
          && item.binding.version === task.provider.version)
        const canReconcile = provider?.available && provider.declaration.supportsStatus && !['source-retired', 'superseded'].includes(task.waitEnded)
        return <div className="artifact-task" key={task.id} data-task-status={task.status}>
        <div className="artifact-card-head"><strong>{provider?.declaration.name ?? '早先的服务'}</strong><span className="extension-badge" data-tone={task.status === 'ready' ? 'ready' : task.status === 'outcome_unknown' ? 'unknown' : 'disabled'}>{states[task.status]}</span></div>
        {task.status === 'outcome_unknown' && <p>等待已中止，远端可能仍在处理。点下方核对只查询原任务，不会重复发起生成。</p>}
        {task.status === 'cancelled' && task.attemptedAtMs !== null && <p>已确认取消；本次发出的请求仍计入今日次数。</p>}
        <div className="card-actions">
          {['submitting', 'pending'].includes(task.status) && <button type="button" className="btn btn-small btn-ghost" disabled={pending} onClick={() => void send({ type: 'provider.task.cancel', taskId: task.id, expectedRevision: task.revision })}>停止等待</button>}
          {['pending', 'outcome_unknown'].includes(task.status) && <button type="button" className="btn btn-small btn-ghost" disabled={pending || !canReconcile} onClick={() => void send({ type: 'provider.task.reconcile', taskId: task.id, expectedRevision: task.revision })}>核对原任务</button>}
        </div>
      </div>})}
    </details>}
    {shownArtifacts.map(entry => <article className="artifact-card" key={entry.descriptor.ref.id} data-artifact-id={entry.descriptor.ref.id}>
      <div className="artifact-card-head">
        <strong>{entry.descriptor.title}</strong>
        <span className="plugin-meta">{entry.descriptor.usage === 'illustration' ? '随笔插图' : '整理文件'} · {Math.ceil(entry.descriptor.bytes / 1024)} KiB · {entry.hidden ? '已收起' : entry.available ? '保存在本机' : '原来源已停用'}</span>
      </div>
      <div className="artifact-card-actions">
        <ArtifactPreview entry={entry} bridge={bridge} />
        {entry.historical ? <p className="plugin-meta">从旧存档找回的本地文件，仅供翻看。</p> : <button type="button" className="btn btn-small btn-ghost" disabled={pending || !entry.viewToken} onClick={() => entry.viewToken && void send({ type: entry.hidden ? 'artifact.show' : 'artifact.hide', viewToken: entry.viewToken })}>{entry.hidden ? '重新显示' : '隐藏文件'}</button>}
      </div>
    </article>)}
  </section>
}
