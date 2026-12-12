# PK01 Batch Receipt

- Goal ID: `PK01`
- Title: 可安装内容包接口（安装状态、指纹、版本选择、安全媒体投影与缺包历史策略）
- Commit: `SELF`
- Branch: `codex/modloader-v2`
- Base Commit: `8fc2712d46007ef8c40b5c4c574f7f25fdfa6ae5` (`AN04`)

## Scope Delivered

1. **Content Pack Core Contracts & Lifecycle Views (`src/shared/content-packs.ts`)**:
   - Defined `lca-media://content/<sha256>` immutable content media URL schema and helpers (`CONTENT_MEDIA_URL_PATTERN`, `contentMediaUrlSchema`, `toContentMediaUrl`, `parseContentMediaHash`).
   - Added manifest optional extension contracts (`contentPackHostApiSchema`, `contentPackDependencySchema`, `contentPackRetentionSchema`, `resolveContentPackRetention`) preserving full backwards compatibility with the 6 builtin `lca: 2` Place Packs.
   - Added strict pack size/dimension caps (`64 MiB` total, `16 MiB` raster, `12 MiB` WebM, `4096 px`, `256` files), `CONTENT_PACK_STATES`, `CONTENT_PACK_ERROR_CODES`, `contentPackFingerprintSchema`, `contentPackCachedVersionSchema`, `ContentPacksView` (safe UI & missing-pack projections with zero local paths), and `contentPackCommandSchema` (`content.pack.install|approve|enable|disable|remove|cancel|dismiss`, with `approve` bound to `stageId` + `archiveDigest`).
   - Added semver comparison/range matching (`comparePackSemver`, `satisfiesPackDependency`) and code/GIF path detectors (`isProhibitedPackCodePath`, `isGifPackPath`, `mimeForPackAssetPath`, `isSafePackRelativePath`).
2. **Extended Shared World & Media Schemas (`src/shared/`)**:
   - Extended `worldContentManifestSchema` and `worldAssetSchema` / `worldSouvenirAssetSchema` / `worldAnimationLayerAssetSchema` in `src/shared/world-schema.ts` and `src/shared/world.ts` with optional metadata (`name`, `description`, `hostApi`, `dependencies`, `retention`, `mime`, `bytes`, `width`, `height`) and optional safe `mediaUrl` / `retainedSouvenirMedia` view fields while keeping all builtin pack fields identical when absent.
   - Added `kind: 'file'` support to `sceneImageRefSchema` and `fallbackMediaUrl` to `worldSceneVignetteViewSchema` (`src/shared/world-scenes.ts`).
   - Added `kind: 'file'` support and `mediaUrl` projection support (5th optional arg to `projectWorldSceneAnimation`) in `src/shared/world-animations.ts` plus `availableAssetIds` validation for `file` refs.
   - Wired `ContentPackCommand` into `AppCommand` (`src/shared/commands.ts`), `contentPacks?: ContentPacksView` onto `AppSnapshot` (`src/shared/state.ts`), and exports in `src/shared/index.ts`. Zero runtime consumers (`src/main/**`, `src/renderer/**`) modified.
3. **Pure Deterministic Preflight Validator (`src/shared/content-pack-preflight.ts`)**:
   - Implemented `preflightContentPackCandidate` checking path safety, symlink/hardlink escape, size/count bounds, prohibited script/HTML/SVG/GIF files, `dsh`/`service`/`uses` permission violations, `hostApi` mismatch, `lca.*` reserved namespace, `builtin` asset prohibition for installable packs, declared-vs-actual inventory exactness, raster/video metadata & SHA-256 integrity, intra-/cross-pack duplicate IDs, dependency presence/version/cycles, same-version digest conflicts, and downgrade rejection before activation.
4. **Tests & Documentation**:
   - Added `tests/unit/content-packs-contract.test.ts`.
   - Created `docs/content-packs.md`, updated `docs/place-packs.md`, `docs/README.md`, and `docs/research/world-goals/README.md`.

## Verification Summary

- `pnpm typecheck`: exited `0` (`tsc --noEmit -p tsconfig.node.json` & `tsconfig.web.json`).
- `pnpm lint`: exited `0` (`eslint .`).
- `pnpm test`: exited `0` (`182 passed | 3 skipped (185)` test files, `1364 passed | 9 skipped (1373)` tests; includes `tests/unit/content-packs-contract.test.ts` 4/4 tests passing).
- `git diff --check`: exited `0`.
- Forbidden-phrase `rg` scan on modified/created files: `0` matches.
- Real provider calls: `0` (`realProvider: false`, `paidCalls: 0`).
- Runtime consumers (`src/main/**`, `src/renderer/**`): deferred to `PK02` per `AGENTS.md` shared-interface separation.
