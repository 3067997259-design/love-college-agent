// Opt-in local inspection of a closed trial. No network, snapshots, model config or edits.
// Output only fixed counters and numeric timings. Never print a raw exception or a row.
import { createReadStream } from 'node:fs'
import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

async function regular(path, directory = false) {
  const info = await lstat(path)
  if (info.isSymbolicLink() || !(directory ? info.isDirectory() : info.isFile() && info.nlink === 1)) throw Error()
  return info
}

async function scan(path, consume) {
  const before = await regular(path)
  const stream = createReadStream(path, { encoding: 'utf8' })
  const lines = createInterface({ input: stream, crlfDelay: Infinity })
  try {
    for await (const line of lines) {
      if (!line) continue
      const row = JSON.parse(line)
      if (row.version !== 1 || !Number.isSafeInteger(row.atMs) || row.atMs < 0) throw Error()
      consume(row)
    }
  } finally {
    lines.close()
    stream.destroy()
  }
  const after = await regular(path)
  if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) throw Error()
  return after.size
}

export async function summarize(book) {
  await regular(book, true)
  const journals = join(book, 'journals')
  const resources = join(book, 'runtime-resources')
  await regular(journals, true)
  await regular(resources, true)
  const days = new Map()
  function day(key) {
    if (!days.has(key)) days.set(key, {
      day: key, pages: 0, journalBytes: 0, userTurns: 0, completedTurns: 0, abortedTurns: 0,
      otherStops: 0, retries: 0, gapSettlements: 0, memorySuccesses: 0, memoryFailures: 0,
      jointStarts: 0, joins: 0, leaves: 0, jointReturns: 0, jointObservations: 0,
      reservations: 0, workUnits: 0, autonomousUnits: 0, elapsed: [],
    })
    return days.get(key)
  }
  for (const owner of await readdir(journals)) {
    if (!/^[0-9a-f]{64}$/.test(owner)) continue
    const folder = join(journals, owner)
    await regular(folder, true)
    const turns = new Map()
    // A delta repeats the trip so far. Count new edges and evidence once, on
    // the day they were recorded. Never output identifiers, places or text.
    const participation = new Map()
    for (const file of (await readdir(folder)).sort()) {
      if (!/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(file)) continue
      const stats = day(file.slice(0, 10))
      stats.pages++
      stats.journalBytes += await scan(join(folder, file), row => {
        if (typeof row.type !== 'string') throw Error()
        if (row.type === 'turn/start' && row.trigger === 'user') {
          stats.userTurns++
          turns.set(row.turnId, { stats, start: row.atMs })
        }
        if (row.type === 'turn/end' && turns.has(row.turnId)) {
          const { stats: origin, start } = turns.get(row.turnId)
          turns.delete(row.turnId)
          if (row.reason === 'completed') {
            origin.completedTurns++
            if (row.atMs >= start) origin.elapsed.push(row.atMs - start)
          } else if (row.reason === 'aborted') origin.abortedTurns++
          else origin.otherStops++
        }
        if (row.type === 'life/delta' && row.calendar?.kind === 'gap') stats.gapSettlements++
        if (row.type === 'life/delta') for (const trip of row.patch?.outings ?? []) {
          if (!trip.attendance || typeof trip.id !== 'string') continue
          for (const [index, interval] of trip.attendance.entries()) {
            if (interval.actorId !== 'user') continue
            const key = trip.id + ':' + index
            const previous = participation.get(key)
            if (!previous && interval.arrival === 'departure') stats.jointStarts++
            if (!previous && interval.arrival === 'join') stats.joins++
            if (!previous?.ended && interval.end === 'leave') stats.leaves++
            if (!previous?.ended && interval.end === 'return') stats.jointReturns++
            const seen = Math.max(previous?.seen ?? 0, interval.witnessedIds.length)
            stats.jointObservations += seen - (previous?.seen ?? 0)
            participation.set(key, { ended: previous?.ended || !!interval.end, seen })
          }
        }
        if (row.type === 'memory/operation' && row.status === 'success') stats.memorySuccesses++
        if (row.type === 'memory/operation' && row.status === 'failed') stats.memoryFailures++
        if (row.type === 'model/attempt' && row.status === 'retry') stats.retries++
      })
    }
  }
  // Same 04:00 UTC+8 boundary as the model ledger. Reservations are not invoices.
  await scan(join(resources, 'usage.jsonl'), row => {
    if (row.kind !== 'model') return
    if (!Number.isSafeInteger(row.units) || row.units < 1 || !['work', 'autonomous'].includes(row.bucket)) throw Error()
    const stats = day(new Date(row.atMs + 4 * 3600000).toISOString().slice(0, 10))
    stats.reservations++
    if (row.bucket === 'work') stats.workUnits += row.units
    else stats.autonomousUnits += row.units
  })
  return Array.from(days.keys()).sort().map(key => {
    const { elapsed, ...stats } = days.get(key)
    elapsed.sort((a, b) => a - b)
    return { ...stats, medianCompletedMs: elapsed.length ? elapsed[Math.floor((elapsed.length - 1) / 2)] / 2 + elapsed[Math.floor(elapsed.length / 2)] / 2 : null }
  })
}

if (import.meta.main) {
  try {
    const rows = await summarize(join(import.meta.dirname, 'book'))
    if (!rows.length) console.log('试用书里还没有可统计的日页。')
    else {
      console.log('本机试用概况，含撤回前的历史记录。耗时含工具和等待，预留单位不等于实际费用。')
      for (const r of rows) {
        console.log(r.day + '  日页 ' + r.pages + '  日志 ' + r.journalBytes + ' 字节  空档结算 ' + r.gapSettlements)
        console.log('  一起出发 ' + r.jointStarts + '  中途会合 ' + r.joins + '  先行离开 ' + r.leaves + '  一起回来 ' + r.jointReturns + '  共同见闻 ' + r.jointObservations)
        console.log('  用户回合 ' + r.userTurns + '  完成 ' + r.completedTurns + '  取消 ' + r.abortedTurns + '  其他中止 ' + r.otherStops + '  完成耗时中位数 ' + (r.medianCompletedMs ?? '—') + ' ms')
        console.log('  记忆操作成功 ' + r.memorySuccesses + '  失败 ' + r.memoryFailures + '  模型重试 ' + r.retries + '  预留记录 ' + r.reservations + '  工作 ' + r.workUnits + '  自主 ' + r.autonomousUnits)
      }
    }
  } catch {
    console.error('试用资料尚未建立、仍在写入或未通过检查。请在正常退出试用版后查看。')
    process.exitCode = 1
  }
}
