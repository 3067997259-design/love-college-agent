# 可安装世界内容包合同（PK01 接口）

本文档说明自 PK01 起定稿的本地可安装世界内容包共享合同，以及计划在 PK02 接入的主进程安装器、版本缓存、`lca-media://content/<sha256>` 受控供图与缺包历史恢复边界。当前 PK01 仅提交 `src/shared/` 契约、纯前置预检器与单测；内置 `lca.place.*` 六包以外的实际运行期安装消费方将在 PK02 接入。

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
- `AppSnapshot.contentPacks`（`ContentPacksView`）与命令 `content.pack.{install,approve,enable,disable,remove,cancel,dismiss}`（`ContentPackCommand`）只传包 ID、标题、版本缓存列表、待确认指纹摘要、安全保留策略、缺包历史摘要与固定错误码，其中 `content.pack.approve` 绑定 `stageId` 与 `archiveDigest`，不接受也不暴露任意本机文件系统路径；原生选目录与指纹审批完全留待 PK02 主进程实现。
