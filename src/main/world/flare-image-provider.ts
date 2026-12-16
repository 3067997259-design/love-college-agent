import { z } from 'zod'
import type { Clock } from '../clock'
import type { ImageServiceConfig } from '../config/providers'
import type { ArtifactHostExecutor } from '../artifacts/hub'
import { ArtifactFailure, validatePng } from '../artifacts/managed-store'
import { assessSceneObservation, sceneBriefSchema, sceneObservationSchema, type SceneBrief, type SceneReviewPolicy } from '../../shared/world-scenes'

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const ALLOWED_PNG_CHUNKS = new Set(['IHDR', 'PLTE', 'tRNS', 'sRGB', 'gAMA', 'cHRM', 'pHYs', 'IDAT', 'IEND'])

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** Strips ancillary/metadata PNG chunks (`tEXt`, `zTXt`, `iTXt`, `eXIf`, `iCCP`, etc.) while keeping safe image chunks. */
export function sanitizePngChunks(raw: Uint8Array, strict = false): Buffer {
  if (raw.length < 33 || !Buffer.from(raw.subarray(0, 8)).equals(PNG_SIGNATURE)) {
    throw new ArtifactFailure('unsupported-capability')
  }
  const kept: Buffer[] = [PNG_SIGNATURE]
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
  let pos = 8
  let sawIhdr = false
  let sawIdat = false
  let sawIend = false
  while (pos + 12 <= raw.length) {
    const length = view.getUint32(pos, false)
    const end = pos + 12 + length
    if (length > 16 * 1024 * 1024 || end > raw.length) throw new ArtifactFailure('integrity-mismatch')
    const typeAndData = raw.subarray(pos + 4, pos + 8 + length)
    const chunkType = Buffer.from(raw.subarray(pos + 4, pos + 8)).toString('ascii')
    if (strict && (!/^[A-Za-z]{4}$/.test(chunkType) || raw.subarray(pos + 4, pos + 8).some(byte => byte > 127) ||
      !ALLOWED_PNG_CHUNKS.has(chunkType) && (chunkType[0] === chunkType[0].toUpperCase() ||
        ['acTL', 'fcTL', 'fdAT'].includes(chunkType)))) throw new ArtifactFailure('unsupported-capability')
    const expectedCrc = view.getUint32(pos + 8 + length, false)
    if (crc32(typeAndData) !== expectedCrc) throw new ArtifactFailure('integrity-mismatch')
    if (!sawIhdr && chunkType !== 'IHDR') throw new ArtifactFailure('integrity-mismatch')
    if (chunkType === 'IHDR') sawIhdr = true
    if (chunkType === 'IDAT') sawIdat = true
    if (ALLOWED_PNG_CHUNKS.has(chunkType)) {
      kept.push(Buffer.from(raw.subarray(pos, end)))
    }
    pos = end
    if (chunkType === 'IEND') {
      sawIend = true
      break
    }
  }
  if (!sawIhdr || !sawIdat || !sawIend || (strict && pos !== raw.length)) throw new ArtifactFailure('integrity-mismatch')
  const clean = Buffer.concat(kept)
  validatePng(clean)
  return clean
}

export function imageGenerationsEndpoint(baseUrl: string): string {
  const url = new URL(baseUrl.trim())
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new ArtifactFailure('invalid')
  }
  const pathname = url.pathname.replace(/\/+$/, '')
  url.pathname = pathname.endsWith('/images/generations') ? pathname : `${pathname}/images/generations`
  return url.toString()
}

export const sceneExecutorPayloadSchema = z.strictObject({
  brief: sceneBriefSchema,
  placeName: z.string().min(1).max(120),
  detailLabels: z.array(z.string().min(1).max(200)).max(32),
  itemLabels: z.array(z.string().min(1).max(200)).max(16),
  correction: z.enum(['lighting', 'unexpected-content']).optional(),
})
export type SceneExecutorPayload = z.infer<typeof sceneExecutorPayloadSchema>

const SCENERY_REVIEW_POLICY: SceneReviewPolicy = {
  version: '1.0.0',
  depictsCharacter: false,
  expectedRibbonScreenSide: 'not-visible',
  expectedFacing: 'front',
  bookRequired: false,
}

const DAYPART_LIGHTING: Record<SceneBrief['daypart'], string> = {
  day: 'soft natural daylight, clear quiet morning-to-afternoon warmth',
  evening: 'warm amber dusk light casting gentle long shadows',
  night: 'calm evening lamp-lit warmth with quiet night ambience outside',
}

/** Compiles a scenery-only prompt strictly from verified SceneBrief and place/souvenir catalog facts. */
export function buildScenePromptFromBrief(payload: SceneExecutorPayload): string {
  const parsed = sceneExecutorPayloadSchema.parse(payload)
  if (parsed.brief.kind !== 'visit-scene' || parsed.brief.depictsCharacter !== false) {
    throw new ArtifactFailure('permission-denied')
  }
  const lines = [
    `Create a warm painted storybook scenery vignette of "${parsed.placeName}" (${parsed.brief.location.placeId}).`,
    `Lighting and atmosphere: ${DAYPART_LIGHTING[parsed.brief.daypart]}.`,
  ]
  if (!parsed.brief.items.some(item => item.bookmark) && parsed.detailLabels.length > 0) {
    lines.push(`Observed environmental details: ${parsed.detailLabels.join('; ')}.`)
  }
  const paper = parsed.brief.items.find(item => item.bookmark)?.bookmark
  if (paper) {
    lines.splice(0, 1, 'Background texture only: a close-up of an empty warm wooden reading table.')
    lines.push('Leave the table empty for a locally composited ' + paper.paper + ' paper slip. Do not draw the slip or any loose objects.')
  } else if (parsed.itemLabels.length > 0) {
    lines.push(`Quietly placed small keepsake objects: ${parsed.itemLabels.join('; ')}.`)
  }
  lines.push(
    'Composition constraints: scenery and still-life environment vignette only; depictsCharacter is strictly false; zero people, zero human figures, zero silhouettes, zero faces, zero readable text or watermarks.',
  )
  if (parsed.correction) lines.push(parsed.correction === 'lighting'
    ? 'Correct the illumination to the stated time of day.'
    : 'Remove all extraneous objects, people, lettering and reflections.')
  return lines.join('\n')
}

