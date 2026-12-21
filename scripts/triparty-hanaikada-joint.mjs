import { spawn } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'vite'

const repoRoot = resolve(import.meta.dirname, '..')
const atelierInstallRoot = resolve(process.env.LCA_ATELIER_ROOT ?? join(repoRoot, '..', 'LCA-Atelier'))
const entelecheiaEsm = resolve(repoRoot, '..', 'LCA-Entelecheia', 'dist', 'esm', 'index.js')
const bundleDir = mkdtempSync(join(realpathSync.native(tmpdir()), 'lca-triparty-bundle-'))

try {
  await build({
    configFile: false,
    logLevel: 'error',
    resolve: {
      alias: {
        'lca-entelecheia': entelecheiaEsm,
      },
    },
    ssr: {
      noExternal: ['lca-entelecheia'],
    },
    build: {
      ssr: resolve(import.meta.dirname, 'fixtures/triparty-hanaikada-probe.ts'),
      outDir: bundleDir,
      emptyOutDir: false,
      minify: false,
      rollupOptions: {
        output: {
          entryFileNames: 'probe.mjs',
          paths: Object.fromEntries(['zod', 'better-sqlite3'].map((name) => [name, import.meta.resolve(name)])),
        },
      },
    },
  })

  const electronExe = resolve(repoRoot, 'node_modules/electron/dist/electron.exe')
  const child = spawn(electronExe, [join(bundleDir, 'probe.mjs'), repoRoot, atelierInstallRoot], {
    cwd: repoRoot,
    stdio: 'inherit',
    windowsHide: true,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
    },
  })
  const code = await new Promise((done) => child.once('exit', done))
  process.exitCode = code ?? 1
} finally {
  rmSync(bundleDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
