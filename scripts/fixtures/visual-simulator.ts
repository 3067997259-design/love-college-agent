import { createHash, createHmac, randomBytes } from 'node:crypto'
import { createServer, type ServerResponse } from 'node:http'
import type { Socket } from 'node:net'

// Independent oracle for the 2.0.0-local.1 HTTP subset. No client, application or Atelier imports.
type Mode = 'normal' | 'wrong-proof' | 'switch' | 'close-health' | 'redirect-health' | 'redirect-post' | 'drop-accepted' |
  'drop-status' | '429' | '503' | '409' | 'queued' | 'running' | 'unknown' | 'failed' | 'rejected' |
  'bad-json' | 'wrong-id' | 'wrong-release' | 'wrong-url' | 'false-ready' | 'missing' | 'missing-status' |
  'dimensions' | 'size' | 'digest' | 'bad-png' | 'oversize' | 'wrong-mime' | 'hold' | 'hold-accept' | 'no-proof'
interface Run {
  key: string; body: string; release: string; id: string; png: Buffer
  starts: number; polls: number; gets: number
}
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const reply = (res: ServerResponse, code: number, value: unknown, keep = false, mime?: string) => {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value))
  res.writeHead(code, { 'Content-Type': mime ?? 'application/json; charset=utf-8',
    'Content-Length': bytes.length, Connection: keep ? 'keep-alive' : 'close',
    ...(code === 307 ? { Location: '/trap' } : {}) })
  res.end(bytes)
}
export async function visualSimulator(picture: (version: string) => Buffer) {
  const token = 'synthetic-' + randomBytes(32).toString('hex')
  const control = { release: 'V1', mode: 'normal' as Mode }
  const stats = { health: 0, posts: 0, starts: 0, polls: 0, gets: 0, unverified: 0, authorized: 0, traps: 0 }
  const posted: { key: string; body: string }[] = []
  const runs = new Map<string, Run>()
  const byId = new Map<string, Run>()
  const challenges = new Set<string>()
  const trusted = new WeakSet<Socket>()
  const pending = new Set<() => void>()
  const releaseHeld = () => { for (const done of pending) done(); pending.clear() }
  const hold = () => new Promise<void>(done => pending.add(done))
  const server = createServer(async (req, res) => {
    const { url = '', socket, method } = req
    const { mode } = control
    const proof = url.match(/^\/health\?challenge=([a-f0-9]{48})$/)
    if (req.headers.authorization && !trusted.has(socket)) stats.unverified++
    if (proof && method === 'GET') {
      const nonce = proof[1]
      stats.health++
      if (challenges.has(nonce)) return reply(res, 400, {})
      challenges.add(nonce)
      if (mode === 'redirect-health') return reply(res, 307, {})
      if (mode === 'no-proof') return reply(res, 200, { ready: true }, true)
      const key = mode === 'wrong-proof' ? 'unrelated-secret' : token
      if (mode !== 'wrong-proof' && mode !== 'switch') trusted.add(socket)
      reply(res, 200, { service: 'atelier-v2', ready: true, instance: 'fixture', pid: 1,
        proof: createHmac('sha256', key).update('atelier-v2:' + nonce, 'ascii').digest('hex') }, mode !== 'close-health')
      if (mode === 'switch') socket.end()
      return
    }
    if (url === '/trap') stats.traps++
    if (!trusted.delete(socket) || req.headers.authorization !== 'Bearer ' + token) return reply(res, 401, {})
    stats.authorized++
    let run: Run | undefined
    let http = 200
    if (url === '/v1/renders' && method === 'POST') {
      const key = String(req.headers['idempotency-key'] ?? '')
      const chunks: Buffer[] = []
      for await (const bytes of req) chunks.push(Buffer.from(bytes))
      const body = Buffer.concat(chunks).toString('utf8')
      stats.posts++
      posted.push({ key, body })
      if (!/^[a-zA-Z0-9._:-]{1,96}$/.test(key) || req.headers['content-type'] !== 'application/json') return reply(res, 422, {})
      if (mode === 'redirect-post') return reply(res, 307, {})
      if (mode === '429' || mode === '409') return reply(res, Number(mode), {})
      if (mode === 'bad-json') return reply(res, 202, Buffer.from('{]'))
      run = runs.get(key)
      if (run && run.body !== body) return reply(res, 409, {})
      if (!run) {
        http = 202
        const png = Buffer.from(picture(control.release))
        if (mode === 'bad-png') png[png.length - 1] ^= 1
        run = { key, body, id: randomBytes(16).toString('hex'), release: control.release, png, starts: 1, polls: 0, gets: 0 }
        stats.starts++
        runs.set(key, run)
        byId.set(run.id, run)
        if (mode === 'drop-accepted') return socket.destroy()
        if (mode === '503') return reply(res, 503, { error: 'simulated' })
        if (mode === 'hold-accept') await hold()
      }
    } else {
      const match = /^\/v1\/renders\/([a-f0-9]{32})(\/image)?$/.exec(url)
      if (method !== 'GET' || !match || !(run = byId.get(match[1]))) return reply(res, 404, {})
      if (match[2]) {
        run.gets++
        stats.gets++
        if (mode === 'hold') await hold()
        if (mode === 'missing') return reply(res, 404, {})
        if (mode === 'oversize') {
          res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': 16 * 1024 * 1024 + 1 })
          res.end()
          return
        }
        return reply(res, 200, run.png, false, mode === 'wrong-mime' ? 'image/jpeg' : 'image/png')
      }
      run.polls++
      stats.polls++
      if (mode === 'drop-status') return socket.destroy()
    }
    const state = method === 'POST' ? 'queued' : mode === 'missing-status' ? 'failed' :
      ['queued', 'running', 'unknown', 'failed', 'rejected'].includes(mode) ? mode : 'delivered'
    const id = method === 'GET' && mode === 'wrong-id' ? '0'.repeat(32) : run.id
    const release = method === 'GET' && mode === 'wrong-release' ? 'V123' : run.release
    const path = '/v1/renders/' + id
    const ready = state === 'delivered'
    const image = ready ? { bytes: run.png.length + (mode === 'size' ? 1 : 0),
      sha256: mode === 'digest' ? 'f'.repeat(64) : sha256(run.png),
      width: run.png.readUInt32BE(16) + (mode === 'dimensions' ? 1 : 0), height: run.png.readUInt32BE(20) } : {}
    return reply(res, http, { id, release, state, status_url: path, image_url: mode === 'wrong-url' ? '/trap' : path + '/image',
      pending: ['queued', 'running'].includes(state), ready: mode === 'false-ready' ? !ready : ready,
      step: null, created: 1, updated: 2, can_retry: false, ...image,
      ...(mode === 'missing-status' && method === 'GET' ? { recordedState: 'delivered' } : {}) })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('SIMULATOR_NOT_BOUND')
  return {
    endpoint: { port: address.port, token }, stats, posted, runs, control, releaseHeld,
    close: async () => {
      releaseHeld()
      await new Promise<void>(done => { server.close(() => done()); server.closeAllConnections() })
    },
  }
}
