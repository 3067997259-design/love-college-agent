import { useEffect, useRef, useState } from 'react'
import type { AppBridge, AppSnapshot } from '../../../shared'
import type { ArtifactProviderCommand, ArtifactProvidersView, ArtifactTaskState } from '../../../shared/artifact-providers'
import { sendCommand } from '../book/command'

const kinds = { file: '文件', image: '图片', audio: '声音', video: '视频', model: '三维模型' }
const states: Record<ArtifactTaskState['status'], string> = { reserved: '等待发送', submitting: '已开始等待结果', pending: '供应者正在处理', ready: '结果已校验并保存', failed: '未完成', cancelled: '已确认取消', outcome_unknown: '结果尚未确认' }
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
  if (!view) return null
  const send = async (body: ArtifactProviderCommand) => { setPending(true); setError(false); try { const result = await sendCommand(bridge, snapshot.epoch, body); setError(!result.ok) } finally { setPending(false) } }
  const visible = (title: string) => !search.trim() || title.toLowerCase().includes(search.trim().toLowerCase())
  return <section className="artifact-panel" aria-label="生成与文件">
    <h3 className="plugin-section">生成与文件</h3>
    <p className="plugin-meta">每日最多 {view.policy.dailyCalls} 次生成。{view.policy.dailyCalls === 0 ? '当前未开放生成额度。' : '未知结果仍占用额度。'}</p>
    {view.providers.length === 0 && <p className="plugin-meta">还没有可选的供应者；本地交付文件仍可在这里查看。</p>}
    {(Object.keys(kinds) as (keyof typeof kinds)[]).filter(kind => view.providers.some(item => item.declaration.kinds.includes(kind))).map(kind => {
      const selection = view.selections.find(item => item.kind === kind), providers = view.providers.filter(item => item.declaration.kinds.includes(kind))
      const key = (provider: NonNullable<typeof selection>['provider']) => provider ? `${provider.bindingId}:${provider.id}:${provider.version}:${provider.instance.generation}` : ''
      return <label className="artifact-provider" key={kind}>{kinds[kind]}供应者
        <select aria-label={`${kinds[kind]}供应者`} disabled={pending} value={key(selection?.provider ?? null)} onChange={event => void send({ type: 'provider.select', kind, provider: providers.find(item => key(item.binding) === event.target.value)?.binding ?? null, expectedRevision: selection?.revision ?? 0 })}>
          <option value="">不使用</option>
          {providers.map(item => <option key={key(item.binding)} value={key(item.binding)} disabled={!item.available}>{item.declaration.name}{item.available ? '' : '（暂不可用）'}</option>)}
          {selection?.provider && !providers.some(item => key(item.binding) === key(selection.provider)) && <option value={key(selection.provider)} disabled>原选择暂不可用</option>}
        </select>
      </label>
    })}
    {error && <p className="plugin-notice" role="alert">这次操作未获接受，当前状态可能已改变，请查看后重试。</p>}
    {view.tasks.length > 0 && <details className="artifact-tasks"><summary>生成记录（{view.tasks.length}）</summary>
      {view.tasks.map(task => {
        const provider = view.providers.find(item => item.binding.id === task.provider.id && item.binding.bindingId === task.provider.bindingId
          && item.binding.version === task.provider.version)
        const canReconcile = provider?.available && provider.declaration.supportsStatus && !['source-retired', 'superseded'].includes(task.waitEnded)
        return <div className="artifact-task" key={task.id} data-task-status={task.status}>
        <strong>{provider?.declaration.name ?? '历史供应者'} · {states[task.status]}</strong>
        {task.status === 'outcome_unknown' && <p>已停止等待，但上游可能仍在处理。核对只查询这一次任务，不会重新生成。</p>}
        {task.status === 'cancelled' && task.attemptedAtMs !== null && <p>上游确认取消；已占用的额度保留。</p>}
        {['submitting', 'pending'].includes(task.status) && <button type="button" className="btn btn-small btn-ghost" disabled={pending} onClick={() => void send({ type: 'provider.task.cancel', taskId: task.id, expectedRevision: task.revision })}>停止等待</button>}
        {['pending', 'outcome_unknown'].includes(task.status) && <button type="button" className="btn btn-small btn-ghost" disabled={pending || !canReconcile} onClick={() => void send({ type: 'provider.task.reconcile', taskId: task.id, expectedRevision: task.revision })}>核对原任务</button>}
      </div>})}
    </details>}
    {view.artifacts.filter(entry => visible(entry.descriptor.title)).map(entry => <article className="artifact-card" key={entry.descriptor.ref.id} data-artifact-id={entry.descriptor.ref.id}>
      <strong>{entry.descriptor.title}</strong>
      <p className="plugin-meta">{entry.descriptor.usage === 'illustration' ? '表现性插图' : '交付文件'} · {Math.ceil(entry.descriptor.bytes / 1024)} KiB · {entry.hidden ? '已隐藏' : entry.available ? '已校验并保存在本机' : '来源权限已失效'}</p>
      <ArtifactPreview entry={entry} bridge={bridge} />
      {entry.historical ? <p>从私人存档恢复的本地文件，仅供查看。原始内容与身份已保留。</p> : <button type="button" className="btn btn-small btn-ghost" disabled={pending || !entry.viewToken} onClick={() => entry.viewToken && void send({ type: entry.hidden ? 'artifact.show' : 'artifact.hide', viewToken: entry.viewToken })}>{entry.hidden ? '重新显示' : '隐藏文件'}</button>}
    </article>)}
  </section>
}
