import type { AppSnapshot } from '../../../../shared'

const asOf = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const health = { ready: '读取时来源可用', partial: '部分来源不可用', stale: '历史记录，等待重新核对', failed: '本次读取失败，保留上次记录' }

/** Metadata only. Original bodies continue through the private user-view IPC. */
export function ExtensionRecords({ snapshot }: { snapshot: AppSnapshot }) {
  const collections = snapshot.extensionPorts?.records ?? []
  if (!collections.length) return null
  return <section className="extension-records" aria-label="扩展资料记录">
    {collections.map(({ bindingId, snapshot: collection, available }) => <section key={bindingId + ':' + collection.id} data-collection-id={collection.id}>
      <h2 className="sheet-section">{collection.title}</h2>
      {bindingId === 'archive' && <p>来自私人存档，仅供阅读；这里的记录不会写回来源。</p>}
      <p role="status">{health[collection.health]} · 数据时刻 {asOf.format(collection.asOfMs)}{!available ? ' · 当前未连接' : ''}</p>
      <p>{collection.summary}</p>
      {!collection.complete && <p className="extension-record-warning">这些记录尚未读完，请继续读取后续页；未显示不代表没有。</p>}
      {!collection.items.length && <p className="sheet-empty">{collection.complete && collection.health === 'ready' ? '本次读取没有记录。' : '当前无法确认是否还有记录。'}</p>}
      {collection.items.map(item => <article className="extension-record" key={item.id} data-record-id={item.id} data-version={item.version}>
        <p className="extension-record-category">{item.category} · <span data-tone={item.status.tone}>{item.status.label}</span></p>
        <h3>{item.title}</h3>
        <dl>{item.fields.map((field, index) => <div key={index}><dt>{field.label}</dt><dd>{field.value}</dd></div>)}</dl>
      </article>)}
    </section>)}
  </section>
}
