import { useState } from 'react'
import type { VisualLabView, VisualLimitation } from '../../../shared'

const missing: Record<VisualLimitation, string> = {
  source: '画面依据待核对', capability: '工作流能力待核对', place: '工作流不支持这个地点',
  framing: '无法保持这个构图', subjects: '无法保留画中所有人物', action: '人物动作或位置不符',
  object: '无法保留物件细节', observer: '无法保持这个视角', reference: '缺少当时的人物参考',
  ambiguous: '人物参考归属不明', permission: '外发范围有变', emotion: '无法传达这份感受',
  relationship: '相遇记录不完整', context: '工作流缺少必要字段', protocol: '请求超出协议限制',
}

/** Fixed reasons from the latest synthetic order. No raw prompt, aliases,
 * private reference, connection or service response reaches this control. */
export function VisualFallback({ lab }: { lab: VisualLabView }) {
  const [dismissed, hide] = useState<string>()
  const row = lab.orders.at(-1)
  if (!lab.enabled || !row?.limitations?.length || row.operationId === dismissed) return null
  return <aside className="visual-fallback" data-photo-omit aria-label="插画未送出">
    <span role="status">{row.limitations.map(key => missing[key]).join('，')}。没有下单，保留原画页。</span>
    <button type="button" className="link-button" onClick={() => hide(row.operationId)}>知道了</button>
  </aside>
}
