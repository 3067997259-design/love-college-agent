import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

// A Windows runner may expose its temp directory through a short path. Use
// the physical parent for fixtures so the app's exact-path checks stay intact.
const temp = realpathSync.native(tmpdir())
export default defineConfig({
  resolve: {
    alias: {
      'lca-entelecheia': resolve('../LCA-Entelecheia/dist/esm/index.js'),
    },
  },
  test: {
    environment: 'node', include: ['tests/unit/**/*.test.ts', 'tests/unit/**/*.test.tsx'], maxWorkers: 2,
    env: { TMP: temp, TEMP: temp, TMPDIR: temp },
  },
})
