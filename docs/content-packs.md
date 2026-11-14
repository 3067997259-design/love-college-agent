# 可安装世界内容包（PK01–PK02）

本文档说明自 PK01 起定稿的本地可安装世界内容包共享合同（`src/shared/`），以及 PK02 接入的主进程安装器、版本缓存、`lca-media://content/<sha256>` 受控供图、缺包历史恢复与备份集成。内置 `lca.place.*` 六包以外的可安装地点、散步表现与纪念物通过同一包契约与主进程隔离边界接入。

## 与现有 v2 地点包格式的关系

内容包继续沿用与 [地点内容包](place-packs.md) 相同的 `lca: 2` / `uses: ["world"]` 清单格式，不另设第二套 Place Pack 清单或执行协议。内置包继续只带 JSON 并使用 `builtin` 资源；第三方安装包使用以下可选扩展字段与 `file` 资源引用：

| 字段 | 位置 | 用途与约束 |
| --- | --- | --- |
| `name` / `description` | `manifest.json`（可选） | 中文名称与简短说明（无控制字符，`description.zh` 最长 240 字） |
| `hostApi` | `manifest.json`（可选） | `{ major: 1, minimumMinor: 0 | 1 }`，不兼容的宿主版本直接拒绝 |
| `dependencies` | `manifest.json`（可选） | 最多 32 项 `{ id, version }`（支持精确版本、`^x.y.z`、`~x.y.z`），禁止自依赖与环依赖 |
| `retention` | `manifest.json`（可选） | 历史媒体保留策略（见下节）；缺省按 `text-only` + `allowSaveExport: false` 处理 |
| `mime` / `bytes` / `width` / `height` | `assets.json` `file` 项（可选） | 在既有 `id` / `file` / `sha256` / `focus` / `align` / `lighting` 上声明文件元数据与尺寸上限 |
| `kind: "file"` | `scene.json`、`animations.json` | 供外部包引用同包 `assets.json` 中声明并校验过 SHA-256 的局部图、精灵表或透明 WebM 层 |

## 历史媒体保留与私人存档策略

内容包卸载或从私人 `.lca-save` 恢复后，已经发生在角色生活日志里的出行与纪念品记录始终保留，仅展示媒体随 `retention` 策略分层处理：

- `historicalAssets: "text-only"`、`allowSaveExport: false`（未声明 `retention` 时的默认值）：停用或卸载包后立即停止经 `lca-media://content/<sha256>` 提供原始贴图，窗台、礼物架与日程/日记卡片回退至记录中保存的 `tombstone`（名称、地点标签与固定线稿 `sketchFallback`），且 `.lca-save` 不打包任何该包二进制文件。
- `historicalAssets: "retain-verified-media"`：允许主进程在卸载或升级移除旧包时，把已获纪念品或场景回退实际引用的 PNG/WebP 资产按 `sha256` 单独核验并转存至属主隔离的只读历史媒体区；仅当 `allowSaveExport: true` 时才写入 `.lca-save`。Schema 明确拒绝 `allowSaveExport: true` 与 `historicalAssets: "text-only"` 的矛盾组合。

## 激活前纯预检与安全边界

`src/shared/content-pack-preflight.ts` 中的 `preflightContentPackCandidate` 在任何启用或写入正式注册表前，按固定顺序给出明确错误码（`CONTENT_PACK_ERROR_CODES`）：

1. **路径与文件边界**：拒绝空包、超出 256 个文件或 64 MiB 总大小（`pack-too-large`）、路径穿越/反斜线/盘符/控制字符（`invalid-file-path`）、符号链接/硬链接/根目录逃逸（`symlink-or-link-escape`），以及 `.gif`（`prohibited-gif-format`）。
2. **禁止脚本与代码**：任何 `.js` / `.cjs` / `.mjs` / `.ts` / `.wasm` / `.py` / `.sh` / `.ps1` / `.exe` / `.html` / `.svg` 等文件直接触发 `code-content` 整包拒绝；清单出现 `dsh` / `service` / `entry` / `permissions` / `scripts` 或除 `["world"]` 外的 `uses` 直接触发 `permission-denied`。
3. **内置命名空间与特权隔离**：安装包的包 ID 若以 `lca.` 开头直接拒绝（`reserved-pack-namespace`）；外部安装包在 `assets.json`、`scene.json` 或 `animations.json` 中引用 `builtin` 资源直接拒绝（`builtin-assets-not-allowed`）。
4. **声明完整性、哈希与尺寸**：未在 `manifest.json` / `assets.json`（含可选 `scene.json`）声明的文件触发 `undeclared-pack-file`，缺文件触发 `missing-pack-file`；单张栅格超过 16 MiB 或单段 WebM 超过 12 MiB 触发 `asset-too-large`；实际 SHA-256、MIME、音轨禁用与像素尺寸（`1..4096`）核验失败分别返回 `asset-hash-mismatch`、`unsupported-asset-mime`、`asset-dimension-invalid`、`artifact-integrity-mismatch`。
5. **注册冲突、依赖与版本政策**：跨包重复 `packId` / `placeId` / `souvenirId` / `assetId`（含与内置六包冲突）在激活前拒收（`duplicate-*`）；缺依赖、环依赖、版本范围不满足分别返回 `dependency-missing` / `dependency-cycle` / `dependency-version-mismatch`；同版本号不同归档摘要返回 `version-conflict`；低于已批准最高版本的降级包返回 `downgrade-rejected`。

