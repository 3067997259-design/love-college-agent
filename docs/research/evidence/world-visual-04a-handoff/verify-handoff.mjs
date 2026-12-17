// pnpm test:world-visual-04a-handoff
// Completely standalone offline validator (zero repo imports, zero network/Atelier calls,
// zero absolute author paths). Can be copied into a brand-new empty directory together
// with the handoff kit and executed directly via `node verify-handoff.mjs --dir .`.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const EXPECTED_RC1_HASHES = {
  'atelier-v2-lca-contract/scene-v1.schema.json': '944dd118a2778582c62afa1f166c0cefa7f30735377a6cc62105a06f52ab398a',
  'atelier-v2-lca-contract/job-v1.schema.json': 'f05e6b3411418bb041528f996a6c327a2be32d473893bc067741d75d91a6bee8',
  'atelier-v2-lca-contract/fixtures.json': '9db9b90dd02c95b39b314d44404850986fd89d23df8b8641e76f5719047b708a',
  'extended-vectors.json': '18b1fb3fd0277fbb23f3017a4e9bd5adc7bd91533be5ff82b1904449fab7543f',
}

const REQUIRED_KIT_FILES = [
  'README-OPERATOR-CARD.md',
  'consumer-result.json',
  'C01-C06-REPORT.md',
  'G01-G08-DIFF.md',
  'SHA256SUMS.txt',
  'verify-handoff.mjs',
]

