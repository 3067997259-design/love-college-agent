import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { Agent, request } from 'node:http'
import type { Socket } from 'node:net'
import { z } from 'zod'
import { MAX_ILLUSTRATION_BYTES } from '../../../shared/world-illustrations'
import type { Clock } from '../../clock'
import { digest } from '../../life/ledger'
import { VisualFault, readReceipt, renderPath, statusPath, type Locator } from './protocol'

const testEndpoint = z.strictObject({
  port: z.number().int().min(1024).max(65535),
  token: z.string().regex(/^synthetic-[a-f0-9]{64}$/),
})
const proofSchema = z.object({ service: z.literal('atelier-v2'), ready: z.literal(true),
  proof: z.string().regex(/^[a-f0-9]{64}$/) })
const json = (bytes: Buffer): unknown => {
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) }
  catch { throw new VisualFault('receipt') }
}
type Post = { body: string; key: string; beforeSend(): void }
type Response = { status: number; bytes: Buffer; socket: Socket }

/** One fresh, verified loopback connection for each authenticated operation. Even if
 * the Agent reconnects, no authorization header is constructed for another socket. */
export function simulatorClient(raw: unknown, processClock: Clock) {
  const { port, token } = testEndpoint.parse(raw)
  async function call(path: string, signal: AbortSignal, post?: Post) {
    const agent = new Agent({ keepAlive: true, maxSockets: 1, maxFreeSockets: 1 })
    const lifetime = new AbortController()
    const controller = AbortSignal.any([signal, lifetime.signal])
    const cancel = processClock.after(8_000, () => lifetime.abort())
    const phase = (url: string, verified?: Socket) => new Promise<Response>((resolve, reject) => {
      const image = !!verified && url.endsWith('/image')
      const maximum = image ? MAX_ILLUSTRATION_BYTES : 64 * 1024
      const req = request({ agent, hostname: '127.0.0.1', family: 4, port, path: url,
        method: verified && post ? 'POST' : 'GET', signal: controller, maxHeaderSize: 16384 })
      const fail = (reason: unknown) => {
        reject(reason instanceof VisualFault ? reason : new VisualFault(lifetime.signal.aborted ? 'timeout' : 'unavailable'))
        req.destroy()
      }
      req.on('error', fail)
      req.once('upgrade', (_res, socket) => { socket.destroy(); fail(new VisualFault('receipt')) })
      req.once('socket', socket => {
        try {
          controller.throwIfAborted()
          if (verified) {
            if (socket !== verified || socket.destroyed || !socket.writable || socket.remoteAddress !== '127.0.0.1') {
              throw new VisualFault('identity')
            }
            req.setHeader('Authorization', 'Bearer ' + token)
            req.setHeader('Connection', 'close')
            if (post) {
              req.setHeader('Content-Type', 'application/json')
              req.setHeader('Idempotency-Key', post.key)
              req.setHeader('Content-Length', Buffer.byteLength(post.body))
              post.beforeSend()
              req.end(post.body)
              return
            }
          }
          req.end()
        } catch (error) { fail(error) }
      })
      req.once('response', res => {
        const socket = res.socket
        const status = res.statusCode ?? 0
        const length = Number(res.headers['content-length'])
        const type = res.headers['content-type']?.split(';')[0].trim().toLowerCase()
        res.on('error', fail)
        if (!verified && (status !== 200 || res.headers.connection?.toLowerCase() === 'close')) return fail(new VisualFault('identity'))
        if (verified && post && status === 409) return fail(new VisualFault('conflict'))
        if (verified && post && [400, 401, 403, 404, 413, 422, 429].includes(status)) return fail(new VisualFault('not-accepted'))
        if (image && status === 404) return fail(new VisualFault('missing'))
        if (status !== 200 && !(verified && post && status === 202)) return fail(new VisualFault('unavailable'))
        if (type !== (image ? 'image/png' : 'application/json') || res.headers['content-encoding'] ||
          !Number.isSafeInteger(length) || length < 1 || length > maximum) return fail(new VisualFault(image ? 'integrity' : 'receipt'))
        const chunks: Buffer[] = []
        let total = 0
        res.on('data', (chunk: Buffer) => {
          total += chunk.length
          if (total > length || total > maximum) return fail(new VisualFault('integrity'))
          chunks.push(chunk)
        })
        res.once('end', () => {
          if (!res.complete || total !== length) return fail(new VisualFault('unavailable'))
          resolve({ status, socket, bytes: Buffer.concat(chunks, total) })
        })
      })
    })
    try {
      const challenge = randomBytes(24).toString('hex')
      const hello = await phase('/health?challenge=' + challenge)
      const proof = proofSchema.safeParse(json(hello.bytes))
      const expected = createHmac('sha256', token).update('atelier-v2:' + challenge, 'ascii').digest()
      if (!proof.success || !timingSafeEqual(Buffer.from(proof.data.proof, 'hex'), expected)) throw new VisualFault('identity')
      controller.throwIfAborted()
      return await phase(path, hello.socket)
    } finally { cancel(); agent.destroy() }
  }
  return {
    binding: digest('synthetic-atelier-v2:' + token),
    async submit(key: string, body: string, signal: AbortSignal, beforeSend: () => void) {
      if (!/^[A-Za-z0-9._:-]{1,96}$/.test(key)) throw new VisualFault('unsupported')
      const response = await call(renderPath, signal, { body, key, beforeSend })
      return { ...readReceipt(json(response.bytes)), http: response.status }
    },
    async status(locator: Locator, signal: AbortSignal) {
      const response = await call(statusPath(locator), signal)
      return readReceipt(json(response.bytes), locator)
    },
    async image(locator: Locator, signal: AbortSignal) {
      return (await call(statusPath(locator) + '/image', signal)).bytes
    },
  }
}
export type SimulatorClient = ReturnType<typeof simulatorClient>
