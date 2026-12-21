import React, { useEffect, useState } from 'react'

export interface ProofSlipDiffLine {
  kind: 'context' | 'add' | 'del'
  oldLine?: number
  newLine?: number
  code: string
}

export interface ProofSlipData {
  id: string
  kind: 'diff' | 'shell'
  title: string
  statsList: readonly string[]
  filePath?: string
  diffLines?: readonly ProofSlipDiffLine[]
  command?: string
  exitCode?: number
  stdoutTail?: string
}

/**
 * Quadruple-coded read-only Proof Slip Drawer (red-green color-weakness accessible):
 * - Deleted line: light paper grey + 2px dashed left border + `−` + thin strikethrough
 * - Added line: warm paper tint + 3px solid dark ink left border + `+` + high-contrast text
 */
export function ProofSlipDrawer({
  receipt,
  onClose,
}: {
  receipt: ProofSlipData | null
  onClose: () => void
}): React.JSX.Element | null {
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    setCopied(false)
    if (!receipt) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [receipt, onClose])

  if (!receipt) return null

  const copyContent = () => {
    const text = receipt.kind === 'diff'
      ? (receipt.diffLines ?? []).map((l) => `${l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ' '} ${l.code}`).join('\n')
      : (receipt.stdoutTail ?? '')
    void navigator.clipboard?.writeText(text).then(() => setCopied(true))
  }

  return (
    <div
      className="proof-drawer-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <aside className="proof-drawer" role="dialog" aria-modal="true" aria-label={receipt.title}>
        <header className="proof-head">
          <div>
            <span className="proof-kicker">按需只读校样（不写入记忆库）</span>
            <h3>{receipt.title}</h3>
            <div className="proof-stats-pills">
              {receipt.statsList.map((st) => (
                <span key={st}>{st}</span>
              ))}
            </div>
          </div>
          <div className="proof-head-actions">
            <button type="button" className="btn-paper-ghost" onClick={copyContent}>
              {copied ? '✓ 已复制' : '复制内容'}
            </button>
            <button type="button" className="btn-paper-primary" onClick={onClose}>
              合上校样 (Esc)
            </button>
          </div>
        </header>

        {receipt.kind === 'diff' && receipt.diffLines && (
          <>
            <div className="diff-rg-legend" aria-label="红绿色弱友好图例">
              <span className="legend-del">− 删改旧行（虚线灰衬 + 细删除线）</span>
              <span className="legend-add">+ 新增代码（3px 深墨实线 + 暖纸衬）</span>
            </div>
            {receipt.filePath && <code className="proof-filepath">{receipt.filePath}</code>}
            <div className="paper-diff-table" role="table" aria-label="代码校样差异">
              {receipt.diffLines.map((line, idx) => (
                <div key={idx} className="paper-diff-row" data-kind={line.kind} role="row">
                  <span className="diff-ln" role="cell">{line.oldLine ?? ''}</span>
                  <span className="diff-ln" role="cell">{line.newLine ?? ''}</span>
                  <span className="diff-sign" role="cell">
                    {line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ' '}
                  </span>
                  <code className="diff-code" role="cell">{line.code}</code>
                </div>
              ))}
            </div>
          </>
        )}

        {receipt.kind === 'shell' && (
          <div className="proof-shell-box">
            <div className="shell-meta-bar">
              <code>$ {receipt.command}</code>
              <span className="shell-exit-badge" data-failed={receipt.exitCode !== 0}>
                {receipt.exitCode === 0 ? '✓ 退出码 0' : `⚠ 退出码 ${receipt.exitCode}`}
              </span>
            </div>
            <pre className="shell-output-pre">{receipt.stdoutTail}</pre>
          </div>
        )}
      </aside>
    </div>
  )
}
