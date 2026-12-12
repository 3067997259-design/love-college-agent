# PK02 阶段回执：安装升级与缺包恢复

- **Goal ID**：PK02
- **Commit**：`4907320d236fc7799c2247976decf9fcd536d30c` + 后续整改提交 `SELF`（分支 `codex/modloader-v2`，前置基线 `ff67a86fc682685648c20cd0b2ac22c3251beeb7`）
- **接口约束**：`src/shared/**` 零修改（沿用 PK01 共享契约）
- **结构化证据**：[world-pk02-20261114.json](../evidence/world-pk02-20261114.json)
- **相关文档**：[content-packs.md](../../content-packs.md)、[testing.md](../../testing.md)

## 交付内容

### 1. 主进程安装器、版本缓存与媒体供图

- [content-packs.ts](../../../src/main/world/content-packs.ts)（`createContentPacks`、`stageFromDirectory`、`readMedia`）：提供目录暂存预检、`stageId` + `archiveDigest` TOCTOU 绑定审批、按所属角色作用域隔离的版本缓存、`catalog.json` 损坏隔离恢复（`artifact-integrity-mismatch`）、目录选择与读写系统错误映射（`permission-denied` / `unavailable`），以及基于 `isPackBusy` 的首次安装与激活变更阻塞守卫；候选目录预检及未缓存 `content.pack.enable` 目标低于 `highestApprovedVersion` 时拒绝 `downgrade-rejected`，已批准 `cachedVersions` 之间可在满足活跃依赖版本范围时通过 `content.pack.enable` 切换；升级、版本切换、停用或卸载包前先经 `onBeforeRetirePack` 在注册定义仍在期间结算受影响外出与墓碑（升级或版本切换仅按 `removedPlaceIds` / `removedSouvenirIds` 精确缩窄），再持久化缺包快照，随后完成 `syncRegistry()` 并经 `onRetirePack` 触发 `worldScenes.retirePack`、`worldReading.rebuild()` 与单次 `worldScenes.reconcile()`；卸载 `failed` 包时按版本清单与 pinned hash 逐文件核验待保留纪念物。
- [execution.ts](../../../src/main/dsh/execution.ts) 与 [index.ts](../../../src/main/index.ts)：新增 `dshExecution.turnBusy()` 并将 `isPackBusy` 接入 `turnBusy()`（放行 `插件` 面板挂载触发的 `extension.refresh` 维护状态），继续阻塞 DSH 真实回合、回放续跑、备份、读报与生图期间的变更命令；并在 `index.ts` 通过 `retiringContentPack` 门控与 `onBeforeRetirePack` / `onRetirePack` 协调退役时序。
- [content-pack-media.ts](../../../src/main/world/content-pack-media.ts)（`inspectPackMediaBytes`、`validateRetainedRasterBytes`）与 [index.ts](../../../src/main/index.ts)：验证 PNG/WebP（严格校对 RIFF 容器边界及静态 `VP8 `/`VP8L`/`VP8X` 规范，拒绝 `ANIM`/`ANMF` 与多图像块）/WebM 结构与尺寸/字节限制，并实现 `lca-media://content/<sha256>` 的 `GET` 与 HTTP `Range`（`200` / `206` / `416` / `404`）受控供图与响应头隔离（`Cache-Control: no-store`、`X-Content-Type-Options: nosniff`、`Access-Control-Allow-Origin: null`）。

### 2. 缺包历史恢复与 `.lca-save` 备份集成

- [content-pack-history.ts](../../../src/main/world/content-pack-history.ts)（`readContentPackHistory`、`writeContentPackHistoryEntry`、`readContentPackHistoryMedia`、`exportContentPackHistory`、`inspectContentPackHistory`、`contentPacksRuntimePath`）：按 `owner`（`userId` + `characterId`）隔离持久化缺包墓碑与运行时包缓存路径；`retain-verified-media` 保留经校验的已获纪念物 PNG/WebP 副本，`text-only` 仅保留只读墓碑文字与按声明 `sketch` 生成的线稿回退（`sketchFallback`，默认 `'shell'`）。
- [archive.ts](../../../src/main/backup/archive.ts)、[restore.ts](../../../src/main/backup/restore.ts)（按 `contentPacksRuntimePath(owner)` 隔离 `.lca-save` 冷恢复时的各角色运行时缓存目录，不波及同目录其他角色，同时保留旧共享账本路径兼容）、[service.ts](../../../src/main/backup/service.ts) 与 [controller.ts](../../../src/main/bridge/controller.ts) / [v12-commands.ts](../../../src/main/bridge/v12-commands.ts) / [index.ts](../../../src/preload/index.ts) / [registry.ts](../../../src/main/world/registry.ts) / [scenes.ts](../../../src/main/world/scenes.ts) / [service.ts](../../../src/main/life/service.ts) / [tools.ts](../../../src/main/life/tools.ts) 完成命令路由、状态投影与 `.lca-save` 导出/冷恢复及重装解除缺包状态集成。

