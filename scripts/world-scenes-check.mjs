import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

const files = [
  'tests/unit/artifact-budget.test.ts',
  'tests/unit/artifact-hub.test.ts',
  'tests/unit/world-scenes.test.ts',
  'tests/unit/world-scenes-service.test.ts',
  'tests/unit/world-scenes-history.test.ts',
]

const res = spawnSync(
  process.execPath,
  [resolve(import.meta.dirname, '../node_modules/vitest/vitest.mjs'), 'run', ...files],
  { cwd: resolve(import.meta.dirname, '..'), stdio: 'inherit', windowsHide: true },
)

process.exitCode = res.status ?? 1
