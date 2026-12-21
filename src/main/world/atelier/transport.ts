import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { Agent, request } from 'node:http'
import type { Socket } from 'node:net'
import { z } from 'zod'
import { RC1_MAX_PNG_BYTES, RC1_MAX_RESPONSE_BYTES } from '../../../shared/atelier-rc1'
import type { Clock } from '../../clock'

const proofSchema = z.object({
  service: z.literal('atelier-v2'),
  ready: z.literal(true),
  proof: z.string().regex(/^[a-f0-9]{64}$/),
})

export interface LoopbackCallOptions {
  port: number
  token: string
  path: string
  method?: 'GET' | 'POST'
  body?: string
  idempotencyKey?: string
  expectImage?: boolean
  timeoutMs?: number
  signal: AbortSignal
  clock: Pick<Clock, 'after'>
  beforeSend?: () => void
}

export interface LoopbackCallResponse {
  status: number
  bytes: Buffer
  contentType: string
}

/**
 * Same-TCP loopback HMAC-SHA256 challenge-response transport.
 * Verifies the loopback server identity on `/health?challenge=...` before
 * transmitting `Authorization: Bearer <token>` over that exact verified socket.
 */
export async function callAuthenticatedLoopback(options: LoopbackCallOptions): Promise<LoopbackCallResponse> {
  if (!Number.isInteger(options.port) || options.port < 1024 || options.port > 65535) {
    throw new Error('ATELIER_BAD_LOOPBACK_PORT')
  }
  const agent = new Agent({ keepAlive: true, maxSockets: 1, maxFreeSockets: 1 })
  const lifetime = new AbortController()
  const controller = AbortSignal.any([options.signal, lifetime.signal])
  const cancel = options.clock.after(options.timeoutMs ?? 8_000, () => lifetime.abort())

  const phase = (url: string, verified?: Socket) => new Promise<{ status: number; bytes: Buffer; socket: Socket; contentType: string }>((resolve, reject) => {
    const expectImage = Boolean(verified && options.expectImage)
    const maximum = expectImage ? RC1_MAX_PNG_BYTES : RC1_MAX_RESPONSE_BYTES
    const req = request({
      agent,
      hostname: '127.0.0.1',
      family: 4,
      port: options.port,
      path: url,
      method: verified ? (options.method ?? 'GET') : 'GET',
      signal: controller,
      maxHeaderSize: 16_384,
    })
    const fail = (err: unknown) => {
      req.destroy()
      reject(err instanceof Error ? err : new Error(lifetime.signal.aborted ? 'ATELIER_TIMEOUT' : 'ATELIER_TRANSPORT_FAILED'))
    }
    req.on('error', fail)
    req.once('upgrade', (_res, socket) => { socket.destroy(); fail(new Error('ATELIER_UNEXPECTED_UPGRADE')) })
    req.once('socket', socket => {
      try {
        controller.throwIfAborted()
        if (verified) {
          if (socket !== verified || socket.destroyed || !socket.writable || socket.remoteAddress !== '127.0.0.1') {
            throw new Error('ATELIER_SOCKET_MISMATCH')
          }
          req.setHeader('Authorization', `Bearer ${options.token}`)
          req.setHeader('Connection', 'close')
          if (options.body !== undefined) {
            req.setHeader('Content-Type', 'application/json')
            if (options.idempotencyKey) req.setHeader('Idempotency-Key', options.idempotencyKey)
            req.setHeader('Content-Length', Buffer.byteLength(options.body, 'utf8'))
            options.beforeSend?.()
            req.end(options.body)
            return
          }
        }
        req.end()
      } catch (err) {
        fail(err)
      }
    })
    req.once('response', res => {
      const socket = res.socket
      const status = res.statusCode ?? 0
      const contentType = res.headers['content-type']?.split(';')[0].trim().toLowerCase() ?? ''
      const lengthHeader = res.headers['content-length']
      const declaredLen = lengthHeader !== undefined ? Number(lengthHeader) : null
      res.on('error', fail)
      if (!verified && (status !== 200 || res.headers.connection?.toLowerCase() === 'close')) {
        return fail(new Error('ATELIER_HANDSHAKE_FAILED'))
      }
      if (declaredLen !== null && (!Number.isSafeInteger(declaredLen) || declaredLen < 0 || declaredLen > maximum)) {
        return fail(new Error('ATELIER_BODY_TOO_LARGE'))
      }
      const chunks: Buffer[] = []
      let total = 0
      res.on('data', (chunk: Buffer) => {
        total += chunk.length
        if (total > maximum || (declaredLen !== null && total > declaredLen)) {
          return fail(new Error('ATELIER_BODY_TOO_LARGE'))
        }
        chunks.push(chunk)
      })
      res.once('end', () => {
        if (!res.complete || (declaredLen !== null && total !== declaredLen)) {
          return fail(new Error('ATELIER_TRUNCATED_RESPONSE'))
        }
        resolve({ status, socket, bytes: Buffer.concat(chunks, total), contentType })
      })
    })
  })

  try {
    const challenge = randomBytes(24).toString('hex')
    const hello = await phase(`/health?challenge=${challenge}`)
    const parsed = proofSchema.safeParse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(hello.bytes)))
    const expected = createHmac('sha256', options.token).update(`atelier-v2:${challenge}`, 'ascii').digest()
    if (!parsed.success || !timingSafeEqual(Buffer.from(parsed.data.proof, 'hex'), expected)) {
      throw new Error('ATELIER_HMAC_PROOF_MISMATCH')
    }
    controller.throwIfAborted()
    const res = await phase(options.path, hello.socket)
    return { status: res.status, bytes: res.bytes, contentType: res.contentType }
  } finally {
    cancel()
    agent.destroy()
  }
}
