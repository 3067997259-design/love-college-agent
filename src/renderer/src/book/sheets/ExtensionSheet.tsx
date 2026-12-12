import { useState } from 'react'
import type {
  AppBridge,
  AppSnapshot,
  ExtensionCommandArgs,
  ExtensionCommandView,
  ExtensionGlyph as ExtensionGlyphKind,
  ExtensionSheetSection,
  ExtensionSheetView,
} from '../../../../shared'
import { sendCommand } from '../command'
import { ExtensionDecisionsSection, ExtensionSchedulesSection } from './ExtensionInteractions'
import { ExtensionRecords } from './ExtensionRecords'
import { ExtensionUpdates } from './ExtensionUpdates'

const syncTime = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

export function ExtensionGlyph({ glyph }: { glyph: ExtensionGlyphKind }) {
  return (
    <svg className="extension-glyph" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {glyph === 'bookmark' && <path d="M5.5 3.5h9v13l-4.5-3-4.5 3v-13Z" />}
      {glyph === 'compass' && <><circle cx="10" cy="10" r="6.8" /><path d="m12.8 7.2-1.8 4-4 1.8 1.8-4 4-1.8Z" /></>}
      {glyph === 'seal' && <><circle cx="10" cy="8.5" r="4.5" /><path d="m7.8 12.4-1.3 4.4 3.5-1.8 3.5 1.8-1.3-4.4" /></>}
      {glyph === 'letter' && <><rect x="3.2" y="5" width="13.6" height="10" rx="1.6" /><path d="m4 6 6 4.6L16 6" /></>}
      {glyph === 'leaf' && <><path d="M15.8 4.2C9.5 4.4 5.2 8.2 4.8 14.6c6.4-.4 10.2-4.7 11-10.4Z" /><path d="M4.8 15.2c2.5-2.6 5.6-5.2 9.2-7.2" /></>}
      {glyph === 'star' && <path d="m10 3.4 1.9 4.2 4.6.5-3.4 3.1.9 4.5L10 13.4l-4 2.3.9-4.5-3.4-3.1 4.6-.5L10 3.4Z" />}
      {glyph === 'bell' && <><path d="M10 3.8c-2.7 0-4.3 1.9-4.3 4.6v2.9L4 14h12l-1.7-2.7V8.4c0-2.7-1.6-4.6-4.3-4.6Z" /><path d="M8.3 16a1.9 1.9 0 0 0 3.4 0" /></>}
      {glyph === 'book' && <><path d="M4.5 4.6h7.2A2.2 2.2 0 0 1 13.9 6.8v9H6.7a2.2 2.2 0 0 1-2.2-2.2V4.6Z" /><path d="M4.5 13.6a2.2 2.2 0 0 1 2.2-2.2h7.2" /></>}
    </svg>
  )
}

