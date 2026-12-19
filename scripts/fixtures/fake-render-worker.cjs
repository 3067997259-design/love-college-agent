'use strict'

const nodeCrypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const DEFAULT_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMwLr8LAAJoAYjppdqZAAAAAElFTkSuQmCC'
const RC1_PROTOCOL = 'atelier.render/1'
const RC1_WORKFLOW = 'lca-scene'
const RC1_SCHEMA = 'lca.scene/1'
const KEY_RE = /^[A-Za-z0-9._:-]{1,96}$/
const ID_RE = /^[0-9a-f]{32}$/

const sha256 = data => nodeCrypto.createHash('sha256').update(data).digest('hex')

function parseArgs(argv) {
  let rawPythonArgv = null
  const rest = []
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--fake-raw-argv-b64' && i + 1 < argv.length) {
      rawPythonArgv = JSON.parse(Buffer.from(argv[++i], 'base64').toString('utf8'))
    } else {
      rest.push(argv[i])
    }
  }
  return { rawPythonArgv, args: rest }
}

function resolveLedgerDir() {
  const rootDir = path.resolve(path.dirname(process.argv[1]), '..')
  const ptrFile = path.join(rootDir, '.local', 'atelier-v2', 'runtime', 'python', 'shim.ledger.txt')
  return fs.readFileSync(ptrFile, 'utf8').trim()
}

function readJsonOr(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch {
    return fallback
  }
}

function atomicWriteJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.${process.pid}.${nodeCrypto.randomBytes(4).toString('hex')}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8')
  fs.renameSync(tmp, filePath)
}

function canonicalize(node) {
  if (Array.isArray(node)) return node.map(canonicalize)
  if (node && typeof node === 'object') {
    const out = {}
    for (const k of Object.keys(node).sort()) out[k] = canonicalize(node[k])
    return out
  }
  return node
}

function writeStdoutSync(text) {
  const buf = Buffer.from(text, 'utf8')
  let off = 0
  while (off < buf.length) {
    off += fs.writeSync(1, buf, off, buf.length - off)
  }
}

function emitJson(obj, exitCode, control) {
  if (control && control.corruptStdout) {
    const mode = control.corruptStdout
    if (mode === 'bad-http') {
      obj.http = 503
    } else if (mode === 'missing-job') {
      delete obj.job
    } else if (mode === 'bad-key') {
      obj.key = 'different'
    } else if (mode === 'empty') {
      process.exit(exitCode)
    } else if (mode === 'multiline') {
      writeStdoutSync(JSON.stringify(obj) + '\n' + JSON.stringify({ extra: true }) + '\n')
      process.exit(exitCode)
    } else if (mode === 'mixed') {
      writeStdoutSync('WARNING: debug banner\n' + JSON.stringify(obj) + '\n')
      process.exit(exitCode)
    } else if (mode === 'dup-key') {
      writeStdoutSync('{"ok":true,"ok":false,"http":200}\n')
      process.exit(exitCode)
    } else if (mode === 'oversized') {
      writeStdoutSync('{"ok":true,"pad":"' + 'x'.repeat(300 * 1024) + '"}\n')
      process.exit(exitCode)
    } else if (mode === 'bad-outer-inner' && obj && obj.job) {
      const broken = { ...obj, state: obj.job.state === 'delivered' ? 'running' : 'delivered' }
      writeStdoutSync(JSON.stringify(broken) + '\n')
      process.exit(exitCode)
    }
  }
  writeStdoutSync(JSON.stringify(obj) + '\n')
  process.exit(exitCode)
}

