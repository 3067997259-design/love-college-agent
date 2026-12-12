# CP-CAFE-02 回执：接入已采用的咖啡馆地点包

- **Goal ID**：`CP-CAFE-02`
- **仓库与分支**：`love-college-agent` / `codex/modloader-v2`
- **Base SHA**：`98ab45152b24fe9086e8d77e8d9f8399697aa3ea`（`CP-CAFE-01`：`美术：提交咖啡馆地点包候选`）
- **本批提交**：`SELF`（`世界：接入已采用的咖啡馆地点包`）
- **接口与核心边界约束**：`src/shared/**`、`src/main/**`、`src/preload/**` 与渲染器核心选择器/枚举/工具 schema/切图 switch **零修改**；未移动冻结引用（`Hackathon`、`hackathon-2026-final`）
- **结构化证据**：[world-cp-cafe-02-20261123.json](../evidence/world-cp-cafe-02-20261123.json)
- **D4 采用账本索引**：[d4-adoption-receipt.json](../../../art/prompts/2026-11-14-cafe-cp01/d4-adoption-receipt.json)
- **关联文档**：[咖啡馆一页纸](../world-cafe-brief-20261114.md)、[地点内容包](../../place-packs.md)、[地点画面合同](../../world-scenes.md)、[地点动画合同](../../world-animations.md)、[测试说明](../../testing.md)

## 1. 交付与退出条件核对

| 退出条件 | 实际实现与证据 |
| --- | --- |
| D4 人工采用记录落账 | 用户（`afterrain`）于 `2026-11-23` 确认正式采用全部 14 项图像候选与 6 条外景程序化动画。经未修改的 `art/tools/place-workflow.mjs`（`human-review` + `record-adoption`）写入 5 份字节核验的清洁账本（`art/retouch/2026-11-20-cafe-cp01-gate2/d4-adopted-ledgers/`，避开 `D:\.tmp.driveupload\*` 同步硬链接而不削弱 `nlink===1` 守卫），索引归档于 [d4-adoption-receipt.json](../../../art/prompts/2026-11-14-cafe-cp01/d4-adoption-receipt.json) |
| 运行时资产与内置包升级（`v1.2.0`），零修改核心代码 | 原字节复制 12 张 `1536×1024` 咖啡馆外景至 `src/renderer/src/assets/character/taozi/away/`、2 张 `1024×1024` 标准化透明纪念品至 `src/renderer/src/assets/character/taozi/souvenirs/` 并更新对应 `manifest.json`；升级 `packs/builtin/lca.place.cafe/`（`manifest.json`、`place.json`、`assets.json`、新增 `scene.json` 与 `animations.json`），重新生成 `src/renderer/src/dev/world-preview.ts`。扫描 `455` 个运行时与构建产物文件，10 项 `CP-CAFE-01` 废弃候选（`r1`/`r2`/`r3`/`r4b` 及 `details-r1` 的 `vase`/`coaster`）出现次数为 `0` |
| 三时段、三处细节变体、散步规则、迷你窗与历史照片 | `scripts/smoke-world-cp-cafe.mjs` 在隔离 Electron + 固定 DSH 下验证真实 `life_outing`（`propose` / `depart` / 结算返回）进入 `lca.place.cafe`；验证白天基础图（`cafe-day`）、三处观察事实变体（`detail.1`→`cafe-vase-day`、`detail.2`→`cafe-coaster-evening`、`detail.3`→`cafe-window-night`，夜景 `lighting: "baked-night"` 不叠加暗色）、日程页见闻文字、圆形迷你窗（`focus: "49% 46%"`，标签 `她去咖啡馆了`）以及夜间拍照后跨日翻页的 `HistoryPhoto` 回放 |
| 外景程序化光影与保护区零侵入 | `packs/builtin/lca.place.cafe/animations.json` 启用 6 条纯程序化片段（`light-drift` + `shimmer`，覆盖 `day`/`evening`/`night` 及全部 9 个细节变体）。实测日景（`cafe-vase-day`）与夜景（`cafe-window-night`）画布动画均实际逐帧变化（`maxProbeDiffRatio` 分别为 `0.307257` / `0.250092`），`taozi-body` 与 `face-ribbon` 两个 `protectedRegions` 侵入非零像素均为 `0`，切换 `reduced-motion` 后立即进入 `static-fallback` |
| 双纪念品窗台与礼物架渲染 | 保留既有 `lca.place.cafe.coaster`（`咖啡馆的纸杯垫`，`sketch: "shell"`）并新增 `lca.place.cafe.event.5` → `lca.place.cafe.sleeve`（`咖啡馆的纸杯套`，`sketch: "leaf"`）。Electron 实测两件 `1024×1024` RGBA 透明图标均同时在房间窗台（`.sill-item img.sill-sketch`）与礼物架（`img.brought-sketch`）正常解码显示 |
| 外部内容包夹具：安装、卸载、缺包墓碑与 `.lca-save` 冷恢复 | 在与内置 `lca.place.cafe` `v1.2.0` 共存的档案中，经插件页原生选择与指纹审批安装两个本地合成外部包 `ext.place.cafe-annex`（`retain-verified-media`）与 `ext.place.cafe-roastery`（`text-only`），核验 `lca-media://content/<sha256>` `640×420` 渲染与双纪念品收集；卸载后核验缺失内容包面板、`ticket` 保留 `128×128` 核验图片、`bean` 回退 `shell` 线稿与墓碑文字；导出 `.lca-save` 逐条校验 ZIP 含保留 blob、不含 `text-only` blob 且零源目录路径泄漏；于全新隔离档案冷恢复并冷重启后完整保留内置咖啡馆 `v1.2.0` 记录、双缺包墓碑与保留图片 |

