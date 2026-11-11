import { useEffect, useRef, useState } from 'react'
import type { AppBridge, AppSnapshot } from '../../../../shared'
import { sendCommand, type CommandBody } from '../command'
import { formatClock } from '../format'
import { dateLabel, sourceText } from '../life/text'
import { SettingsIssue } from '../../tools/SettingsIssue'
import { QuillArt } from './QuillArt'
import './quill.css'

/**
 * 她的第一件礼物——夹在书脊上端笔扣里的羽毛笔（短片第 12–18 镜）：
 * 平时安静插在书脊顶端，绝不遮挡书页正文；当 WashRoom 执笔作画或晕染恢复时自动收起，书里始终只有这一支笔。
 * 点开羽毛笔会展开一张手写「信物墨迹签」：看它源自哪段共同经历、此刻攒下了多少记忆与日记，
 * 并可点「记下此刻」落墨封存（导出 .lca-save），或「从旧墨迹找回」重现当时的书页。
 */
export function QuillDock({
  snapshot,
  bridge,
  onSettings = false,
}: {
  snapshot: AppSnapshot
  bridge: AppBridge
  onSettings?: boolean
}) {
  const { quill, backup } = snapshot
  const [open, setOpen] = useState(false)
  const [inkPulse, setInkPulse] = useState(0)
  const [cmdError, setCmdError] = useState('')
  const rootRef = useRef<HTMLDivElement>(null)
  const importFromSlip = useRef(false)

  const memoryCount = (snapshot.memory?.items.length ?? 0) + (snapshot.memory?.facts?.length ?? 0)
  const unlockedDiaries = snapshot.diary?.entries.filter((entry) => entry.unlocked).length ?? 0
  const freshBaseline = useRef({ epoch: snapshot.epoch, total: memoryCount + unlockedDiaries })
  if (freshBaseline.current.epoch !== snapshot.epoch) {
    freshBaseline.current = { epoch: snapshot.epoch, total: memoryCount + unlockedDiaries }
  }
  const hasFreshInk = memoryCount + unlockedDiaries > freshBaseline.current.total

  useEffect(() => {
    if (onSettings) {
      setOpen(false)
      importFromSlip.current = false
    }
  }, [onSettings])

  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  if (quill?.state !== 'given') return null

  const status = backup?.status ?? 'idle'
  const busy = status === 'exporting' || status === 'validating' || status === 'restoring'
  const origin = sourceText(snapshot, quill.sourceMemoryId)
  const givenDate = dateLabel(quill.givenAtMs ?? quill.createdAtMs)
  const messageCount = snapshot.messages.filter((msg) => msg.role === 'user' || msg.role === 'assistant').length

  const dispatch = async (body: CommandBody) => {
    setCmdError('')
    const result = await sendCommand(bridge, snapshot.epoch, body)
    if (!result.ok) setCmdError(result.code)
    return result
  }

  const handleExport = () => {
    freshBaseline.current = { epoch: snapshot.epoch, total: memoryCount + unlockedDiaries }
    setInkPulse((n) => n + 1)
    void dispatch({ type: 'backup.export' })
  }

  const handleImport = () => {
    importFromSlip.current = true
    void dispatch({ type: 'backup.import' })
  }

  const statusNote = status === 'exporting' ? '笔尖正在落墨封存……'
    : status === 'validating' ? '正在核对那份旧墨迹……'
      : status === 'restoring' ? '墨色正在书页上重新晕开……'
        : status === 'exported' && backup?.exportedAtMs ? `上次封存 · ${formatClock(backup.exportedAtMs)}`
          : status === 'failed' && backup?.error && backup.error.code !== 'restore-failed' ? '刚才没能写进存档，可以再试一次'
            : ''

  const showSlip = open || (!onSettings && importFromSlip.current && status === 'awaiting-confirmation')

  return (
    <div
      ref={rootRef}
      className="quill-dock"
      data-status={status}
      data-open={showSlip}
      data-fresh={hasFreshInk && !showSlip}
    >
      {/* 书脊顶端的深藏青布面小笔扣 */}
      <span className="quill-clasp" aria-hidden />

      <button
        type="button"
        className="quill-button"
        aria-label="羽毛笔 · 导出存档"
        aria-expanded={showSlip}
        title="她的羽毛笔：点开信物墨迹签（封存此刻或找回旧存档）"
        disabled={busy}
        onClick={() => setOpen((prev) => !prev)}
      >
        <QuillArt className="quill-svg" />
      </button>

      {!showSlip && (
        <span className="quill-tag" aria-hidden>
          {busy ? '正在落墨…' : hasFreshInk ? '有新的记忆可记下' : '她的羽毛笔 · 信物与存档'}
        </span>
      )}

      {!showSlip && statusNote && status !== 'exported' && (
        <span className="quill-note" data-failed={status === 'failed'}>
          {status === 'failed' && <span className="notice-mark" title={backup?.error?.detailsId ? `诊断编号 ${backup.error.detailsId}` : undefined}>！</span>}
          {statusNote}
        </span>
      )}

      {showSlip && (
        <section className="quill-slip" role="region" aria-label="羽毛笔信物签">
          {inkPulse > 0 && <span key={inkPulse} className="quill-ink-bloom" aria-hidden />}

          <header className="quill-slip-head">
            <div>
              <strong className="quill-slip-title">她的羽毛笔</strong>
              <span className="quill-slip-date">{givenDate}送你的信物</span>
            </div>
            <button type="button" className="quill-slip-close" aria-label="合上信物签" onClick={() => setOpen(false)}>×</button>
          </header>

          <blockquote className="quill-slip-origin">
            {origin
              ? `「${origin}」——她记得那一次，把这支蘸着桃色墨的笔夹进了书缝。`
              : '你们一起走过第一段专注与休息后，她把这支蘸着桃色墨的笔夹进了书缝。'}
          </blockquote>

          <p className="quill-slip-ledger">
            此刻书里记着 {memoryCount} 段记忆、{unlockedDiaries} 篇日记，今天聊了 {messageCount} 句。
            {backup?.exportedAtMs ? ` 上次封存在 ${formatClock(backup.exportedAtMs)}。` : ''}
          </p>

          {statusNote && status !== 'exported' && (
            <p className="quill-slip-status" role="status" data-failed={status === 'failed'}>{statusNote}</p>
          )}

          {!onSettings && status === 'awaiting-confirmation' && backup?.incoming ? (
            <div className="quill-slip-confirm" role="alertdialog" aria-label="恢复私人存档确认">
              <p className="quill-slip-confirm-summary">
                {backup.incoming.source === 'fake' ? '开发存档' : '旧墨迹存档'} · {backup.incoming.pageCount} 页 · {backup.incoming.messageCount} 条对话 · {backup.incoming.memoryCount} 条记忆 · {backup.incoming.deliveryCount} 件交付
              </p>
              <p className="quill-slip-confirm-note">确认后会先自动备份现在的书页，再用这份墨迹重新晕染并重启。</p>
              <div className="card-actions">
                <button type="button" className="btn btn-primary btn-small" onClick={() => {
                  if (backup.restoreId) void dispatch({ type: 'backup.restore', restoreId: backup.restoreId })
                }}>备份当前数据并恢复</button>
                <button type="button" className="btn btn-ghost btn-small" onClick={() => {
                  importFromSlip.current = false
                  void dispatch({ type: 'backup.cancel' })
                }}>取消恢复</button>
              </div>
            </div>
          ) : (
            <div className="quill-slip-actions">
              <button type="button" className="btn btn-primary btn-small" disabled={busy} onClick={handleExport}>
                记下此刻
              </button>
              <button type="button" className="btn btn-ghost btn-small" disabled={busy} onClick={handleImport}>
                从旧墨迹找回…
              </button>
            </div>
          )}

          <SettingsIssue code={cmdError || (status === 'failed' ? backup?.error?.code : undefined)} />
        </section>
      )}
    </div>
  )
}