function readAllStdin() {
  return new Promise((resolve, reject) => {
    const chunks = []
    process.stdin.on('data', chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
    process.stdin.on('end', () => resolve(Buffer.concat(chunks)))
    process.stdin.on('error', reject)
  })
}

function sameTarget(a, b) {
  return Boolean(a && b
    && a.workspace_id === b.workspace_id
    && a.release === b.release
    && a.epoch === b.epoch
    && a.mode === b.mode)
}

function activeWorkspaceProfile(control, envHome) {
  const matched = (envHome && control.workspaces && control.workspaces[envHome])
    || (envHome && control.workspacesByLower && control.workspacesByLower[envHome.toLowerCase()])
    || null
  return {
    target: (matched && matched.target) || control.target || {
      workspace_id: '11111111111111111111111111111111',
      release: 'V2',
      epoch: 2,
      mode: 'local',
    },
    schemas: (matched && matched.schemas) || control.schemas || ['legacy', RC1_SCHEMA],
    noRelease: Boolean(matched ? matched.noRelease : control.noRelease),
    legacyOnly: Boolean(matched ? matched.legacyOnly : control.legacyOnly),
    offline: Boolean(matched ? matched.offline : control.offline),
  }
}

function makeJob(id, target, state, pngBytes, extra, nowIso) {
  const base = {
    schema: RC1_SCHEMA,
    target: { ...target },
    id,
    release: target.release,
    state,
    status_url: `/v1/renders/${id}`,
    image_url: `/v1/renders/${id}/image`,
    pending: state === 'queued' || state === 'running',
    ready: state === 'delivered',
    can_retry: false,
    created: nowIso,
    updated: nowIso,
  }
  if (state === 'delivered' && pngBytes) {
    base.width = (extra && extra.width) || 1
    base.height = (extra && extra.height) || 1
    base.bytes = pngBytes.length
    base.sha256 = sha256(pngBytes)
  }
  if (extra && extra.code) base.code = extra.code
  if (extra && extra.error) base.error = extra.error
  if (extra && extra.recordedState) base.recordedState = extra.recordedState
  return base
}

function readPngDimensions(buf) {
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) return { width: 1, height: 1 }
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
}

