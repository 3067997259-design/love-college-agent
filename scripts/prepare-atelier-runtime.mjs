// Prepares the bundled LCA-Atelier runtime shipped alongside Love, College & Agent (atelier/runtime):
// 1. Copies the isolated embedded Python interpreter, pinned NodeTool runtime (verbatim so bridge.py's
//    cryptographic tree_sha256 lock passes), v2-p07/v2 source, and atelier-edition.json.
// 2. Exports a sanitized, zero-secret, DPAPI-free V3 seed bundle (4-layer workflow draft, watercolor skill,
//    disabled official-endpoint placeholder slots, and approved Layer 2/3 Taozi + Qingxi + Library assets).
// 3. Verifies bridge.verify_runtime(), zero secrets, zero DPAPI blobs, zero SQLite databases, and writes THIRD_PARTY_NOTICES.txt.
// Usage: node scripts/prepare-atelier-runtime.mjs [--reuse-if-present]

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, extname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const reuseIfPresent = process.argv.includes('--reuse-if-present')
const targetRoot = join(root, 'atelier', 'runtime')
const sourceRoot = resolve(process.env.LCA_ATELIER_ROOT ?? join(root, '..', 'LCA-Atelier'))

const targetPython = join(targetRoot, 'v2-p07', '.local', 'atelier-v2', 'runtime', 'python', 'python.exe')
const targetNodetool = join(targetRoot, 'v2-p07', '.local', 'atelier-v2', 'runtime', 'nodetool', 'node.exe')
const targetRenderPy = join(targetRoot, 'v2-p07', 'v2', 'render.py')
const targetBootstrapPy = join(targetRoot, 'seed', 'seed_bootstrap.py')
const targetManifest = join(targetRoot, 'seed', 'seed-manifest.json')
const targetNotices = join(targetRoot, 'THIRD_PARTY_NOTICES.txt')

function sha256Bytes(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

function verifySanitizedTree(baseDir, lockedNodetoolDir) {
  const forbiddenExt = new Set(['.dpapi', '.sqlite', '.sqlite-wal', '.sqlite-shm', '.sqlite-journal'])
  const trimCodeExt = new Set(['.pyc', '.pyo'])
  const forbiddenNames = new Set(['instance.json', 'instance.lock', 'workspace.json', 'provider-vault'])
  // Reject real API key prefixes while allowing code regex literals inside wire_formats.py
  const secretValueRe = /\b(?:sk-(?:proj|live)-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9]{24,}|AIza[0-9A-Za-z_-]{32,})\b/
  const normLocked = resolve(lockedNodetoolDir).toLowerCase()

  let fileCount = 0
  let totalBytes = 0

  const walk = (dir) => {
    const inLockedNodetool = resolve(dir).toLowerCase().startsWith(normLocked)
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      const rel = relative(baseDir, full)
      if (!inLockedNodetool && forbiddenNames.has(entry.name)) {
        throw new Error(`FORBIDDEN_ATELIER_ARTIFACT: ${rel}`)
      }
      const st = lstatSync(full)
      if (st.isSymbolicLink()) {
        throw new Error(`FORBIDDEN_ATELIER_SYMLINK: ${rel}`)
      }
      if (entry.isDirectory()) {
        if (!inLockedNodetool && (entry.name === '__pycache__' || entry.name === 'tests' || entry.name === '.pytest_cache')) {
          rmSync(full, { recursive: true, force: true })
          continue
        }
        walk(full)
      } else if (entry.isFile()) {
        const ext = extname(entry.name).toLowerCase()
        if (forbiddenExt.has(ext)) {
          throw new Error(`FORBIDDEN_ATELIER_DB_OR_DPAPI: ${rel}`)
        }
        if (!inLockedNodetool && trimCodeExt.has(ext)) {
          rmSync(full, { force: true })
          continue
        }
        fileCount += 1
        totalBytes += st.size
        if (!inLockedNodetool && /\.(json|py|txt|md|yml|yaml|toml|cfg|ini)$/i.test(entry.name)) {
          const text = readFileSync(full, 'utf8')
          if (secretValueRe.test(text)) {
            throw new Error(`POTENTIAL_SECRET_IN_BUNDLED_ATELIER: ${rel}`)
          }
        }
      }
    }
  }
  walk(baseDir)
  return { fileCount, totalBytes }
}

