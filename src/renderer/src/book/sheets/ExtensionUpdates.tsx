import { useEffect, useRef, useState } from 'react'
import type { AppBridge, AppSnapshot } from '../../../../shared'
import type { ExtensionOriginalView, ExtensionPortsView } from '../../../../shared/extension-ports'
import { sendCommand } from '../command'

function EventCard({ entry, bridge, epoch }: { entry: ExtensionPortsView['events'][number]; bridge: AppBridge; epoch: string }) {
  const ref = useRef<HTMLElement>(null), sent = useRef<string | null>(null)
  useEffect(() => {
    const token = entry.viewToken, element = ref.current
    if (!token || !element || entry.bookStatus === 'presented') return
    // Mounted in a hidden/covered sheet is not proof of presentation. Wait for a visible viewport.
    let inView = false
    const present = () => {
      if (!inView || document.visibilityState !== 'visible' || sent.current === token) return
      sent.current = token; void sendCommand(bridge, epoch, { type: 'extension.event.presented', viewToken: token })
    }
    const observer = new IntersectionObserver(([observed]) => { inView = observed.isIntersecting && observed.intersectionRatio >= 0.5; present() }, { threshold: 0.5 })
    document.addEventListener('visibilitychange', present)
    observer.observe(element); return () => { observer.disconnect(); document.removeEventListener('visibilitychange', present) }
  }, [entry.viewToken, entry.bookStatus, bridge, epoch])
  return <article ref={ref} className="extension-event" data-event-id={entry.event.id}>
    <strong>{entry.event.title}</strong>
    <p>{entry.event.summary}</p>
    <small>{entry.event.origin === 'snapshot' ? '已有记录' : '新动态'}{!entry.available ? ' · 当前未连接' : ''}</small>
  </article>
}

export function ExtensionUpdates({ snapshot, bridge, bindingId, excludeBindingIds, heading = '扩展动态' }: {
  snapshot: AppSnapshot
  bridge: AppBridge
  bindingId?: string
  excludeBindingIds?: ReadonlySet<string>
  heading?: string
}) {
  const ports = snapshot.extensionPorts
  const [original, setOriginal] = useState<{ key: string; token: string; value: ExtensionOriginalView } | null>(null)
  const [busy, setBusy] = useState(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  if (!ports) return null
  const match = (id: string) => (bindingId ? id === bindingId : !excludeBindingIds?.has(id))
  const events = ports.events.filter(entry => match(entry.bindingId))
  const originals = ports.originals.filter(entry => match(entry.bindingId))
  if (!events.length && !originals.length) return null
  const current = original && originals.some(entry => entry.bindingId + ':' + entry.original.id === original.key && entry.viewToken === original.token && entry.available) ? original.value : null
  const open = async (entry: ExtensionPortsView['originals'][number]) => {
    if (!entry.viewToken || !bridge.readExtensionOriginal) return
    setBusy(true)
    try { const value = await bridge.readExtensionOriginal(entry.viewToken); if (alive.current) setOriginal({ key: entry.bindingId + ':' + entry.original.id, token: entry.viewToken, value }) }
    catch { if (alive.current) setOriginal(null) } finally { if (alive.current) setBusy(false) }
  }
  return <section className="extension-updates" aria-label="扩展动态">
    <h2 className="sheet-section">{heading}</h2>
    {events.map(entry => <EventCard key={entry.bindingId + ':' + entry.event.id + ':' + entry.event.version} entry={entry} bridge={bridge} epoch={snapshot.epoch} />)}
    {originals.length > 0 && <ul className="extension-original-list" aria-label="可查看的资料">
      {originals.map(entry => <li key={entry.bindingId + ':' + entry.original.id}>
        <span className="extension-original-title">{entry.original.title}</span>
        <button type="button" className="link-button" disabled={busy || !entry.available || !entry.viewToken} onClick={() => { void open(entry) }}>查看原文</button>
      </li>)}
    </ul>}
    {current && <section className="extension-original-drawer" aria-label="资料原文">
      {current.ok ? <>
        <header className="extension-original-head">
          <div>
            <h3>{current.title}</h3>
            <p className="evidence-meta">仅供你在这页翻阅；要让她参考这份材料，在对话里跟她提一句就好。</p>
          </div>
          <button type="button" className="link-button" onClick={() => setOriginal(null)}>收起原文</button>
        </header>
        <blockquote className="evidence extension-evidence">
          <div className="evidence-body">{current.text}</div>
        </blockquote>
        {current.truncated && <p className="evidence-meta">当前展示前 24,000 字，后续段落已省略。</p>}
      </> : <div className="extension-original-head">
        <p role="status">这份资料暂时打不开。</p>
        <button type="button" className="link-button" onClick={() => setOriginal(null)}>收起原文</button>
      </div>}
    </section>}
  </section>
}