async function main() {
  const { rawPythonArgv, args } = parseArgs(process.argv.slice(2))
  const ledgerDir = resolveLedgerDir()
  const controlPath = path.join(ledgerDir, 'control.json')
  const ledgerPath = path.join(ledgerDir, 'ledger.json')
  const invocationsPath = path.join(ledgerDir, 'invocations.jsonl')

  const control = readJsonOr(controlPath, {})
  const envHome = process.env.ATELIER_V2_HOME || null
  const ws = activeWorkspaceProfile(control, envHome)

  // Always log exact invocation metadata for A3 verification
  fs.mkdirSync(ledgerDir, { recursive: true })
  fs.appendFileSync(invocationsPath, JSON.stringify({
    atMs: Date.now(),
    cwd: process.cwd(),
    rawPythonArgv,
    args,
    atelierV2Home: envHome,
    hasPythonPath: Boolean(process.env.PYTHONPATH),
    hasProxy: Boolean(process.env.HTTP_PROXY || process.env.HTTPS_PROXY),
  }) + '\n', 'utf8')

  // Forced hang / crash faults
  if (control.hangMs && Number(control.hangMs) > 0) {
    const cap = Math.min(Number(control.hangMs), 30_000)
    await new Promise(resolve => setTimeout(resolve, cap))
    process.exit(6)
  }
  if (control.crashImmediately) {
    process.exit(typeof control.crashExitCode === 'number' ? control.crashExitCode : 139)
  }

  // Simulate legacy old client that rejects RC1 flags with exit 2
  if (control.legacyOldClient) {
    if (args.includes('--capabilities') || args.includes('--lookup') || args.includes('--body-stdin')) {
      emitJson({ ok: false, code: 'args', error: 'unknown option in legacy client' }, 2, control)
    }
  }

  // Parse CLI flags
  const hasFlag = name => args.includes(name)
  const getFlag = name => {
    const idx = args.indexOf(name)
    return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : null
  }

  const isCaps = hasFlag('--capabilities')
  const isLookup = hasFlag('--lookup')
  const isSubmitOnly = hasFlag('--submit-only')
  const isBodyStdin = hasFlag('--body-stdin')
  const statusId = getFlag('--status')
  const imageId = getFlag('--id')
  const outPath = getFlag('--out')
  const key = getFlag('--key')

  const ledger = readJsonOr(ledgerPath, {
    version: 1,
    counters: { capabilities: 0, submit: 0, accepted: 0, lookup: 0, status: 0, image: 0 },
    ordersById: {},
    idByWorkspaceKey: {},
    trace: [],
  })

  const saveLedger = () => atomicWriteJson(ledgerPath, ledger)
  const nowMs = typeof control.virtualNowMs === 'number' ? control.virtualNowMs : Date.now()
  const nowIso = new Date(nowMs).toISOString()
  const recordOp = (op, outcome) => {
    ledger.counters[op] = (ledger.counters[op] || 0) + 1
    ledger.trace.push({ op, atMs: nowMs, outcome })
    saveLedger()
  }

  const evolveOrder = order => {
    if (order.statusScript && order.statusCursor < order.statusScript.length) {
      const next = order.statusScript[order.statusCursor++]
      order.job = JSON.parse(JSON.stringify(next))
      saveLedger()
      return order.job
    }
    if (order.job.state === 'queued' || order.job.state === 'running') {
      const elapsed = nowMs - order.createdAtMs
      const delayMs = typeof order.delayMs === 'number' ? order.delayMs : 0
      if (delayMs > 0 && elapsed < delayMs) {
        if (order.job.state === 'queued' && elapsed >= Math.floor(delayMs / 3)) {
          order.job.state = 'running'
          order.job.updated = nowIso
          saveLedger()
        }
        return order.job
      }
      const term = order.terminalState || 'delivered'
      if (term === 'delivered') {
        const pngBuf = Buffer.from(order.pngBase64 || DEFAULT_PNG_B64, 'base64')
        const dims = readPngDimensions(pngBuf)
        order.job = makeJob(order.id, order.target, 'delivered', pngBuf, dims, nowIso)
      } else if (term === 'failed-recorded-delivered') {
        order.job = makeJob(order.id, order.target, 'failed', null, {
          code: 'file_missing',
          error: '原件缺失',
          recordedState: 'delivered',
        }, nowIso)
      } else if (term === 'failed' || term === 'rejected' || term === 'unknown') {
        order.job = makeJob(order.id, order.target, term, null, { code: term, error: term }, nowIso)
      }
      saveLedger()
    }
    return order.job
  }

  // 1. Capabilities
  if (isCaps) {
    if (ws.offline) {
      recordOp('capabilities', 'offline')
      emitJson({ ok: false, code: 'transport', error: 'offline' }, 3, control)
    }
    if (control.authError) {
      recordOp('capabilities', `http_${control.authError}`)
      emitJson({ ok: false, http: control.authError, cause: 'unauthorized', error: 'unauthorized' }, 4, control)
    }
    if (ws.noRelease) {
      recordOp('capabilities', 'no_release')
      emitJson({ ok: false, http: 409, cause: 'no_release', error: 'no release' }, 4, control)
    }
    const caps = {
      protocol: RC1_PROTOCOL,
      workflow: RC1_WORKFLOW,
      schemas: ws.legacyOnly ? ['legacy'] : ws.schemas,
      target: { ...ws.target },
    }
    recordOp('capabilities', 'ok')
    emitJson({ ok: true, http: 200, capabilities: caps }, 0, control)
  }

  // 2. Lookup (read-only)
  if (isLookup) {
    if (!isBodyStdin || !key || !KEY_RE.test(key)) {
      emitJson({ ok: false, code: 'args', error: 'bad lookup args' }, 2, control)
    }
    const stdinBuf = await readAllStdin()
    if (stdinBuf.length >= 3 && stdinBuf[0] === 0xef && stdinBuf[1] === 0xbb && stdinBuf[2] === 0xbf) {
      emitJson({ ok: false, code: 'body', error: 'bom forbidden' }, 2, control)
    }
    let parsed
    try {
      parsed = JSON.parse(stdinBuf.toString('utf8'))
    } catch {
      emitJson({ ok: false, code: 'body', error: 'invalid json' }, 2, control)
    }
    const canonical = JSON.stringify(canonicalize(parsed))
    if (ws.offline) {
      recordOp('lookup', 'offline')
      emitJson({ ok: false, key, code: 'transport', error: 'offline' }, 3, control)
    }
    const wsKey = `${ws.target.workspace_id}:${key}`
    const existingId = ledger.idByWorkspaceKey[wsKey]
    if (!existingId || !ledger.ordersById[existingId]) {
      recordOp('lookup', 'order_not_found')
      emitJson({ ok: false, key, http: 404, cause: 'order_not_found', error: 'not found' }, 4, control)
    }
    const order = ledger.ordersById[existingId]
    if (order.canonicalBody !== canonical) {
      recordOp('lookup', 'key_conflict')
      emitJson({ ok: false, key, http: 409, cause: 'key_conflict', error: 'key conflict' }, 4, control)
    }
    const job = evolveOrder(order)
    recordOp('lookup', `found_${job.state}`)
    const out = {
      ok: job.state !== 'failed' && job.state !== 'rejected' && job.state !== 'unknown',
      key,
      http: 200,
      id: job.id,
      release: job.release,
      state: job.state,
      ready: job.state === 'delivered',
      job,
      ...(job.recordedState ? { recordedState: job.recordedState } : {}),
    }
    emitJson(out, out.ok ? 0 : 5, control)
  }

  // 3. Submit
  if (isBodyStdin && isSubmitOnly) {
    if (!key || !KEY_RE.test(key)) {
      emitJson({ ok: false, code: 'key', error: 'bad key' }, 2, control)
    }
    const stdinBuf = await readAllStdin()
    if (stdinBuf.length >= 3 && stdinBuf[0] === 0xef && stdinBuf[1] === 0xbb && stdinBuf[2] === 0xbf) {
      emitJson({ ok: false, code: 'body', error: 'bom forbidden' }, 2, control)
    }
    let parsed
    try {
      parsed = JSON.parse(stdinBuf.toString('utf8'))
    } catch {
      emitJson({ ok: false, code: 'body', error: 'invalid json' }, 2, control)
    }
    const canonical = JSON.stringify(canonicalize(parsed))
    if (ws.offline) {
      recordOp('submit', 'offline')
      emitJson({ ok: false, key, code: 'transport', error: 'offline' }, 3, control)
    }
    if (control.authError) {
      recordOp('submit', `http_${control.authError}`)
      emitJson({ ok: false, key, http: control.authError, cause: 'unauthorized', error: 'unauthorized' }, 4, control)
    }
    if (ws.noRelease) {
      recordOp('submit', 'no_release')
      emitJson({ ok: false, key, http: 409, cause: 'no_release', error: 'no release' }, 4, control)
    }

    const wsKey = `${ws.target.workspace_id}:${key}`
    const existingId = ledger.idByWorkspaceKey[wsKey]
    if (existingId && ledger.ordersById[existingId]) {
      const existing = ledger.ordersById[existingId]
      if (existing.canonicalBody !== canonical) {
        recordOp('submit', 'key_conflict')
        emitJson({ ok: false, key, http: 409, cause: 'key_conflict', error: 'key conflict' }, 4, control)
      }
      const job = evolveOrder(existing)
      recordOp('submit', 'idempotent_200')
      const ok = job.state !== 'failed' && job.state !== 'rejected' && job.state !== 'unknown'
      emitJson({
        ok, key, http: 200, id: job.id, release: job.release, state: job.state,
        ready: job.state === 'delivered', job,
        ...(job.recordedState ? { recordedState: job.recordedState } : {}),
      }, ok ? 0 : 5, control)
    }

    if (ws.legacyOnly || control.submitFault === '409-schema-unavailable') {
      recordOp('submit', 'schema_unavailable')
      emitJson({ ok: false, key, http: 409, cause: 'schema_unavailable', error: 'schema unavailable' }, 4, control)
    }
    if (control.submitFault === '409-target-changed' || !sameTarget(parsed.target, ws.target)) {
      recordOp('submit', 'target_changed')
      emitJson({ ok: false, key, http: 409, cause: 'target_changed', error: 'target changed' }, 4, control)
    }
    if (control.submitFault === '429-budget') {
      recordOp('submit', 'budget')
      emitJson({ ok: false, key, http: 429, cause: 'budget', error: 'budget' }, 4, control)
    }
    if (control.submitFault === '503') {
      recordOp('submit', 'http_503')
      emitJson({ ok: false, key, http: 503, cause: 'intake', error: 'intake unavailable' }, 4, control)
    }
    if (control.submitFault === '422') {
      recordOp('submit', 'invalid_request')
      emitJson({ ok: false, key, http: 422, cause: 'invalid_request', error: 'invalid request' }, 2, control)
    }

    // Accept new order into external ledger
    let order
    if (control.sequenceOverride) {
      const seq = control.sequenceOverride
      delete control.sequenceOverride
      atomicWriteJson(controlPath, control)
      order = {
        id: seq.submitJob.id,
        workspaceId: seq.submitJob.target.workspace_id,
        key,
        canonicalBody: canonical,
        target: { ...seq.submitJob.target },
        job: JSON.parse(JSON.stringify(seq.submitJob)),
        pngBase64: seq.pngBase64,
        statusScript: [seq.lookupJob, seq.statusJob],
        statusCursor: 0,
        createdAtMs: nowMs,
        delayMs: 0,
        dropReceipt: Boolean(seq.dropSubmitReceipt),
      }
    } else {
      const id = nodeCrypto.randomBytes(16).toString('hex')
      const pngBase64 = control.pngBase64 || DEFAULT_PNG_B64
      const delayMs = typeof control.realDelayMs === 'number'
        ? control.realDelayMs
        : typeof control.delayMs === 'number'
          ? control.delayMs
          : 0
      const immediate = Boolean(control.submitImmediateTerminal) && delayMs === 0
      let job
      if (immediate) {
        const term = control.terminalState || 'delivered'
        if (term === 'delivered') {
          const buf = Buffer.from(pngBase64, 'base64')
          job = makeJob(id, ws.target, 'delivered', buf, readPngDimensions(buf), nowIso)
        } else if (term === 'failed-recorded-delivered') {
          job = makeJob(id, ws.target, 'failed', null, { code: 'file_missing', recordedState: 'delivered' }, nowIso)
        } else {
          job = makeJob(id, ws.target, term, null, { code: term }, nowIso)
        }
      } else {
        job = makeJob(id, ws.target, 'queued', null, null, nowIso)
      }
      order = {
        id,
        workspaceId: ws.target.workspace_id,
        key,
        canonicalBody: canonical,
        target: { ...ws.target },
        job,
        pngBase64,
        terminalState: control.terminalState || 'delivered',
        createdAtMs: nowMs,
        delayMs,
        dropReceipt: control.submitFault === 'drop-receipt',
      }
    }

    ledger.ordersById[order.id] = order
    ledger.idByWorkspaceKey[wsKey] = order.id
    ledger.counters.accepted = (ledger.counters.accepted || 0) + 1
    recordOp('submit', order.dropReceipt ? 'accepted_dropped_receipt' : `accepted_${order.job.state}`)

    if (order.dropReceipt) {
      emitJson({ ok: false, key, code: 'transport', error: 'connection lost after accept' }, 3, control)
    }

    const ok = order.job.state !== 'failed' && order.job.state !== 'rejected' && order.job.state !== 'unknown'
    emitJson({
      ok,
      key,
      http: 202,
      id: order.id,
      release: order.job.release,
      state: order.job.state,
      ready: order.job.state === 'delivered',
      job: order.job,
      ...(order.job.recordedState ? { recordedState: order.job.recordedState } : {}),
    }, ok ? 0 : 5, control)
  }

  // 4. Status
  if (statusId) {
    if (!ID_RE.test(statusId)) {
      emitJson({ ok: false, code: 'id', error: 'bad id' }, 2, control)
    }
    if (ws.offline) {
      recordOp('status', 'offline')
      emitJson({ ok: false, id: statusId, code: 'transport', error: 'offline' }, 3, control)
    }
    const order = ledger.ordersById[statusId]
    if (!order || order.workspaceId !== ws.target.workspace_id) {
      recordOp('status', 'not_found')
      emitJson({ ok: false, id: statusId, http: 404, cause: 'not_found', error: 'not found' }, 4, control)
    }
    const job = evolveOrder(order)
    recordOp('status', job.state)
    const ok = job.state !== 'failed' && job.state !== 'rejected' && job.state !== 'unknown'
    emitJson({
      ok, id: job.id, http: 200, release: job.release, state: job.state,
      ready: job.state === 'delivered', job,
      ...(job.recordedState ? { recordedState: job.recordedState } : {}),
    }, ok ? 0 : 5, control)
  }

  // 5. Image
  if (imageId) {
    if (!ID_RE.test(imageId) || !outPath || !outPath.toLowerCase().endsWith('.png')) {
      emitJson({ ok: false, code: 'args', error: 'bad image args' }, 2, control)
    }
    if (fs.existsSync(outPath)) {
      emitJson({ ok: false, id: imageId, code: 'exists', error: 'file already exists' }, 2, control)
    }
    if (ws.offline) {
      recordOp('image', 'offline')
      emitJson({ ok: false, id: imageId, code: 'transport', error: 'offline' }, 3, control)
    }
    const order = ledger.ordersById[imageId]
    if (!order || order.workspaceId !== ws.target.workspace_id) {
      recordOp('image', 'not_found')
      emitJson({ ok: false, id: imageId, http: 404, cause: 'not_found', error: 'not found' }, 4, control)
    }
    const job = evolveOrder(order)
    if (job.state !== 'delivered') {
      recordOp('image', `not_delivered_${job.state}`)
      emitJson({ ok: false, id: imageId, http: 409, cause: 'not_delivered', state: job.state, job }, 4, control)
    }
    if (control.imageFault === '410-missing') {
      recordOp('image', '410_missing')
      emitJson({ ok: false, id: imageId, http: 410, cause: 'file_missing', recordedState: 'delivered', error: 'gone' }, 4, control)
    }
    const pngBuf = Buffer.from(order.pngBase64 || DEFAULT_PNG_B64, 'base64')
    if (control.imageFault === 'corrupt-png') {
      const broken = Buffer.from(pngBuf)
      broken[broken.length - 1] ^= 0xff
      fs.writeFileSync(outPath, broken)
      recordOp('image', 'corrupt_png')
      emitJson({
        ok: true, http: 200, id: job.id, release: job.release, state: 'delivered', job,
        path: outPath, width: job.width, height: job.height, bytes: job.bytes, sha256: job.sha256,
      }, 0, control)
    }
    if (control.imageFault === 'wrong-path') {
      const wrongPath = path.join(path.dirname(outPath), `wrong-${path.basename(outPath)}`)
      fs.writeFileSync(wrongPath, pngBuf)
      recordOp('image', 'wrong_path')
      emitJson({
        ok: true, http: 200, id: job.id, release: job.release, state: 'delivered', job,
        path: wrongPath, width: job.width, height: job.height, bytes: job.bytes, sha256: job.sha256,
      }, 0, control)
    }
    fs.writeFileSync(outPath, pngBuf)
    recordOp('image', 'ok')
    emitJson({
      ok: true, http: 200, id: job.id, release: job.release, state: 'delivered', job,
      path: outPath, width: job.width, height: job.height, bytes: job.bytes, sha256: job.sha256,
    }, 0, control)
  }

  emitJson({ ok: false, code: 'args', error: 'unsupported flags' }, 2, control)
}

main().catch(err => {
  try {
    writeStdoutSync(JSON.stringify({ ok: false, code: 'internal', error: String(err && err.message || err) }) + '\n')
  } catch { /* ignore */ }
  process.exit(7)
})
