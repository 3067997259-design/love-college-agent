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
    <small>{entry.event.origin === 'snapshot' ? '已有记录' : '更新'}{!entry.available ? ' · 当前不可用' : ''}</small>
  </article>
}

export function ExtensionUpdates({ snapshot, bridge }: { snapshot: AppSnapshot; bridge: AppBridge }) {
  const ports = snapshot.extensionPorts
  const [original, setOriginal] = useState<{ key: string; token: string; value: ExtensionOriginalView } | null>(null)
  const [busy, setBusy] = useState(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  if (!ports || !ports.events.length && !ports.originals.length) return null
  const current = original && ports.originals.some(entry => entry.bindingId + ':' + entry.original.id === original.key && entry.viewToken === original.token && entry.available) ? original.value : null
  const open = async (entry: ExtensionPortsView['originals'][number]) => {
    if (!entry.viewToken || !bridge.readExtensionOriginal) return
    setBusy(true)
    try { const value = await bridge.readExtensionOriginal(entry.viewToken); if (alive.current) setOriginal({ key: entry.bindingId + ':' + entry.original.id, token: entry.viewToken, value }) }
    catch { if (alive.current) setOriginal(null) } finally { if (alive.current) setBusy(false) }
  }
  return <section className="extension-updates" aria-label="扩展动态">
    <h2 className="sheet-section">扩展动态</h2>
    {ports.events.map(entry => <EventCard key={entry.bindingId + ':' + entry.event.id + ':' + entry.event.version} entry={entry} bridge={bridge} epoch={snapshot.epoch} />)}
    {ports.originals.length > 0 && <div aria-label="可查看的资料">
      {ports.originals.map(entry => <p key={entry.bindingId + ':' + entry.original.id}>
        <span>{entry.original.title}</span>{' '}
        <button type="button" className="link-button" disabled={busy || !entry.available || !entry.viewToken} onClick={() => { void open(entry) }}>查看原文</button>
      </p>)}
    </div>}
    {current && <section aria-label="资料原文">
      {current.ok ? <><h3>{current.title}</h3><p>仅供你查看；若希望她处理，请在对话中说明。</p><pre className="extension-original">{current.text}</pre>{current.truncated && <p>本次显示前 24,000 字符，全文尚未显示。</p>}</> : <p role="status">这份资料当前无法打开。</p>}
      <button type="button" className="link-button" onClick={() => setOriginal(null)}>收起原文</button>
    </section>}
  </section>
}
