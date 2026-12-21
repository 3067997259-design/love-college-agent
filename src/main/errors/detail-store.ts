import { randomUUID } from 'node:crypto'
import type { DiagnosticErrorDetail, PublicErrorCode } from '../../shared'
import type { Clock } from '../clock'
import { redactSecrets } from '../privacy/redact'
import { ModelFailure } from '../model/types'

export interface ErrorDetailInput {
  code: PublicErrorCode
  summary: string
  draftPreserved?: boolean
  safetyNote?: string
  httpStatus?: number
  providerCode?: string
  requestId?: string
  endpointUrl?: string
  endpointHost?: string
  model?: string
  rawExcerpt?: string
  retryable: boolean
}

export interface ErrorDetailStore {
  record(input: ErrorDetailInput): string
  read(detailsId: unknown): DiagnosticErrorDetail | null
  scrub(text: string): string
  clear(): void
}

const MAX_EXCERPT_CHARS = 800
const MAX_SUMMARY_CHARS = 240
const DETAIL_ID_RE = /^err:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function extractSafeHost(endpointUrl?: string, endpointHost?: string): string | undefined {
  if (endpointHost?.trim()) {
    return endpointHost.trim().replace(/[/?#].*$/, '').slice(0, 120)
  }
  if (!endpointUrl?.trim()) return undefined
  try {
    const parsed = new URL(endpointUrl)
    return parsed.host.slice(0, 120) || undefined
  } catch {
    return undefined
  }
}

export function createErrorDetailStore(options: {
  clock: Clock
  secretValues?: () => readonly string[]
  capacity?: number
}): ErrorDetailStore {
  const capacity = Math.max(8, Math.min(500, options.capacity ?? 120))
  const entries = new Map<string, DiagnosticErrorDetail>()

  const scrub = (text: string): string => {
    let clean = text
    const secrets = [...(options.secretValues?.() ?? [])]
      .filter((value) => typeof value === 'string' && value.length >= 6)
      .sort((a, b) => b.length - a.length)
    for (const secret of secrets) {
      clean = clean.split(secret).join('[密钥已遮盖]')
    }
    clean = redactSecrets(clean)
      // Scrub HTTP cookie headers & query-string credentials.
      .replace(/((?:set-)?cookie\s*[:=]\s*)[^\r\n]+/gi, '$1[已遮盖]')
      .replace(/([?&](?:api[_-]?key|key|token|access_token|secret|auth|signature)=)[^&\s"'<>]+/gi, '$1[已遮盖]')
      // Scrub local OS home paths (Windows & POSIX).
      .replace(/[A-Za-z]:\\Users\\[^\\\s"'<>]+/g, '~')
      .replace(/\/(?:Users|home)\/[^/\s"'<>]+/g, '~')
    return clean
  }

  return {
    scrub,
    record: (input) => {
      const detailsId = `err:${randomUUID()}`
      const host = extractSafeHost(input.endpointUrl, input.endpointHost)
      const detail: DiagnosticErrorDetail = {
        detailsId,
        recordedAtMs: options.clock.nowMs(),
        code: input.code,
        summary: scrub(input.summary).trim().slice(0, MAX_SUMMARY_CHARS) || '请求未能完成。',
        draftPreserved: input.draftPreserved ?? true,
        ...(input.safetyNote ? { safetyNote: scrub(input.safetyNote).trim().slice(0, 160) } : {}),
        ...(typeof input.httpStatus === 'number' && Number.isFinite(input.httpStatus) ? { httpStatus: Math.trunc(input.httpStatus) } : {}),
        ...(input.providerCode ? { providerCode: scrub(input.providerCode).trim().slice(0, 80) } : {}),
        ...(input.requestId ? { requestId: scrub(input.requestId).trim().slice(0, 120) } : {}),
        ...(host ? { endpointHost: scrub(host).slice(0, 120) } : {}),
        ...(input.model ? { model: scrub(input.model).trim().slice(0, 120) } : {}),
        ...(input.rawExcerpt ? { rawExcerpt: scrub(input.rawExcerpt).trim().slice(0, MAX_EXCERPT_CHARS) } : {}),
        retryable: input.retryable,
      }
      entries.set(detailsId, detail)
      while (entries.size > capacity) {
        const oldest = entries.keys().next().value
        if (oldest === undefined) break
        entries.delete(oldest)
      }
      return detailsId
    },
    read: (detailsId) => {
      if (typeof detailsId !== 'string' || !DETAIL_ID_RE.test(detailsId)) return null
      const entry = entries.get(detailsId)
      return entry ? structuredClone(entry) : null
    },
    clear: () => {
      entries.clear()
    },
  }
}

export function describeModelFailure(
  error: unknown,
  context?: { endpointUrl?: string; model?: string; draftPreserved?: boolean; safetyNote?: string },
): ErrorDetailInput {
  if (error instanceof ModelFailure) {
    const http = error.httpStatus
    const codeMap: Record<ModelFailure['kind'], { code: PublicErrorCode; summary: string; retryable: boolean }> = {
      configuration: {
        code: 'configuration-failed',
        summary: http === 401 || http === 403
          ? '接口鉴权被拒（请核对 API Key 与模型权限）。'
          : http === 404
            ? '未找到对应模型或接口路径（404）。'
            : '模型配置或请求参数被上游拒绝。',
        retryable: false,
      },
      quota: {
        code: 'quota-exhausted',
        summary: '模型服务额度不足或已触发配额上限。',
        retryable: false,
      },
      upstream: {
        code: 'upstream-busy',
        summary: http === 429 ? '模型服务触发限流（429），稍后可重试。' : `模型服务返回上游错误${http ? `（HTTP ${http}）` : ''}。`,
        retryable: true,
      },
      network: {
        code: 'connection-failed',
        summary: '无法连接到模型服务（网络中断、DNS 或代理异常）。',
        retryable: true,
      },
      timeout: {
        code: 'upstream-busy',
        summary: '模型服务响应超时，连接已中止。',
        retryable: true,
      },
      interrupted: {
        code: 'stream-interrupted',
        summary: '模型输出流在中途断开。',
        retryable: true,
      },
      'invalid-output': {
        code: 'invalid-model-output',
        summary: '模型返回了无法解析的格式（非预期 JSON 或 HTML 响应）。',
        retryable: true,
      },
      'content-filtered': {
        code: 'content-filtered',
        summary: '上游模型内容安全策略拦截了本次请求。',
        retryable: false,
      },
      cancelled: {
        code: 'operation-cancelled',
        summary: '本次请求已取消。',
        retryable: true,
      },
    }
    const mapped = codeMap[error.kind]
    const rawParts = [error.diagnostic?.message, error.diagnostic?.body].filter((item): item is string => !!item?.trim())
    return {
      code: mapped.code,
      summary: mapped.summary,
      retryable: mapped.retryable,
      draftPreserved: context?.draftPreserved ?? true,
      ...(context?.safetyNote ? { safetyNote: context.safetyNote } : {}),
      ...(http !== undefined ? { httpStatus: http } : {}),
      ...(error.diagnostic?.code ? { providerCode: error.diagnostic.code } : {}),
      ...(context?.endpointUrl ? { endpointUrl: context.endpointUrl } : {}),
      ...(context?.model ? { model: context.model } : {}),
      ...(rawParts.length ? { rawExcerpt: rawParts.join('\n') } : {}),
    }
  }
  const message = error instanceof Error ? error.message : String(error)
  return {
    code: 'internal',
    summary: '本地任务执行时遇到未预期错误。',
    retryable: true,
    draftPreserved: context?.draftPreserved ?? true,
    ...(context?.safetyNote ? { safetyNote: context.safetyNote } : {}),
    ...(context?.endpointUrl ? { endpointUrl: context.endpointUrl } : {}),
    ...(context?.model ? { model: context.model } : {}),
    rawExcerpt: message,
  }
}