function verifyBridgeLock(pythonExe, v2Dir) {
  const checkRes = spawnSync(
    pythonExe,
    [
      '-I',
      '-B',
      '-X',
      'utf8',
      '-c',
      'import sys; sys.path.insert(0, sys.argv[1]); from atelier2 import bridge; print(bridge.verify_runtime())',
      v2Dir,
    ],
    { encoding: 'utf8', windowsHide: true },
  )
  if (checkRes.status !== 0) {
    throw new Error(`ATELIER_BRIDGE_LOCK_FAILED: ${checkRes.stderr || checkRes.stdout}`)
  }
  return checkRes.stdout.trim()
}

const dstProductRoot = join(targetRoot, 'v2-p07')
const dstPythonDir = join(dstProductRoot, '.local', 'atelier-v2', 'runtime', 'python')
const dstNodetoolDir = join(dstProductRoot, '.local', 'atelier-v2', 'runtime', 'nodetool')
const dstV2Dir = join(dstProductRoot, 'v2')

if (
  reuseIfPresent &&
  existsSync(targetPython) &&
  existsSync(targetNodetool) &&
  existsSync(targetRenderPy) &&
  existsSync(targetManifest) &&
  existsSync(targetNotices)
) {
  cpSync(join(root, 'scripts', 'atelier-seed-bootstrap.py'), targetBootstrapPy, { force: true })
  const bridgeLock = verifyBridgeLock(targetPython, dstV2Dir)
  const stats = verifySanitizedTree(targetRoot, dstNodetoolDir)
  const manifestSha256 = sha256Bytes(readFileSync(targetManifest))
  console.log(
    JSON.stringify(
      {
        reused: true,
        bridgeLock,
        files: stats.fileCount,
        megabytes: Math.round((stats.totalBytes / 1048576) * 10) / 10,
        seedManifestSha256: manifestSha256,
      },
      null,
      2,
    ),
  )
  process.exit(0)
}

const srcProductRoot = join(sourceRoot, 'v2-p07')
const srcPythonDir = join(srcProductRoot, '.local', 'atelier-v2', 'runtime', 'python')
const srcNodetoolDir = join(srcProductRoot, '.local', 'atelier-v2', 'runtime', 'nodetool')
const srcV2Dir = join(srcProductRoot, 'v2')
const srcDataHome = join(srcProductRoot, 'data', 'atelier-v2')
const srcPythonExe = join(srcPythonDir, 'python.exe')

if (!existsSync(srcPythonExe) || !existsSync(join(srcNodetoolDir, 'node.exe')) || !existsSync(join(srcV2Dir, 'render.py'))) {
  throw new Error(`ATELIER_SOURCE_MISSING: expected python, nodetool, and render.py under ${srcProductRoot}`)
}

rmSync(targetRoot, { recursive: true, force: true })
mkdirSync(dirname(dstPythonDir), { recursive: true })

const shouldCopyCode = (src) => {
  const base = src.split(/[\\/]/).at(-1) ?? ''
  if (base === '__pycache__' || base === '.pytest_cache' || base === '.ruff_cache') return false
  if (/\.(pyc|pyo|dpapi|sqlite|sqlite-wal|sqlite-shm)$/i.test(base)) return false
  return true
}

// 1. Copy Python runtime, verbatim NodeTool runtime (tree_sha256 locked), and untouched v2 source
cpSync(srcPythonDir, dstPythonDir, { recursive: true, filter: shouldCopyCode })
cpSync(srcNodetoolDir, dstNodetoolDir, { recursive: true })
cpSync(srcV2Dir, dstV2Dir, { recursive: true, filter: shouldCopyCode })

const bridgeLock = verifyBridgeLock(targetPython, dstV2Dir)

// Write canonical edition manifest at atelier/runtime/atelier-edition.json
const srcEdition = existsSync(join(sourceRoot, 'atelier-edition.json'))
  ? JSON.parse(readFileSync(join(sourceRoot, 'atelier-edition.json'), 'utf8'))
  : { schema: 'lca.atelier.edition/1', version: '3.3.0', editionMark: 'edition.p07' }