## 2. 验证证据

本次检查全部在当前提交源码与构建产物上实跑，`realProvider: false`、`paidCalls: 0`、`installedPackage: false`：

| 检查 | 类型 | 结果 |
| --- | --- | --- |
| `pnpm typecheck` | 静态类型检查 | 通过（`tsconfig.node.json` 与 `tsconfig.web.json` 均退出码 `0`） |
| `pnpm lint` | 静态边界与规范 | 通过（含新增 `scripts/smoke-world-cp-cafe.mjs`，ESLint `0` 错误、`0` 警告） |
| 咖啡馆 / 世界 / 动画 / 内容包定向单测 | 单元测试 | `away-art`（`20`）、`world-registry`（`20`）、`world-animations-player`（`10`）、`world-animations-contract`（`4`）、`world-visits`（`22`）、`life-tools`（`5`）、`content-packs`（`34`）全部通过 |
| `pnpm test:world-animations` / `pnpm test:world-scenes` | 动画与场景专项门禁 | `2` 文件 `14/14` + `world-animation-check.mjs`（`ok: true`）；`5` 文件 `82/82` 全部通过 |
| `pnpm test:place-art`（`LCA_ART_PYTHON` 指向本机 Python 3） | 离线像素与来源链门禁 | `10/10` Python 像素测试 + 哈希绑定审阅与并发配额检查全部通过（`0` 外部调用） |
| `pnpm test` | 全量单元测试 | `182` 文件通过、`3` 跳过（`1460` 用例通过、`9` 跳过）；`1` 项环境相关失败：`tests/unit/place-prompt-spec.test.ts:32` 校验未改动的历史文件 `art/prompts/2026-11-10-bookstore/board-day.txt` 时，因宿主机 Google Drive 同步在 `D:\.tmp.driveupload\*` 挂载临时 NTFS 硬链接（`nlink === 2`）触发 `safePath` 的 `PLACE_WORKFLOW_LINK` 安全守卫（本批未改动且未削弱该守卫） |
| `pnpm test:world-cp-cafe` | `CP-CAFE-02` Electron + DSH 端到端 | 通过（`WORLD_CP_CAFE_SMOKE_OK`，`visualChecks: 4`、`animationChecks: 2`、`externalPackChecks: 5`、`screenshots: 10`、`cspViolations: 0`、`pageErrors: 0`、`consoleErrors: 0`） |
| `node scripts/smoke-electron.mjs` | Electron 核心冒烟回归 | 通过（本地字体、零 CSP 违例、隔离 IPC、持久化重启均正常） |
| `node scripts/probe-electron.mjs life` / `backup` | Electron SQLite / 备份探针回归 | 均返回 `ok: true` |
| `node scripts/smoke-world-an04.mjs` | 既有动画包（旧书店 / 秋千 / 海岸）回归 | 通过（`ok: true`，4 项场景全过，4.5s 连续遥测 `framesOver50ms: 0`、`rendererHeapDeltaMB: 0`） |
| `git diff --check` | 补丁空白检查 | 通过（退出码 `0`） |

### Electron 视觉截图人工逐张核验（`test-results/world-goals/CP-CAFE-02/electron/`，未入库）

