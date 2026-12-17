import { z } from 'zod'
import { extensionDigest } from '../../dsh/lca-bridge/v2-files.js'
import { cleanPlatePng } from '../../src/main/world/illustration-image'
import { digest } from '../../src/main/life/ledger'
import { renderBody, locatorSchema } from '../../src/main/world/atelier/protocol'
import { emptyStudy, libraryEvidence, libraryPlan, libraryWorkflow, qingxi, visitor } from './visual-scenes'

export function rehearsalKit() {
  const cases = [
    ['coast-a', '海岸 · 首次受理', emptyStudy('coast-empty'), '无人、海面与沙滩。记录首次受理的发布号和原件摘要。'],
    ['coast-b', '海岸 · 更换发布版', emptyStudy('coast-empty'), '同样的请求。先复领旧单，再决定是否批准新单。记录新发布号。'],
    ['paper', '书签 · 第 13 天', emptyStudy('bookmark-study'), '浅灰色，单孔，平整。完整入镜，在书的右侧，木桌可见。'],
    ['mirror', '书签 · 左右对照', emptyStudy('bookmark-study', 'mirror'), '只改变相对位置。检查纸签位于书的左侧，孔、颜色和轮廓不变。'],
    ['crease', '书签 · 第 64 天', emptyStudy('bookmark-study', 'folded'), '仍在右侧。检查右下角折痕，再翻回第 13 天复查原图。'],
    ['meeting', '桃子看晴汐', libraryPlan(), '画中只有踮脚够书的晴汐。第二次相遇，迟疑属于桃子。'],
    ['reverse', '晴汐看桃子', libraryPlan(undefined, qingxi), '画中改为过道里抱着书的桃子。不可沿用晴汐的参考或桃子的迟疑。'],
  ] as const
  const cards = cases.map(([id, title, plan, observation]) => {
    if (plan.kind !== 'ready' || plan.protocol !== '2.1.0-model.1' ||
      plan.body !== renderBody(JSON.parse(plan.body), plan.protocol) ||
      /[a-f0-9]{64}|person:|PRIVATE_ONLY|event_id|scene_revision|context_ref|file:|https?:/i.test(plan.body)) {
      throw Error('INVALID_OFFLINE_CASE')
    }
    return { id, title, observation, sceneHash: plan.compiled.sceneHash, workflowHash: plan.workflowHash,
      payload: JSON.parse(plan.body) as { request: string; context: Record<string, string | number> },
      bodyHash: plan.intentHash, bytes: Buffer.byteLength(plan.body) }
  })
  const multi = libraryEvidence()
  multi.source.views[0].visible.push(visitor)
  const labels = libraryWorkflow()
  labels.references[2].alias = '晴汐'
  const unbound = libraryWorkflow()
  unbound.references.length = 0
  const negative = [
    ['two-subjects', '多人同框', libraryPlan(multi), 'subjects'],
    ['same-alias', '同名参考', libraryPlan(undefined, 'taozi', labels), 'ambiguous'],
    ['no-reference', '缺少参考', libraryPlan(undefined, qingxi, unbound), 'reference'],
  ] as const
  const blocked = negative.map(([id, title, plan, reason]) => {
    if (plan.kind !== 'unsupported' || !plan.limitations.includes(reason) || 'body' in plan) throw Error('UNSAFE_OFFLINE_CASE')
    return { id, title, reason, sceneHash: plan.compiled.sceneHash }
  })
  return { version: 'lca.v04/1', protocol: '2.1.0-model.1', offlineOnly: true,
    providerPermission: false, cards, blocked, kitHash: extensionDigest([cards, blocked]) }
}
export type RehearsalKit = ReturnType<typeof rehearsalKit>