const responseSchema = z.object({
  data: z.array(z.object({
    b64_json: z.string().min(16).max(23_000_000),
    observation: sceneObservationSchema.optional(),
  })).min(1).max(4),
})

const MAX_RESPONSE_BYTES = 24 * 1024 * 1024

async function readImageResponse(response: Response): Promise<string | null> {
  const reader = response.body?.getReader()
  if (!reader) {
    if (Number(response.headers.get('Content-Length')) > MAX_RESPONSE_BYTES) return null
    const text = await response.text()
    return Buffer.byteLength(text, 'utf8') <= MAX_RESPONSE_BYTES ? text : null
  }
  let size = 0
  let bytes = Buffer.alloc(0)
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return new TextDecoder().decode(bytes.subarray(0, size))
      const nextSize = size + value.byteLength
      if (nextSize > MAX_RESPONSE_BYTES) {
        void reader.cancel().catch(() => { /* The body is already rejected. */ })
        return null
      }
      if (nextSize > bytes.length) {
        const grown = Buffer.allocUnsafe(Math.min(MAX_RESPONSE_BYTES, Math.max(nextSize, bytes.length * 2, 64 * 1024)))
        bytes.copy(grown, 0, 0, size)
        bytes = grown
      }
      bytes.set(value, size)
      size = nextSize
    }
  } finally {
    reader.releaseLock()
  }
}

export const FLARE_IMAGE_DECLARATION = {
  id: 'lca.image.service',
  version: 1,
  name: '图片生成服务',
  kinds: ['image' as const],
  outputMimeTypes: ['image/png' as const],
  maxOutputBytes: 16 * 1024 * 1024,
  supportsStatus: false,
  supportsCancel: false,
  idempotency: 'operation-id' as const,
}

export function createFlareImageExecutor(options: {
  clock: Clock
  readConfig(): Promise<ImageServiceConfig | null>
}): ArtifactHostExecutor {
  return async ({ input, deadlineAtMs }) => {
    if (input.kind !== 'text') return { kind: 'failed', error: 'invalid', effect: 'none' }
    let payload: SceneExecutorPayload
    let prompt: string
    try {
      payload = sceneExecutorPayloadSchema.parse(JSON.parse(input.text))
      prompt = buildScenePromptFromBrief(payload)
    } catch {
      return { kind: 'failed', error: 'invalid', effect: 'none' }
    }
    const config = await options.readConfig()
    if (!config) return { kind: 'failed', error: 'inactive', effect: 'none' }
    let endpoint: string
    try {
      endpoint = imageGenerationsEndpoint(config.baseUrl)
    } catch {
      return { kind: 'failed', error: 'invalid', effect: 'none' }
    }

    const remainingMs = deadlineAtMs - options.clock.nowMs()
    if (remainingMs <= 0) return { kind: 'failed', error: 'timeout', effect: 'none' }
    const abort = new AbortController()
    let timedOut = false
    const stop = options.clock.after(remainingMs, () => {
      timedOut = true
      abort.abort()
    })
    let dispatched = false
    try {
      dispatched = true
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: config.model,
          prompt,
          n: 1,
          size: '1024x1024',
          response_format: 'b64_json',
        }),
        signal: abort.signal,
        redirect: 'error',
      })
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) return { kind: 'failed', error: 'permission-denied', effect: 'none' }
        if (response.status === 429) return { kind: 'failed', error: 'quota-exhausted', effect: 'none' }
        if (response.status >= 400 && response.status < 500) return { kind: 'failed', error: 'invalid', effect: 'none' }
        if (response.status === 502 || response.status === 504) return { kind: 'failed', error: 'unavailable', effect: 'possible' }
        return { kind: 'failed', error: 'unavailable', effect: 'none' }
      }
      const text = await readImageResponse(response)
      dispatched = false
      if (text === null) return { kind: 'failed', error: 'invalid', effect: 'none' }
      let body: unknown
      try {
        body = JSON.parse(text)
      } catch {
        return { kind: 'failed', error: 'invalid', effect: 'none' }
      }
      const parsed = responseSchema.safeParse(body)
      if (!parsed.success) return { kind: 'failed', error: 'invalid', effect: 'none' }
      const item = parsed.data.data[0]
      if (item.observation) {
        const assessment = assessSceneObservation(item.observation, SCENERY_REVIEW_POLICY)
        if (assessment.state === 'reject') return { kind: 'failed', error: 'invalid', effect: 'none' }
      }
      const raw = Buffer.from(item.b64_json, 'base64')
      const clean = sanitizePngChunks(raw)
      return {
        kind: 'candidate',
        mime: 'image/png',
        title: `${payload.placeName}·${payload.brief.daypart}`,
        bytes: clean,
      }
    } catch (error) {
      if (timedOut || dispatched) return { kind: 'failed', error: timedOut ? 'timeout' : 'unavailable', effect: 'possible' }
      if (error instanceof ArtifactFailure) return { kind: 'failed', error: error.code, effect: 'none' }
      return { kind: 'failed', error: 'unavailable', effect: 'none' }
    } finally {
      stop()
    }
  }
}