function CommandItem({ entry, snapshot, bridge }: { entry: ExtensionCommandView; snapshot: AppSnapshot; bridge: AppBridge }) {
  const fields = entry.command.argsSchema ?? []
  const [draft, setDraft] = useState<Record<string, string | boolean>>(() => Object.fromEntries(fields.map(field => [
    field.key,
    field.type === 'boolean' ? false : field.type === 'choice' ? field.options[0] : '',
  ])))
  const [openArgs, setOpenArgs] = useState(false)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState('')

  const buildArgs = (): ExtensionCommandArgs | null => {
    const out: ExtensionCommandArgs = {}
    for (const field of fields) {
      const raw = draft[field.key]
      if (field.type === 'boolean') {
        out[field.key] = Boolean(raw)
        continue
      }
      const text = typeof raw === 'string' ? raw.trim() : ''
      if (!text) {
        if (field.required) { setFeedback(`请先填写「${field.label}」。`); return null }
        continue
      }
      if (field.type === 'integer') {
        const num = Number(text)
        if (!Number.isSafeInteger(num) || num < field.min || num > field.max) {
          setFeedback(`「${field.label}」需在 ${field.min} 到 ${field.max} 之间。`)
          return null
        }
        out[field.key] = num
      } else {
        out[field.key] = text
      }
    }
    return out
  }

  const invoke = async () => {
    if (!entry.viewToken || busy) return
    if (fields.length > 0 && !openArgs) { setOpenArgs(true); return }
    const args = buildArgs()
    if (!args) return
    setBusy(true); setFeedback('')
    const result = await sendCommand(bridge, snapshot.epoch, { type: 'extension.command.invoke', viewToken: entry.viewToken, args })
    setBusy(false)
    if (!result.ok) { setFeedback('这次请求没能送出，请稍后再试。'); return }
    setOpenArgs(false)
  }

  const confirm = async (approve: boolean) => {
    if (!entry.confirmToken || busy) return
    setBusy(true); setFeedback('')
    const result = await sendCommand(bridge, snapshot.epoch, { type: 'extension.command.confirm', confirmToken: entry.confirmToken, approve })
    setBusy(false)
    if (!result.ok) setFeedback('确认没能生效，请核对当前状态。')
  }

  const reconcile = async () => {
    const op = entry.lastOperation
    if (!op || busy) return
    setBusy(true); setFeedback('')
    const result = await sendCommand(bridge, snapshot.epoch, { type: 'extension.command.reconcile', operationId: op.operationId })
    setBusy(false)
    if (!result.ok) setFeedback('暂时无法核对结果，请留意连接状态。')
  }

  const outcome = entry.lastOperation?.outcome
  const outcomeNote = outcome === 'committed' ? `已执行 · ${syncTime.format(entry.lastOperation!.atMs)}`
    : outcome === 'pending' ? '正在执行…'
    : outcome === 'outcome_unknown' ? '结果尚未确认，请先核对原操作，避免重复提交。'
    : outcome === 'rejected' ? '上次请求未获通过。'
    : outcome === 'cancelled' ? '上次操作已取消。'
    : ''

  return (
    <div className="extension-command-item" data-command-id={entry.command.id} data-outcome={outcome ?? 'idle'}>
      <div className="extension-command-bar">
        <button type="button" className="btn btn-ghost btn-small"
          disabled={busy || snapshot.companion.lightsOut || !entry.available || !entry.viewToken || Boolean(entry.confirmToken)}
          onClick={() => { void invoke() }}>
          {entry.command.label}
        </button>
        {outcome && ['pending', 'outcome_unknown'].includes(outcome) && (
          <button type="button" className="link-button" disabled={busy} onClick={() => { void reconcile() }}>核对原操作</button>
        )}
        {outcomeNote && <small className="extension-command-note" role="status">{outcomeNote}</small>}
      </div>

      {openArgs && fields.length > 0 && !entry.confirmToken && (
        <div className="extension-command-form">
          {fields.map(field => (
            <label key={field.key} className="extension-command-field">
              <span>{field.label}{field.required ? ' *' : ''}</span>
              {field.type === 'boolean' ? (
                <input type="checkbox" checked={Boolean(draft[field.key])}
                  onChange={event => setDraft(prev => ({ ...prev, [field.key]: event.target.checked }))} />
              ) : field.type === 'choice' ? (
                <select value={String(draft[field.key] ?? field.options[0])}
                  onChange={event => setDraft(prev => ({ ...prev, [field.key]: event.target.value }))}>
                  {field.options.map(option => <option key={option} value={option}>{option}</option>)}
                </select>
              ) : (
                <input type={field.type === 'integer' ? 'number' : field.secret ? 'password' : 'text'}
                  value={String(draft[field.key] ?? '')}
                  min={field.type === 'integer' ? field.min : undefined}
                  max={field.type === 'integer' ? field.max : undefined}
                  maxLength={field.type === 'string' ? field.maxLength : undefined}
                  onChange={event => setDraft(prev => ({ ...prev, [field.key]: event.target.value }))} />
              )}
            </label>
          ))}
          <div className="card-actions">
            <button type="button" className="btn btn-primary btn-small" disabled={busy} onClick={() => { void invoke() }}>执行</button>
            <button type="button" className="btn btn-ghost btn-small" disabled={busy} onClick={() => setOpenArgs(false)}>收起</button>
          </div>
        </div>
      )}

      {entry.confirmToken && entry.command.confirmPrompt && (
        <div className="extension-command-confirm" role="alertdialog" aria-label={entry.command.label}>
          <p>{entry.command.confirmPrompt}</p>
          <div className="card-actions">
            <button type="button" className="btn btn-primary btn-small" disabled={busy} onClick={() => { void confirm(true) }}>确认执行</button>
            <button type="button" className="btn btn-ghost btn-small" disabled={busy} onClick={() => { void confirm(false) }}>暂不执行</button>
          </div>
        </div>
      )}

      {feedback && <p className="extension-feedback" role="alert">{feedback}</p>}
    </div>
  )
}

