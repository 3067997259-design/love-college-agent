import type { AppSnapshot } from '../../../../shared'

const asOf = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const health = {
  ready: '来源已同步',
  partial: '部分来源暂未连通',
  stale: '历史记录，待重新核对',
  failed: '本次读取失败，保留上次记录',
}

/** Metadata only. Original bodies continue through the private user-view IPC. */
export function ExtensionRecords({ snapshot, bindingId, excludeBindingIds, collectionId, heading, emptyText, layout = 'cards' }: {
  snapshot: AppSnapshot
  bindingId?: string
  excludeBindingIds?: ReadonlySet<string>
  collectionId?: string
  heading?: string
  emptyText?: string
  layout?: 'cards' | 'compact-rows'
}) {
  const all = snapshot.extensionPorts?.records ?? []
  const collections = all.filter(entry => (bindingId ? entry.bindingId === bindingId : !excludeBindingIds?.has(entry.bindingId))
    && (!collectionId || entry.snapshot.id === collectionId))
  if (!collections.length) {
    if (!emptyText) return null
    return <section className="extension-records" aria-label={heading ?? '扩展资料记录'}>
      {heading && <h2 className="sheet-section">{heading}</h2>}
      <p className="sheet-empty">{emptyText}</p>
    </section>
  }
  return <section className="extension-records" data-layout={layout} aria-label="扩展资料记录">
    {collections.map(({ bindingId: entryBinding, snapshot: collection, available }) => <section key={entryBinding + ':' + collection.id} data-collection-id={collection.id}>
      <h2 className="sheet-section">{heading ?? collection.title}</h2>
      {entryBinding === 'archive' && <p className="extension-archive-note">来自你恢复的旧墨迹，仅供翻阅，不会写回外部来源。</p>}
      <p className="extension-health-note" role="status">{health[collection.health]} · 记于 {asOf.format(collection.asOfMs)}{!available && entryBinding !== 'archive' ? ' · 当前未连接' : ''}</p>
      {collection.summary && <p className="extension-collection-summary">{collection.summary}</p>}
      {!collection.complete && <p className="extension-record-warning">记录尚未读完，还有后续页；没列在这里不代表没有。</p>}
      {!collection.items.length && <p className="sheet-empty">{collection.complete && collection.health === 'ready' ? (emptyText ?? '眼下没有记录。') : '暂时无法确认是否还有其他记录。'}</p>}
      {collection.items.map(item => <article className="extension-record" key={item.id} data-record-id={item.id} data-version={item.version}>
        <p className="extension-record-category">{item.category} · <span data-tone={item.status.tone}>{item.status.label}</span></p>
        <h3>{item.title}</h3>
        <dl>{item.fields.map((field, index) => <div key={index}><dt>{field.label}</dt><dd>{field.value}</dd></div>)}</dl>
      </article>)}
    </section>)}
  </section>
}