### 3. 渲染呈现、管理面板与 CSP 零违例隔离

- [ContentPackPanel.tsx](../../../src/renderer/src/plugins/ContentPackPanel.tsx)、[PluginCenter.tsx](../../../src/renderer/src/plugins/PluginCenter.tsx)、[MiniCompanion.tsx](../../../src/renderer/src/companion/MiniCompanion.tsx)、[awayArt.ts](../../../src/renderer/src/book/life/awayArt.ts)、[AwayScene.tsx](../../../src/renderer/src/book/life/AwayScene.tsx)、[SillItems.tsx](../../../src/renderer/src/book/life/SillItems.tsx)、[SouvenirArt.tsx](../../../src/renderer/src/book/life/SouvenirArt.tsx)、[GiftShelf.tsx](../../../src/renderer/src/book/sheets/GiftShelf.tsx)、[VisitSceneVignette.tsx](../../../src/renderer/src/book/sheets/VisitSceneVignette.tsx)、[WorldAnimationLayer.tsx](../../../src/renderer/src/book/animation/WorldAnimationLayer.tsx)、[animationAssets.ts](../../../src/renderer/src/book/animation/animationAssets.ts) 接入第三方内容包管理面板、外景、纪念物与动画资产视图。
- [GiftControls.tsx](../../../src/renderer/src/tools/GiftControls.tsx) 与 [SettingsIssue.tsx](../../../src/renderer/src/tools/SettingsIssue.tsx) 改为直接从 `../../../shared/state` 导入常量；[proceduralMath.ts](../../../src/renderer/src/book/animation/proceduralMath.ts) 提供 `resolveRendererAnimationPlayback`，使渲染器与 preload 构建产物不引入 `zod` 与 `allowsEval`（`new Function`），满足严格 `script-src 'self'` CSP。

## 测试与验证范围

- **单元测试**：[content-packs.test.ts](../../../tests/unit/content-packs.test.ts)（11 项测试全部通过）与 Vitest 全套回归（183 个测试文件 / 1375 项测试通过；3 个需独立外部服务的既有集成测试按环境跳过）。
- **Electron 冒烟**：
  - `pnpm test:electron`（[smoke-electron.mjs](../../../scripts/smoke-electron.mjs)，同步校验包含 `readExtensionAsset` 在内的 `window.lca` 白名单、CSP 与窗口/重启隔离）。
  - `node scripts/smoke-world-pk02.mjs --preserve-visual-review`（[smoke-world-pk02.mjs](../../../scripts/smoke-world-pk02.mjs)）：`checks` 10 项全部通过，`cspViolations = 0`、`pageErrors = 0`、`realProvider = false`、`paidCalls = 0`、`installedPackage = false`、`visuallyReviewed = true`。
- **人工视觉核验（`test-results/world-goals/PK02/electron/`，未入库）**：
  - `01-proposal-review.png`：`插件` 书签正确展示待安装指纹摘要（`6f3ad2acc9b4852e…`）、文件统计（`7 个文件 · 16 KiB · 地点 1 处`）、卸载策略（`保留已获纪念物图片`），无本机路径泄漏。
  - `02-external-away-scene.png`：`对话` 书签通过 `lca-media://content/<sha256>` 正常渲染 `640x420` 外部地点 `ext.place.observatory` 夜景及外出横幅。
  - `03-external-souvenir.png`：`礼物` 书签在窗台与 `她带回来的` 展示已解码的 `128x128` 外部纪念物（`黄铜齿轮`、`赤道仪目镜`）。
  - `04-missing-pack-panel.png`：双包卸载后展示只读缺包墓碑，`老钟楼回廊`（`text-only`）标注仅余墓碑与线稿，`天文台露台`（`retain-verified-media`）标注保留 `1` 份核验图片。
  - `05-retained-souvenir-recovery.png`：卸载后 `黄铜齿轮` 回退清单声明的单色线稿（如 `shell`）与墓碑文字，`赤道仪目镜` 在礼物架与窗台保持 `lca-media://content/<sha256>` 彩色图标。
  - 各文件精确字节数与 SHA-256 见 [world-pk02-20261114.json](../evidence/world-pk02-20261114.json)。