writeFileSync(
  join(targetRoot, 'atelier-edition.json'),
  JSON.stringify(
    {
      schema: 'lca.atelier.edition/1',
      version: srcEdition.version ?? '3.3.0',
      editionMark: 'edition.p07',
      productRoot: 'v2-p07',
      renderCli: 'v2-p07/v2/render.py',
      runtimePython: 'v2-p07/.local/atelier-v2/runtime/python/python.exe',
      seedDir: 'seed',
      seedBootstrap: 'seed/seed_bootstrap.py',
      defaultPorts: {
        daily: 19240,
        managedStart: 19250,
        managedEnd: 19289,
      },
    },
    null,
    2,
  ) + '\n',
)

// 2. Export sanitized zero-secret V3 seed bundle via read-only SQLite query (never reads provider-vault or credentials)
const dstSeedDir = join(targetRoot, 'seed')
const dstMaterialsDir = join(dstSeedDir, 'materials')
mkdirSync(dstMaterialsDir, { recursive: true })
cpSync(join(root, 'scripts', 'atelier-seed-bootstrap.py'), targetBootstrapPy, { force: true })

const exporterPy = `
import json, shutil, sqlite3, sys
from pathlib import Path

data_home = Path(sys.argv[1])
seed_dir = Path(sys.argv[2])

db_file = data_home / "atelier.sqlite"
if not db_file.is_file():
    raise SystemExit("MISSING_SOURCE_ATELIER_SQLITE")

uri = db_file.as_uri() + "?mode=ro"
db = sqlite3.connect(uri, uri=True)
db.row_factory = sqlite3.Row

# 1. Export V3 4-layer workflow graph (zero runtime history)
v3_row = db.execute(
    "SELECT flow, rev, name, graph FROM revisions WHERE flow='p07_reviewed_r3' ORDER BY rev DESC LIMIT 1"
).fetchone()
if v3_row is None:
    raise SystemExit("MISSING_V3_FLOW_REVISION")

v3_flow = {
    "id": v3_row["flow"],
    "sourceRev": int(v3_row["rev"]),
    "name": v3_row["name"],
    "graph": json.loads(v3_row["graph"]),
}

# 2. Export non-secret watercolor skill(s)
skills = []
for row in db.execute(
    "SELECT id, MAX(rev) AS rev, payload FROM provider_settings WHERE kind='skill' GROUP BY id ORDER BY id"
):
    p = json.loads(row["payload"])
    if p.get("enabled", True):
        skills.append({
            "id": row["id"],
            "name": p.get("name", row["id"]),
            "content": p.get("content", ""),
        })

# 3. Clean official-endpoint placeholder connections (ZERO keys, ZERO user base URLs, ZERO proxy ports)
placeholder_connections = [
    {
        "id": "connection_27a81a11",
        "name": "OpenAI 兼容多模态与生图连接（待填 API Key）",
        "protocol": "openai-v1-inline/1",
        "base": "https://api.openai.com/v1",
    },
    {
        "id": "connection_f39ca46f",
        "name": "Google Gemini 多模态与生图连接（待填 API Key）",
        "protocol": "gemini-v1beta/1",
        "base": "https://generativelanguage.googleapis.com",
    },
]
valid_conn_ids = {c["id"] for c in placeholder_connections}

# 4. Export logical model & preset schemas (strip endpointHash and any connection-specific metadata)
models = []
for row in db.execute(
    "SELECT id, MAX(rev) AS rev, payload FROM provider_settings WHERE kind='model' GROUP BY id ORDER BY id"
):
    p = json.loads(row["payload"])
    conn_id = p.get("connection")
    if conn_id not in valid_conn_ids or not p.get("enabled", True):
        continue
    models.append({
        "id": row["id"],
        "name": p.get("name", row["id"]),
        "connection": conn_id,
        "modelId": p["modelId"],
        "capability": p["capability"],
        "max_refs": p.get("max_refs", 0),
        "context": p.get("context", 128000),
        "sizes": p.get("sizes", []),
        "qualities": p.get("qualities", []),
        "aspect_ratios": p.get("aspect_ratios", []),
        "image_sizes": p.get("image_sizes", []),
        "notes": p.get("notes", ""),
    })

valid_model_ids = {m["id"] for m in models}
presets = []
for row in db.execute(
    "SELECT id, MAX(rev) AS rev, payload FROM provider_settings WHERE kind='preset' GROUP BY id ORDER BY id"
):
    p = json.loads(row["payload"])
    if p.get("model") not in valid_model_ids or not p.get("enabled", True):
        continue
    presets.append({
        "id": row["id"],
        "name": p.get("name", row["id"]),
        "model": p["model"],
        "size": p.get("size", ""),
        "quality": p.get("quality", ""),
        "aspect_ratio": p.get("aspect_ratio", ""),
        "image_size": p.get("image_size", ""),
        "prefix": p.get("prefix", ""),
        "purpose": p.get("purpose", ""),
    })

# 5. Export approved reference materials
materials = []
for row in db.execute(
    "SELECT id, version, label, purpose, image FROM materials ORDER BY id, version"
):
    img = json.loads(row["image"])
    orig_key = img.get("original")
    sha_key = img["sha256"]
    orig_file = data_home / "originals" / orig_key[:2] / f"{orig_key}.bin" if orig_key else None
    obj_file = data_home / "objects" / sha_key[:2] / f"{sha_key}.png"
    src_file = orig_file if (orig_file and orig_file.is_file()) else obj_file
    if not src_file.is_file():
        raise SystemExit(f"MISSING_MATERIAL_BINARY:{row['id']}")
    rel_name = f"materials/{row['id']}_v{row['version']}.png"
    shutil.copyfile(src_file, seed_dir / rel_name)
    materials.append({
        "id": row["id"],
        "version": int(row["version"]),
        "label": row["label"],
        "purpose": row["purpose"],
        "file": rel_name,
        "sha256": sha_key,
    })

# 6. Export Layer 2 SemanticEntity & Layer 3 AssetBinding packs grouped by world_id
entities_by_world = {}
entity_world_map = {}
for row in db.execute(
    "SELECT id, MAX(rev) AS rev, kind, world_id, name, enabled, payload FROM semantic_entities GROUP BY id ORDER BY id"
):
    if not row["enabled"]:
        continue
    p = json.loads(row["payload"])
    w = row["world_id"]
    entity_world_map[row["id"]] = w
    ent_clean = {
        "id": row["id"],
        "kind": row["kind"],
        "world_id": w,
        "name": row["name"],
        "enabled": True,
        "aliases": p.get("aliases", []),
        "tags": p.get("tags", []),
        "publicDesc": p.get("publicDesc", ""),
        "allowPublicDesc": bool(p.get("allowPublicDesc", True)),
        "privateNotes": p.get("privateNotes", ""),
        "source": p.get("source", "seed-v3"),
        "externalMappings": p.get("externalMappings", []),
        "strictBranch": bool(p.get("strictBranch", False)),
        "defaultVariant": p.get("defaultVariant", ""),
        "defaultOutingVariant": p.get("defaultOutingVariant", ""),
        "closeupHints": p.get("closeupHints", []),
    }
    if p.get("visualSpec"):
        ent_clean["visualSpec"] = p["visualSpec"]
    entities_by_world.setdefault(w, []).append(ent_clean)

bindings_by_world = {w: [] for w in entities_by_world}
for row in db.execute(
    "SELECT id, MAX(rev) AS rev, entity_id, material_id, material_version, purpose, variant, status, priority, payload FROM asset_bindings GROUP BY id ORDER BY id"
):
    w = entity_world_map.get(row["entity_id"])
    if not w or row["status"] == "disabled":
        continue
    p = json.loads(row["payload"])
    bind_clean = {
        "id": row["id"],
        "entity_id": row["entity_id"],
        "material_id": row["material_id"],
        "material_version": int(row["material_version"]),
        "purpose": row["purpose"],
        "variant": row["variant"],
        "status": row["status"],
        "priority": int(row["priority"]),
        "conditions": p.get("conditions", {}),
        "source": p.get("source", "seed-v3"),
        "notes": p.get("notes", ""),
        "roleLabel": p.get("roleLabel", ""),
        "assetPrompt": p.get("assetPrompt", ""),
        "judgeNote": p.get("judgeNote", ""),
    }
    if p.get("cropBox"):
        bind_clean["cropBox"] = p["cropBox"]
    bindings_by_world[w].append(bind_clean)

worlds = [
    {
        "world_id": w,
        "entities": entities_by_world[w],
        "bindings": bindings_by_world.get(w, []),
    }
    for w in sorted(entities_by_world)
]

manifest = {
    "schema": "lca.atelier.seed/1",
    "version": "3.0.0",
    "v3Flow": v3_flow,
    "skills": skills,
    "placeholderConnections": placeholder_connections,
    "models": models,
    "presets": presets,
    "materials": materials,
    "worlds": worlds,
}
(seed_dir / "seed-manifest.json").write_text(
    json.dumps(manifest, ensure_ascii=False, indent=2) + "\\n",
    encoding="utf-8",
)
print(json.dumps({
    "v3Flow": v3_flow["id"],
    "v3SourceRev": v3_flow["sourceRev"],
    "skills": len(skills),
    "models": len(models),
    "presets": len(presets),
    "materials": len(materials),
    "worlds": {w["world_id"]: {"entities": len(w["entities"]), "bindings": len(w["bindings"])} for w in worlds},
}))
`

