import type { AppBridge, ModelFailureView } from '../../../shared'
import { InlineErrorCard } from '../design/InlineErrorCard'
import words from '../voice/failure.zh.json'
import { Notice } from './Notice'
import './work.css'

/**
 * Unified Cherry Studio style failure card under narration messages:
 * Shows plain-language cause + draft/original safety + collapsible scrubbed details via `bridge.readErrorDetail`.
 */
export function FailureDetails({
  failure,
  bridge,
  onDraft,
  onRetry,
}: {
  failure: ModelFailureView
  bridge?: Pick<AppBridge, 'readErrorDetail'>
  onDraft?: () => void
  onRetry?: () => void
}) {
  return (
    <div className="failure-details" aria-label={words.title} data-failure-turn={failure.turnId}>
      {failure.toolsExecuted && <Notice live={false}>{words.tools}</Notice>}
      <InlineErrorCard
        code={failure.code}
        summary={
          failure.httpStatus !== undefined
            ? `上游返回 HTTP ${failure.httpStatus}（已尝试 ${failure.attemptCount} 次），你的原话仍可带回输入框。`
            : `请求未能完成（${failure.code}，已尝试 ${failure.attemptCount} 次），你的原话与本地文件都已保留。`
        }
        bridge={bridge}
        onRetry={onRetry}
        onRestoreDraft={onDraft}
      />
    </div>
  )
}