// Forbidden secret, credential, raw path, or binary-leak patterns
const FORBIDDEN_PATTERNS = [
  { name: 'windows_user_path', re: /[A-Za-z]:\\Users\\[^\\\s"']+/i },
  { name: 'windows_repo_path', re: /[A-Za-z]:\\(?:love,\s*college&agent|lca-wv04a|LCA-Atelier|\.lca-cache)/i },
  { name: 'bearer_token', re: /Authorization\s*:\s*Bearer\s+\S+/i },
  { name: 'raw_bearer_secret', re: /\bBearer\s+[A-Za-z0-9._-]{12,}/i },
  { name: 'api_key_sk', re: /\bsk-[A-Za-z0-9_-]{16,}/ },
  { name: 'private_key_pem', re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { name: 'data_uri_image', re: /data:image\/(?:png|jpeg|webp);base64,/i },
  { name: 'forged_v04b_passed', re: /V04-B\s*已通过\s*[:：]\s*(?:是|通过|true|PASS)/i },
]

const sha256File = p => createHash('sha256').update(readFileSync(p)).digest('hex')

function walkFiles(dir, base = dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) out.push(...walkFiles(full, base))
    else out.push(relative(base, full).replaceAll('\\', '/'))
  }
  return out.sort()
}

export function validateHandoffKit(kitDir) {
  const errors = []
  const absDir = resolve(kitDir)
  if (!existsSync(absDir) || !statSync(absDir).isDirectory()) {
    return { ok: false, errors: ['kit_dir_missing'] }
  }

  // 1. Check required files & reject forbidden binary/save extensions
  const allFiles = walkFiles(absDir)
  for (const req of REQUIRED_KIT_FILES) {
    if (!allFiles.includes(req)) errors.push(`missing_required_file:${req}`)
  }
  for (const f of allFiles) {
    if (/\.(png|jpg|jpeg|webp|lca-save|sqlite|jsonl|env|key|pem)$/i.test(f)) {
      errors.push(`forbidden_artifact_file:${f}`)
    }
  }

  // 2. Verify SHA256SUMS.txt strictly covers every other file with zero drift
  const sumsPath = join(absDir, 'SHA256SUMS.txt')
  if (existsSync(sumsPath)) {
    const lines = readFileSync(sumsPath, 'utf8').trim().split(/\r?\n/).filter(Boolean)
    const listed = new Map()
    for (const line of lines) {
      const m = /^([0-9a-f]{64})\s{2}(.+)$/.exec(line)
      if (!m) { errors.push(`malformed_sha256sum_line:${line}`); continue }
      listed.set(m[2].replaceAll('\\', '/'), m[1])
    }
    const expectedFiles = allFiles.filter(f => f !== 'SHA256SUMS.txt')
    for (const f of expectedFiles) {
      if (!listed.has(f)) errors.push(`unlisted_file_in_sha256sums:${f}`)
      else {
        const actual = sha256File(join(absDir, f))
        if (actual !== listed.get(f)) errors.push(`sha256_mismatch:${f}`)
      }
    }
    for (const f of listed.keys()) {
      if (!expectedFiles.includes(f)) errors.push(`sha256sum_references_missing_file:${f}`)
    }
  }

  // 3. Validate consumer-result.json schema, hashes, counters, and V04-A vs V04-B boundary
  const resultPath = join(absDir, 'consumer-result.json')
  if (existsSync(resultPath)) {
    let doc
    try {
      doc = JSON.parse(readFileSync(resultPath, 'utf8'))
    } catch {
      errors.push('consumer_result_invalid_json')
    }
    if (doc) {
      if (doc.schema_version !== 'lca-consumer-report/1') errors.push('bad_schema_version')
      if (doc.atelier_kit_ref?.contract_edition !== 'M3.0-rc1') errors.push('bad_contract_edition')
      if (doc.atelier_kit_ref?.protocol !== 'atelier.render/1') errors.push('bad_protocol')
      for (const [k, expected] of Object.entries(EXPECTED_RC1_HASHES)) {
        if (doc.atelier_kit_ref?.hashes?.[k] !== expected) errors.push(`rc1_hash_mismatch:${k}`)
      }
      // V04-A MUST be simulated-only with 0 real Atelier/provider calls & 0 cost!
      const env = doc.execution_environment
      if (!env || env.real_atelier_process !== false || env.real_provider_calls !== 0 || env.real_cost_usd !== 0) {
        errors.push('invalid_v04a_execution_environment_or_forged_real_run')
      }
      if (env?.test_boundary !== 'simulated_only') errors.push('invalid_test_boundary')
      // Redaction attestation
      const red = doc.redaction_attestation
      if (!red || red.contains_tokens_or_keys !== false || red.contains_absolute_user_paths !== false || red.contains_private_world_logs_or_images !== false) {
        errors.push('redaction_attestation_failed')
      }
      // Summary counters & C01-C06 consistency
      const sum = doc.summary_counters
      if (!sum || sum.auto_retries !== 0 || sum.unexpected_external_submits !== 0) {
        errors.push('invalid_summary_safety_counters')
      }
      const allowedStatuses = new Set(['通过', '部分通过', '失败', '受阻', '待验'])
      let sumCap = 0, sumSub = 0, sumLkp = 0, sumSts = 0, sumImg = 0
      for (const id of ['C01', 'C02', 'C03', 'C04', 'C05', 'C06']) {
        const c = doc.cases?.[id]
        if (!c) { errors.push(`missing_case:${id}`); continue }
        if (!allowedStatuses.has(c.status)) errors.push(`invalid_case_status:${id}`)
        if (c.status !== '通过') errors.push(`case_not_passed:${id}:${c.status}`)
        if (typeof c.input_digest_sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(c.input_digest_sha256)) {
          errors.push(`invalid_case_digest:${id}`)
        }
        const rc = c.request_counts || {}
        for (const f of ['capabilities', 'submit', 'lookup', 'status', 'image']) {
          if (typeof rc[f] !== 'number' || !Number.isInteger(rc[f]) || rc[f] < 0) {
            errors.push(`invalid_counter:${id}.${f}`)
          }
        }
        sumCap += rc.capabilities || 0
        sumSub += rc.submit || 0
        sumLkp += rc.lookup || 0
        sumSts += rc.status || 0
        sumImg += rc.image || 0
      }
      if (sum?.requests) {
        if (sum.requests.capabilities !== sumCap || sum.requests.submit !== sumSub
          || sum.requests.lookup !== sumLkp || sum.requests.status !== sumSts
          || sum.requests.image !== sumImg) {
          errors.push('summary_counter_sum_mismatch')
        }
      } else {
        errors.push('missing_summary_requests')
      }
      // Three separate verdicts MUST distinguish LCA readiness vs Atelier pending vs V04-B unverified!
      const v = doc.verdicts
      if (!v || v.v04b_passed !== false) {
        errors.push('forged_or_missing_v04b_unverified_verdict')
      }
    }
  }

  // 4. Redaction scan across ALL files in kit (skip verify-handoff.mjs itself since it contains the regex definitions!)
  for (const f of allFiles) {
    if (f === 'verify-handoff.mjs') continue
    const text = readFileSync(join(absDir, f), 'utf8')
    for (const pat of FORBIDDEN_PATTERNS) {
      if (pat.re.test(text)) errors.push(`redaction_violation:${pat.name}:${f}`)
    }
  }

  return { ok: errors.length === 0, errors, checkedFiles: allFiles.length }
}

function runNegativeSelfTest(sourceKitDir) {
  const scratch = mkdtempSync(join(tmpdir(), 'lca-handoff-selftest-'))
  try {
    // 1. Copy into clean empty dir -> MUST PASS
    const cleanCopy = join(scratch, 'clean-valid')
    cpSync(sourceKitDir, cleanCopy, { recursive: true })
    const rValid = validateHandoffKit(cleanCopy)
    assert.equal(rValid.ok, true, `Clean valid copy failed: ${rValid.errors.join(', ')}`)

    // 2. Delete one report file -> MUST REJECT
    const missingCopy = join(scratch, 'neg-missing')
    cpSync(sourceKitDir, missingCopy, { recursive: true })
    unlinkSync(join(missingCopy, 'C01-C06-REPORT.md'))
    const rMissing = validateHandoffKit(missingCopy)
    assert.equal(rMissing.ok, false, 'Deleted report file MUST be rejected')

    // 3. Flip 1 byte in consumer-result.json -> MUST REJECT (SHA-256 mismatch)
    const tamperCopy = join(scratch, 'neg-tamper')
    cpSync(sourceKitDir, tamperCopy, { recursive: true })
    const pJson = join(tamperCopy, 'consumer-result.json')
    const orig = readFileSync(pJson, 'utf8')
    writeFileSync(pJson, orig + ' ', 'utf8')
    const rTamper = validateHandoffKit(tamperCopy)
    assert.equal(rTamper.ok, false, '1-byte tamper MUST be rejected')
    assert.ok(rTamper.errors.some(e => e.startsWith('sha256_mismatch:')), 'Tamper must trigger sha256_mismatch')

    // 4. Forge V04-B passed (even after updating SHA256SUMS!) -> MUST REJECT
    const forgeCopy = join(scratch, 'neg-forge')
    cpSync(sourceKitDir, forgeCopy, { recursive: true })
    const fPath = join(forgeCopy, 'consumer-result.json')
    const forged = JSON.parse(readFileSync(fPath, 'utf8'))
    forged.verdicts.v04b_passed = true
    forged.execution_environment.real_atelier_process = true
    writeFileSync(fPath, JSON.stringify(forged, null, 2) + '\n', 'utf8')
    regenerateSums(forgeCopy)
    const rForge = validateHandoffKit(forgeCopy)
    assert.equal(rForge.ok, false, 'Forged V04-B pass MUST be rejected')

    // 5. Inject secret token / Windows user path (even after updating SHA256SUMS!) -> MUST REJECT
    const secretCopy = join(scratch, 'neg-secret')
    cpSync(sourceKitDir, secretCopy, { recursive: true })
    const mdPath = join(secretCopy, 'G01-G08-DIFF.md')
    writeFileSync(mdPath, readFileSync(mdPath, 'utf8') + '\nLeaked: C:\\Users\\alice\\secret Bearer tok_1234567890abcdef\n', 'utf8')
    regenerateSums(secretCopy)
    const rSecret = validateHandoffKit(secretCopy)
    assert.equal(rSecret.ok, false, 'Leaked path/token MUST be rejected')
    assert.ok(rSecret.errors.some(e => e.startsWith('redaction_violation:')), 'Leak must trigger redaction_violation')

    return {
      validPassed: true,
      missingRejected: rMissing.errors,
      tamperRejected: rTamper.errors,
      forgedRejected: rForge.errors,
      secretLeakRejected: rSecret.errors,
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

function regenerateSums(dir) {
  const files = walkFiles(dir).filter(f => f !== 'SHA256SUMS.txt')
  const lines = files.map(f => `${sha256File(join(dir, f))}  ${f}`)
  writeFileSync(join(dir, 'SHA256SUMS.txt'), lines.join('\n') + '\n', 'utf8')
}

// CLI entrypoint
const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
if (isMain) {
  const getArg = name => {
    const idx = process.argv.indexOf(name)
    return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : null
  }
  const scriptDir = dirname(fileURLToPath(import.meta.url))
  const defaultKitDir = existsSync(join(scriptDir, 'consumer-result.json'))
    ? scriptDir
    : resolve(scriptDir, '..', 'docs', 'research', 'evidence', 'world-visual-04a-handoff')
  const kitDir = resolve(getArg('--dir') || defaultKitDir)
  const skipSelfTest = process.argv.includes('--no-self-test')

  const check = validateHandoffKit(kitDir)
  if (!check.ok) {
    console.error('FAIL handoff validation:', check.errors)
    process.exit(1)
  }
  if (!skipSelfTest) {
    const neg = runNegativeSelfTest(kitDir)
    console.log('PASS handoff validator + clean-dir negative self-test (valid/missing/tamper/forged/secret):', {
      checkedFiles: check.checkedFiles,
      negativesPassed: 4,
      sampleErrors: {
        missing: neg.missingRejected[0],
        tamper: neg.tamperRejected[0],
        forged: neg.forgedRejected[0],
        secret: neg.secretLeakRejected[0],
      },
    })
  } else {
    console.log(`PASS handoff validation (${check.checkedFiles} files verified, 0 redaction violations)`)
  }
}
