// Disposable in-memory index for the design note. No user data, Electron or model.
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { DatabaseSync } from 'node:sqlite'

const db = new DatabaseSync(':memory:')
db.exec(`
  CREATE TABLE ref (
    scope INTEGER, entity INTEGER, day INTEGER, seq INTEGER, offset INTEGER,
    PRIMARY KEY(scope, entity, day, seq)
  ) WITHOUT ROWID;
  CREATE TABLE pending (
    scope INTEGER, id INTEGER, due INTEGER, PRIMARY KEY(scope, id)
  ) WITHOUT ROWID;
  CREATE INDEX due_time ON pending(scope, due, id);
`)
const insert = db.prepare('INSERT INTO ref VALUES (1, ?, ?, ?, ?)')
const plan = db.prepare('INSERT INTO pending VALUES (1, ?, ?)')
const firstSql = 'SELECT * FROM ref WHERE scope = 1 AND entity = ? ORDER BY day, seq LIMIT 1'
const latestSql = 'SELECT * FROM ref WHERE scope = 1 AND entity = ? AND day <= ? ORDER BY day DESC, seq DESC LIMIT 8'
const dueSql = 'SELECT * FROM pending WHERE scope = 1 AND due <= ? ORDER BY due, id LIMIT 16'
const first = db.prepare(firstSql), latest = db.prepare(latestSql), due = db.prepare(dueSql)
const steps = [firstSql, latestSql, dueSql].map(sql =>
  db.prepare('EXPLAIN QUERY PLAN ' + sql).all(...Array(sql.split('?').length - 1).fill(1)).map(r => r.detail))
console.log(JSON.stringify(steps))
for (const step of steps.flat()) assert.match(step, /^SEARCH /)

for (let day = 1; day <= 3650; day++) {
  // One recurring place, 15 rotating entities and one outstanding date per day.
  for (let i = 0; i < 16; i++) insert.run(i ? (day * 15 + i) % 1000 + 1 : 0, day, i + 2, i * 1024)
  plan.run(day, day + 3650)
  if (![365, 1825, 3650].includes(day)) continue
  const read = () => [first.get(0), latest.all(0, day), due.all(day + 3650)]
  const [oldest, recent, deadlines] = read()
  assert.equal(oldest.day, 1)
  assert.deepEqual(recent.map(r => r.day), Array.from({ length: 8 }, (_, i) => day - i))
  assert.equal(deadlines.length, 16)
  for (let i = 0; i < 100; i++) read()
  const timings = []
  for (let i = 0; i < 2000; i++) {
    const start = performance.now()
    read()
    timings.push(performance.now() - start)
  }
  timings.sort((a, b) => a - b)
  const bytes = db.prepare('PRAGMA page_count').get().page_count * db.prepare('PRAGMA page_size').get().page_size
  console.log(JSON.stringify({ day, refs: day * 16, pending: day, bytes, p95Ms: +timings[1899].toFixed(4) }))
}
db.close()