// Deliberately no client, service address, uploader, environment access or retry.
// Match the independent M2 CLI's saved order, acceptance, --status and --id output.
// The idempotency key and any path/error fields are not returned or dereferenced.
const key = z.string().regex(/^[A-Za-z0-9._:-]{1,96}$/)
const hash = z.string().regex(/^[a-f0-9]{64}$/)
const release = locatorSchema.shape.release
const count = z.number().int().nonnegative().max(1_000_000)
const review = z.strictObject({
  version: z.literal('lca.v04-review/1'), kitHash: hash, caseId: z.string().regex(/^[a-z-]{1,24}$/),
  expectedRelease: release, expectedBodyHash: hash, expectedKeyHash: hash,
  maxActions: count, reportedActions: count.nullable(), // from author, never inferred from a public order
})
const saved = z.strictObject({ key, body: z.unknown() })
const state = z.enum(['queued', 'running', 'unknown', 'failed', 'rejected', 'delivered'])
const accepted = locatorSchema.extend({ key, state, http: z.union([z.literal(200), z.literal(202)]) })
const status = locatorSchema.extend({ ok: z.boolean(), http: z.literal(200), state,
  ready: z.boolean().optional(), recordedState: z.literal('delivered').optional(),
}).strip()
const delivery = locatorSchema.extend({ ok: z.literal(true), http: z.literal(200), state: z.literal('delivered'),
  width: z.number().int().min(1).max(3200), height: z.number().int().min(1).max(3200), sha256: hash }).strip()
export interface ReviewFiles {
  expected: unknown; order: unknown; acceptance?: unknown; status?: unknown; delivery?: unknown
  picture(): Buffer
}
const match = (left: { id: string; release: string }, right: { id: string; release: string }) =>
  left.id === right.id && left.release === right.release
const stop = (code: string) => ({ code, submit: false, mayAdopt: false, cost: null })
export function inspectRehearsal(files: ReviewFiles, kit = rehearsalKit()) {
  try {
    const expected = review.safeParse(files.expected)
    if (!expected.success || expected.data.kitHash !== kit.kitHash) return stop('plan')
    const goal = expected.data
    const card = kit.cards.find(row => row.id === goal.caseId)
    if (!card || card.bodyHash !== goal.expectedBodyHash) return stop('plan')
    const order = saved.safeParse(files.order)
    if (!order.success || digest(order.data.key) !== goal.expectedKeyHash ||
      digest(renderBody(order.data.body, '2.1.0-model.1')) !== card.bodyHash) return stop('order')
    if (files.acceptance === undefined) return stop('no-receipt')
    const entry = accepted.safeParse(files.acceptance)
    if (!entry.success || entry.data.key !== order.data.key || entry.data.release !== goal.expectedRelease) return stop('acceptance')
    if (files.status === undefined) return stop('check-original')
    const current = status.safeParse(files.status)
    if (!current.success || !match(current.data, entry.data)) return stop('status')
    const row = current.data
    if (row.recordedState) return stop(row.state === 'failed' ? 'missing' : 'status')
    if (!row.ok || !row.ready || row.state !== 'delivered') {
      if (row.state === 'unknown' || row.state === 'failed' || row.state === 'rejected') return stop(row.state)
      return stop(row.ok && row.ready === false && row.state !== 'delivered' ? 'pending' : 'status')
    }
    if (entry.data.state === 'failed' || entry.data.state === 'rejected') return stop('status')
    if (files.delivery === undefined) return stop('claim-original')
    const final = delivery.safeParse(files.delivery)
    if (!final.success || !match(final.data, entry.data)) return stop('delivery')
    const raw = files.picture()
    if (raw.length < 33 || raw.length > 16 * 1024 * 1024 || digest(raw) !== final.data.sha256 ||
      raw.readUInt32BE(16) !== final.data.width || raw.readUInt32BE(20) !== final.data.height) return stop('image')
    const { metadata } = cleanPlatePng(raw)
    const code = goal.reportedActions === null ? 'actions-unknown' : goal.reportedActions > goal.maxActions
      ? 'actions-over-budget' : 'verified-files'
    return { ...stop(code), caseId: card.id, release: entry.data.release, ...metadata,
      rawBytes: raw.length, reportedActions: goal.reportedActions }
  } catch { return stop('invalid') }
}