## 受控媒体 URL 与安全投影

- 主进程激活或保留的历史媒体仅通过属主隔离后的不可变 URL `lca-media://content/<sha256>`（`contentMediaUrlSchema`）暴露给 `WorldAwayArt.mediaUrl`、`WorldSouvenirView.mediaUrl`、`WorldLifeView.retainedSouvenirMedia`、`WorldAnimationAssetView.mediaUrl` 与 `WorldSceneVignetteView.fallbackMediaUrl`。
- `AppSnapshot.contentPacks`（`ContentPacksView`）与命令 `content.pack.{install,approve,enable,disable,remove,cancel,dismiss}`（`ContentPackCommand`）只传包 ID、标题、版本缓存列表、待确认指纹摘要、安全保留策略、缺包历史摘要与固定错误码，其中 `content.pack.approve` 绑定 `stageId` 与 `archiveDigest`，不接受也不暴露任意本机文件系统路径。PK02 已在主进程与渲染进程完成对应消费接入。

## PK02 主进程安装、版本缓存与媒体供图

1. **目录暂存与 TOCTOU 审批**：`createContentPacks`（[content-packs.ts](../src/main/world/content-packs.ts)）经受控目录选择入口或 `stageFromDirectory` 读取本地目录，结合 `preflightContentPackCandidate` 拒收符号链接、路径逃逸、脚本/可执行程序/HTML/SVG（`code-content`）、GIF（`prohibited-gif-format`）、未声明文件（`undeclared-pack-file`，含压缩包等非允许媒体）及未知字段；确认安装时校验 `stageId` 与 `archiveDigest` 一致后落盘到按所属角色作用域隔离的版本缓存并持久化 `catalog.json`。
2. **版本升级、依赖与忙守卫**：同 ID 更高语义版本安装后纳入版本缓存并切换为激活版本；候选目录暂存与未缓存版本号启用请求拒绝低于 `highestApprovedVersion` 的降级（`downgrade-rejected`）；`content.pack.enable` 允许在同一包已通过指纹审批的 `cachedVersions` 间切换，并校验激活依赖方的版本范围约束；依赖缺失、不匹配或存在激活依赖方时拒绝变更/停用/卸载。首次安装审批与所有已装包变更统一受 `isPackBusy` 守卫，结合 `dshExecution.turnBusy()`（排除插件面板挂载自动触发的 `extension.refresh` 维护状态）与 `recontinue` / `backup` / `worldReading` / `worldScenes` 状态保护并发安全，并在目录读取异常时写入结构化拒绝回执。
3. **媒体校验与 `lca-media://content/<sha256>`**：[content-pack-media.ts](../src/main/world/content-pack-media.ts) 的 `inspectPackMediaBytes` 与 `validateRetainedRasterBytes` 解析 PNG/WebP/WebM 结构（含 RIFF WebP 整包长度、`VP8X` 静帧无 `ANIM` 与帧块校验）与尺寸/字节上限；[index.ts](../src/main/index.ts) 的 `lca-media` 协议处理器仅按当前激活包与属主已获纪念物历史提供 `lca-media://content/<sha256>` 的 `GET` 与 HTTP `Range`（`200` / `206` / `416` / `404`），并附带 `Cache-Control: no-store`、`X-Content-Type-Options: nosniff` 与 `Access-Control-Allow-Origin: null`。

## 停用卸载、缺包历史恢复与 CSP 隔离

- **激活包退役与缺包墓碑**：停用、卸载或切换去除旧地点/纪念物前，先通过 `onBeforeRetirePack` 调用 `life.retirePack` 在注册表移出前结算外出并捕获完整的 `tombstone` 与新获纪念物，随后写入按 `owner`（`userId` + `characterId`）隔离的缺包历史与标题信息，再更新注册表并由 `onRetirePack` 通知 `worldScenes.retirePack`、`worldReading.rebuild()` 与 `worldScenes.reconcile()`：`retain-verified-media` 保留经校验的已获纪念物 PNG/WebP 副本，`text-only` 仅保留只读文字墓碑并用 `shell` 线稿回退展示。启动时损坏的 `catalog.json` 会被隔离重命名并回退空目录以保障主进程可恢复；移除 `failed` 包时仍按版本定稿哈希清单单独核验并留存完好的已获纪念物图片。
- **`.lca-save` 备份/恢复与重装**：[archive.ts](../src/main/backup/archive.ts)、[restore.ts](../src/main/backup/restore.ts) 与 [service.ts](../src/main/backup/service.ts) 在导出与还原 `.lca-save` 时校验并携带所属角色的缺包历史与保留媒体块，并通过 `contentPacksRuntimePath` 仅退役所属角色自己的运行期包目录；重新安装同 ID 内容包后自动解除缺包状态。
- **渲染界面与零 CSP 违例**：[ContentPackPanel.tsx](../src/renderer/src/plugins/ContentPackPanel.tsx) 在 `插件` 书签中呈现指纹摘要、卸载策略与缺包摘要；动画播放在 [proceduralMath.ts](../src/renderer/src/book/animation/proceduralMath.ts) 提供 `resolveRendererAnimationPlayback`，使渲染与 preload 产物在不引入 `zod` 运行时或 `new Function` 求值的前提下与 `script-src 'self'` CSP 一致。
