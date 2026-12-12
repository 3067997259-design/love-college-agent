import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'

it.skipIf(!process.env.LCA_TEST_PYTHON)('checks Python HMAC, replay, framing and mapping journals without Student Hub', () => {
  const result = spawnSync(process.execPath, [resolve('scripts/campus-protocol-check.mjs')], { encoding: 'utf8', windowsHide: true, timeout: 35000 })
  expect(result.error).toBeUndefined()
  expect(result.status, result.stderr + result.stdout).toBe(0)
}, 40000)