function SheetSection({ section, sheet, snapshot, bridge }: {
  section: ExtensionSheetSection
  sheet: ExtensionSheetView
  snapshot: AppSnapshot
  bridge: AppBridge
}) {
  const commands = snapshot.extensionPorts?.commands ?? []
  const resolveCommands = (ids: readonly string[]) => ids
    .map(id => commands.find(item => item.bindingId === sheet.bindingId && item.command.id === id))
    .filter((item): item is ExtensionCommandView => Boolean(item))

  if (section.kind === 'toolbar') {
    const items = resolveCommands(section.commandIds)
    const latestRecord = (snapshot.extensionPorts?.records ?? []).find(entry => entry.bindingId === sheet.bindingId)
    const latestSchedule = (snapshot.extensionPorts?.schedules ?? []).find(entry => entry.bindingId === sheet.bindingId)
    const asOfMs = Math.max(latestRecord?.snapshot.asOfMs ?? 0, latestSchedule?.snapshot.asOfMs ?? 0)
    return (
      <section className="extension-toolbar" aria-label="快捷操作">
        {section.showHealth && (
          <p className="extension-toolbar-health">
            {sheet.available ? '已连接本机服务' : '当前未连接'}
            {asOfMs > 0 ? ` · 最近核对 ${syncTime.format(asOfMs)}` : ' · 尚未同步'}
          </p>
        )}
        <div className="extension-toolbar-actions">
          {items.map(item => <CommandItem key={item.command.id} entry={item} snapshot={snapshot} bridge={bridge} />)}
        </div>
      </section>
    )
  }

  if (section.kind === 'decisions') {
    return <ExtensionDecisionsSection snapshot={snapshot} bridge={bridge} bindingId={sheet.bindingId} heading={section.heading} emptyText={section.emptyText} />
  }

  if (section.kind === 'schedules') {
    return <ExtensionSchedulesSection snapshot={snapshot} bridge={bridge} bindingId={sheet.bindingId} heading={section.heading} states={section.states} emptyText={section.emptyText} />
  }

  if (section.kind === 'records') {
    return <ExtensionRecords snapshot={snapshot} bindingId={sheet.bindingId} collectionId={section.collectionId} heading={section.heading} emptyText={section.emptyText} layout={section.layout} />
  }

  const presenceEntry = (snapshot.extensionPorts?.worldPresence ?? []).find(
    item => item.bindingId === sheet.bindingId && item.presence.worldId === section.worldId,
  )
  const postmark = snapshot.extensionPorts?.deskPostmark?.worldId === section.worldId
    ? snapshot.extensionPorts.deskPostmark
    : null
  const placeName = presenceEntry?.presence.placeLabel ?? undefined
  const worldLabel = presenceEntry?.presence.worldLabel ?? postmark?.worldLabel ?? sheet.declaration.title
  const worldCommands = resolveCommands(section.commandIds)
  return (
    <section className="extension-world-presence" aria-label={worldLabel}>
      <h2 className="sheet-section">{worldLabel}</h2>
      <p className="extension-world-summary">
        {presenceEntry?.presence.summary
          ?? postmark?.summary
          ?? (placeName ? `最近在「${placeName}」留下了足迹。` : '那边风平浪静，暂时没有新的来信。')}
      </p>
      {worldCommands.length > 0 && (
        <div className="extension-toolbar-actions">
          {worldCommands.map(item => <CommandItem key={item.command.id} entry={item} snapshot={snapshot} bridge={bridge} />)}
        </div>
      )}
    </section>
  )
}

export function ExtensionSheet({ snapshot, bridge, sheet }: {
  snapshot: AppSnapshot
  bridge: AppBridge
  sheet: ExtensionSheetView
}) {
  const { declaration } = sheet
  return (
    <section className="page page-right sheet extension-sheet" data-plugin-id={sheet.pluginId} data-sheet-id={declaration.id} aria-label={declaration.tabLabel}>
      <header className="page-head">
        <span className="page-date extension-sheet-head">
          <ExtensionGlyph glyph={declaration.glyph} />
          <span>{declaration.title}</span>
        </span>
        <span className="sheet-lead">{sheet.pluginName}{!sheet.available ? ' · 未连接' : ''}</span>
      </header>
      <div className="sheet-body">
        {declaration.sections.map((section, index) => (
          <SheetSection key={`${section.kind}-${index}`} section={section} sheet={sheet} snapshot={snapshot} bridge={bridge} />
        ))}
        <ExtensionUpdates snapshot={snapshot} bridge={bridge} bindingId={sheet.bindingId} heading="消息与资料原文" />
      </div>
    </section>
  )
}