执行模型已逐张打开核验以下 10 张截图（`visuallyReviewed: true`，哈希与 [world-cp-cafe-02-20261123.json](../evidence/world-cp-cafe-02-20261123.json) 一致）：

| 截图 | 核验内容 | 大小 (Bytes) | SHA-256 |
| --- | --- | --- | --- |
| `01-cafe-vase-day.png` | 白天左页渲染 `cafe-vase-day`（花瓶新枝变体）、`r4a` 坐姿、左侧深藏青丝带与 `去咖啡馆坐一会儿 / 15:00 回来` 纸条 | `899433` | `f8cc7cff3a047d794fe92134d6af685ad84695530670e39032d7d35624aa1484` |
| `02-cafe-mini-day.png` | 圆形手撕纸迷你窗（`focus: "49% 46%"` 人物居中完整，`她去咖啡馆了`） | `192316` | `d7bf8c6bf1f2ed962196268d6c8d85cb1c3c17c39a9ce8d7abd54cf809818825` |
| `03-cafe-base-day.png` | 白天无细节变体基础图 `cafe-day`（与 `01` 对比可见花瓶绿枝差异） | `899984` | `59f83944dffb34770904802690ae56a131ab34c801783eb2037c07ebff6a1950` |
| `04-cafe-coaster-evening.png` | 傍晚金琥珀光影 `cafe-coaster-evening`（`ambient` 光照，`19:00 回来`） | `912230` | `deae1b6d1373bfb104f2569ef2dd4bcc49268c36fbb196e008448252ba67d4da` |
| `05-cafe-window-night.png` | 烘焙夜景 `cafe-window-night`（`baked-night` 不叠加暗色，左上窗角暖光斑，`22:30 回来`） | `870121` | `82e82087737415914be94cb90a9de41164a4cbe13fbee080401898c2829b1da6` |
| `06-cafe-history-photo.png` | 夜间拍照后次日翻回历史页，左页正确回放夜景照片、右页展示当日记录 | `760993` | `309abef9f38d9c87c0c80dd60bf5805fb0794c0683bf71afbe4d7fd3b9f7bbc9` |
| `07-cafe-souvenirs-sill-and-shelf.png` | 房间窗台与礼物架同时显示 `咖啡馆的纸杯垫` 与 `咖啡馆的纸杯套` 两件 `1024×1024` 透明图标 | `702456` | `03be556da8f52e95ba57ab05f366c07af286eadebb8a9dbd7d22963f615c34a7` |
| `08-external-cafe-annex-away.png` | 外部内容包 `ext.place.cafe-annex` 经 `lca-media://content/<sha256>` 正常渲染外出场景 | `448107` | `4fd6616d81ea70d1b239caa5802ba3191793048f50ea8973729c5b911c71f63f` |
| `09-missing-pack-panel.png` | 双外部包卸载后插件页展示只读缺失内容包墓碑（`已安全保留 1 份核验图片` vs `当前以文字墓碑与线稿显示`），零路径泄漏 | `871962` | `051155991712703a0f30844a1773e920ce405f09f66807d61be7a5c75e55ba22` |
| `10-souvenir-retained-vs-tombstone.png` | 卸载后窗台与礼物架中 `手冲豆卡片` 保留彩色图标、`烘焙样本袋` 干净回退 `shell` 线稿与墓碑文字 | `707458` | `0dc10abee775cd9a7f7a2656bace30a0c398475e0aca088ca3daa9f1b05f68cd` |

## 3. 范围、兼容、回退与下一批

- **证据边界**：本批已完成静态检查、单元测试与源码构建产物上的隔离 Electron + 固定 DSH 合成端到端验收（零真实外部模型调用、零额外付费生图、未执行安装器打包或覆盖升级，不替代 `QA01` 包内 EXE 或 `QA02`/`QA03` 真实验收）。
- **兼容与回退**：沿用 `lca.place.cafe` 既有地点 ID、`detail.1..3`、`event.1..4` 与 `lca.place.cafe.coaster`，旧生活日志与存档无缝兼容；本批改动完全局限于内置地点包数据、已采用图片资源、单测断言、冒烟脚本与文档，可单次提交回退而不影响核心逻辑或既有包。
- **下一批**：按执行路径进入 `CP-ROOFTOP-01`（天台地点一页纸、文字池与候选生产；启动真实生图前仍须按 D3 另行确认授权与预算）。

## 审阅

- 执行模型工程自审：通过（2026-11-23）。
- 独立审阅：待安排补充。