const exportRes = spawnSync(targetPython, ['-I', '-B', '-X', 'utf8', '-c', exporterPy, srcDataHome, dstSeedDir], {
  cwd: targetRoot,
  encoding: 'utf8',
  windowsHide: true,
})
if (exportRes.status !== 0) {
  throw new Error(`ATELIER_SEED_EXPORT_FAILED (${exportRes.status}): ${exportRes.stderr || exportRes.stdout}`)
}
const exportSummary = JSON.parse(exportRes.stdout.trim())

// 3. Collect third-party license notices for Python embeddable + Node.js/NodeTool + Pillow + bundled Atelier
const pyLicensePath = readdirSync(dstPythonDir).find((f) => /^LICENSE\.txt$/i.test(f))
const pyLicenseText = pyLicensePath
  ? readFileSync(join(dstPythonDir, pyLicensePath), 'utf8').trim()
  : 'Python Software Foundation License Version 2 (PSF-2.0)'

const nodeLicensePath = join(dstNodetoolDir, 'LICENSE.node.txt')
const nodeLicenseText = existsSync(nodeLicensePath)
  ? readFileSync(nodeLicensePath, 'utf8').trim()
  : 'Node.js MIT License'

const sitePackages = join(dstPythonDir, 'Lib', 'site-packages')
const pkgNotices = []
if (existsSync(sitePackages)) {
  for (const entry of readdirSync(sitePackages)) {
    if (!entry.endsWith('.dist-info')) continue
    const distDir = join(sitePackages, entry)
    const metaFile = join(distDir, 'METADATA')
    let nameVer = entry.replace(/\.dist-info$/, '')
    if (existsSync(metaFile)) {
      const metaLines = readFileSync(metaFile, 'utf8').split(/\r?\n/)
      const n = metaLines.find((l) => l.startsWith('Name:'))?.slice(5).trim()
      const v = metaLines.find((l) => l.startsWith('Version:'))?.slice(8).trim()
      if (n && v) nameVer = `${n}@${v}`
    }
    const licFiles = []
    const scanLic = (d) => {
      for (const item of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, item.name)
        if (item.isDirectory()) scanLic(p)
        else if (/^(license|copying|notice)/i.test(item.name)) {
          licFiles.push(readFileSync(p, 'utf8').trim())
        }
      }
    }
    scanLic(distDir)
    pkgNotices.push({ id: nameVer, texts: licFiles })
  }
}

