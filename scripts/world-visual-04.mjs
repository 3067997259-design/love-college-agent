// Prepare new local rehearsal materials, or check ONE independently supplied
// record set under this checkout. Neither mode has a real renderer client.
import { build } from 'vite'
import { closeSync, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync,
  realpathSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { reviewPage } from './visual-preflight-page.mjs'

const root = realpathSync.native(resolve(import.meta.dirname, '..'))
const entry = join(root, 'scripts', 'fixtures', 'visual-rehearsal.ts')
const check = predicate => { if (!predicate) throw Error('INVALID_LOCAL_REHEARSAL') }
function directory(path, create = false) {
  if (create && !existsSync(path)) mkdirSync(path)
  const stat = lstatSync(path)
  check(stat.isDirectory() && !stat.isSymbolicLink() && realpathSync.native(path) === path)
  return path
}
function checkedFile(path, bytes) {
  const prior = lstatSync(path)
  check(prior.isFile() && prior.nlink === 1 && !prior.isSymbolicLink() && realpathSync.native(path) === path &&
    prior.size > 0 && prior.size <= bytes)
  const fd = openSync(path, 'r')
  try {
    const now = fstatSync(fd)
    check(now.isFile() && now.dev === prior.dev && now.ino === prior.ino && now.nlink === 1 && now.size === prior.size)
    const raw = readFileSync(fd)
    check(raw.length === prior.size)
    return raw
  } finally { closeSync(fd) }
}
function review(folder, inspect) {
  const input = directory(join(folder, 'review'))
  const json = (name, optional = false) => {
    const file = join(input, name + '.json')
    if (optional && !existsSync(file)) return undefined
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(checkedFile(file, name === 'order' ? 524288 : 16384)))
  }
  const result = inspect({ expected: json('expected'), order: json('order'), acceptance: json('accepted', true),
    status: json('status', true), delivery: json('delivery', true), picture: () => checkedFile(join(input, 'candidate.png'), 16 * 1024 * 1024) })
  console.log(JSON.stringify(result))
  if (result.code !== 'verified-files') process.exitCode = 2
}

async function withFixtures(fn) {
  const temp = directory(mkdtempSync(join(realpathSync.native(tmpdir()), 'lca-v04-')))
  const built = join(temp, 'probe.mjs')
  try {
    const output = await build({ configFile: false, envFile: false, logLevel: 'error', publicDir: false, build: {
      ssr: entry, write: false, minify: false,
      rollupOptions: { output: { codeSplitting: false, paths: { zod: import.meta.resolve('zod') } } },
    } })
    const chunks = output.output.filter(row => row.type === 'chunk')
    check(chunks.length === 1)
    writeFileSync(built, chunks[0].code, { flag: 'wx' })
    await fn(await import(pathToFileURL(built).href))
  } finally {
    directory(temp)
    if (existsSync(built)) unlinkSync(built)
    rmdirSync(temp)
  }
}
async function main() {
  const args = process.argv.slice(2)
  if (args[0] === '--') args.shift()
  const readOnly = args.length === 2 && args[0] === '--check' && /^v04-[a-zA-Z0-9]{6}$/.test(args[1])
  check(args.length === 0 || readOnly)
  const results = directory(join(root, 'test-results'), !readOnly)
  const base = directory(join(results, 'visual-persist-02'), !readOnly)
  await withFixtures(async ({ rehearsalKit, rehearse, inspectRehearsal }) => {
    if (readOnly) return review(directory(join(base, args[1])), inspectRehearsal)
    const kit = rehearsalKit()
    const result = await rehearse(kit)
    const folder = directory(mkdtempSync(join(base, 'v04-')))
    const requests = directory(join(folder, 'requests'), true)
    directory(join(folder, 'review'), true)
    const write = (file, bytes) => {
      writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 })
      check(checkedFile(file, 1024 * 1024).equals(Buffer.from(bytes)))
    }
    for (const card of kit.cards) {
      check(/^[a-z-]{1,24}$/.test(card.id))
      write(join(requests, card.id + '.json'), JSON.stringify(card.payload))
    }
    write(join(folder, 'manifest.json'), JSON.stringify(kit, null, 2) + '\n')
    write(join(folder, 'simulation.json'), JSON.stringify(result, null, 2) + '\n')
    write(join(folder, 'expected.template.json'), JSON.stringify({ version: 'lca.v04-review/1', kitHash: kit.kitHash, caseId: kit.cards[0].id,
      expectedRelease: null, expectedBodyHash: kit.cards[0].bodyHash, expectedKeyHash: null, maxActions: 0, reportedActions: null }, null, 2) + '\n')
    write(join(folder, 'index.html'), reviewPage(kit, result))
    console.log('PASS V04 local rehearsal', JSON.stringify({ kit: folder.slice(base.length + 1), kitHash: kit.kitHash,
      posts: result.newOrders, claims: result.reclaimedByGet, blocked: result.withheld, lost: result.lostAcknowledgements,
      retries: result.retriesAfterLoss, realOrders: result.realOrders, realModelActions: result.realModelActions }))
  })
}
main().catch(error => {
  // The --check inputs may contain private text, local paths or vendor errors.
  const diagnostic = process.argv.includes('--check') ? 'invalid local evidence' : error instanceof Error ? error.name + ' ' + error.message.slice(0, 180) : 'invalid'
  console.error('V04 preflight stopped', diagnostic)
  process.exitCode = 1
})
