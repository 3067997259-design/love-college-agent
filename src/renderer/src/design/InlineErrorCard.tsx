import { useState } from 'react'
import type { AppBridge, DiagnosticErrorDetail, PublicError } from '../../../shared'
import './inline-error.css'

const FRIENDLY_REASON: Record<string, string> = {
  'not-configured': '聊天模型尚未配置，你的草稿和原画都还在。',
  'connection-failed': '暂时连不上接口服务，你的草稿和原画都已保留。',
  'upstream-busy': '上游服务当前繁忙，请稍后再试，草稿已保留。',
  'quota-exhausted': '今日可用额度已达上限，草稿与已保存内容未受影响。',
  'permission-denied': '当前操作未获得授权，已安全拦截。',
  'privacy-unavailable': '独立隐私模型暂不可用，已停止本步以避免原文外流。',
  'stale-epoch': '当前页状态或对话对象刚发生变化，请核对后再发，草稿已保留。',
  'invalid-command': '提交参数未能通过校验，请检查输入后再试。',
  'disconnected': '与主进程的连接暂时中断，文字已保留。',
  'unavailable': '服务暂不可用，稍后可重试，已有草稿未丢失。',
}

export interface InlineErrorCardProps {
  error?: PublicError | null
  code?: string
  summary?: string
  bridge?: Pick<AppBridge, 'readErrorDetail'>
  draftPreserved?: boolean
  onRetry?: () => void
  onRestoreDraft?: () => void
  onDismiss?: () => void
}

/**
 * Cherry Studio style transparent inline error bar (red-green color-weakness quadruple-coded):
 * - ⚠ triangle glyph + high-luminance amber/ivory fill + 2px double bronze border + plain text summary
 * - Collapsible scrubbed details via `bridge.readErrorDetail(detailsId)` (zero secrets / zero raw host paths)
 * - One-click copy for troubleshooting
 */
export function InlineErrorCard({
  error,
  code,
  summary,
  bridge,
  draftPreserved = true,
  onRetry,
  onRestoreDraft,
  onDismiss,
}: InlineErrorCardProps): React.JSX.Element | null {
  const effectiveCode = error?.code ?? code
  if (!effectiveCode && !summary) return null

  const [expanded, setExpanded] = useState(false)
  const [loading, setLoading] = useState(false)
  const [detail, setDetail] = useState<DiagnosticErrorDetail | null>(null)
  const [copied, setCopied] = useState(false)

  const headline = summary
    ?? (effectiveCode ? FRIENDLY_REASON[effectiveCode] : undefined)
    ?? `操作未能完成（${effectiveCode ?? 'unknown'}）${draftPreserved ? '，草稿与本地数据已保留。' : '。'}`

  const toggleDetails = async () => {
    const next = !expanded
    setExpanded(next)
    if (next && !detail && error?.detailsId && bridge?.readErrorDetail) {
      setLoading(true)
      try {
        const fetched = await bridge.readErrorDetail(error.detailsId)
        setDetail(fetched)
      } catch {
        setDetail(null)
      } finally {
        setLoading(false)
      }
    }
  }

  const copyDiagnostic = () => {
    const lines = [
      `Summary: ${detail?.summary ?? headline}`,
      `Code: ${detail?.code ?? effectiveCode ?? 'unknown'}`,
      ...(detail?.httpStatus !== undefined ? [`HTTP: ${detail.httpStatus}`] : []),
      ...(detail?.providerCode ? [`ProviderCode: ${detail.providerCode}`] : []),
      ...(detail?.endpointHost ? [`Endpoint: ${detail.endpointHost}`] : []),
      ...(detail?.model ? [`Model: ${detail.model}`] : []),
      ...(detail?.requestId ? [`RequestId: ${detail.requestId}`] : []),
      ...(detail?.rawExcerpt ? [`Excerpt: ${detail.rawExcerpt}`] : []),
    ].join('\n')
    void navigator.clipboard?.writeText(lines).then(() => setCopied(true))
  }

  return (
    <div className="lca-inline-error" role="alert" data-error-code={effectiveCode ?? 'custom'}>
      <div className="lca-inline-error-row">
        <span className="lca-inline-error-glyph" aria-hidden>⚠</span>
        <strong className="lca-inline-error-summary">{headline}</strong>
        <div className="lca-inline-error-actions">
          {onRetry && (
            <button type="button" className="lca-err-btn" onClick={onRetry}>
              重试
            </button>
          )}
          {onRestoreDraft && (
            <button type="button" className="lca-err-btn" onClick={onRestoreDraft}>
              带回输入框
            </button>
          )}
          <button
            type="button"
            className="lca-err-btn lca-err-toggle"
            aria-expanded={expanded}
            onClick={() => { void toggleDetails() }}
          >
            {expanded ? '收起详情 ▴' : '错误详情 ▾'}
          </button>
          {onDismiss && (
            <button type="button" className="lca-err-close" aria-label="关闭提示" onClick={onDismiss}>
              ×
            </button>
          )}
        </div>
      </div>

      {expanded && (
        <div className="lca-inline-error-drawer">
          {loading ? (
            <p className="lca-err-meta">正在读取脱敏诊断回执…</p>
          ) : (
            <>
              <div className="lca-err-meta-bar">
                <span>代码：<code>{detail?.code ?? effectiveCode ?? 'unknown'}</code></span>
                {detail?.httpStatus !== undefined && <span>HTTP <code>{detail.httpStatus}</code></span>}
                {detail?.endpointHost && <span>主机：<code>{detail.endpointHost}</code></span>}
                {detail?.model && <span>模型：<code>{detail.model}</code></span>}
                {detail?.requestId && <span>Request ID：<code>{detail.requestId}</code></span>}
                <button type="button" className="lca-err-copy" onClick={copyDiagnostic}>
                  {copied ? '✓ 已复制排障信息' : '复制排障信息'}
                </button>
              </div>
              {detail?.rawExcerpt && (
                <pre className="lca-err-pre">{detail.rawExcerpt}</pre>
              )}
              <p className="lca-err-safety">
                ✓ {detail?.draftPreserved === false ? '已记录现场状态' : '当前输入草稿与原画均已保留，未发生密钥或本地路径外泄。'}
              </p>
            </>
          )}
        </div>
      )}
    </div>
  )
}