writeFileSync(
  targetNotices,
  [
    'LCA-Atelier v2-p07 bundled runtime shipped with Love, College & Agent.',
    'LCA-Atelier: MIT License (AfterRain).',
    'Sanitized seed assets: project-owned Taozi / Qingxi / Library reference assets (zero private credentials).',
    '',
    '-'.repeat(72),
    'Python Embeddable Runtime (PSF-2.0)',
    pyLicenseText,
    '',
    '-'.repeat(72),
    'Node.js & NodeTool Workflow Runtime',
    nodeLicenseText,
    ...pkgNotices.map((pkg) =>
      [
        '',
        '-'.repeat(72),
        pkg.id,
        ...(pkg.texts.length > 0 ? pkg.texts : ['See package metadata for license terms.']),
      ].join('\n'),
    ),
  ].join('\n') + '\n',
)

// 4. Hard security & hygiene sweep over staged tree
const stats = verifySanitizedTree(targetRoot, dstNodetoolDir)
const manifestSha256 = sha256Bytes(readFileSync(targetManifest))

console.log(
  JSON.stringify(
    {
      reused: false,
      bridgeLock,
      files: stats.fileCount,
      megabytes: Math.round((stats.totalBytes / 1048576) * 10) / 10,
      seedManifestSha256: manifestSha256,
      seed: exportSummary,
    },
    null,
    2,
  ),
)
