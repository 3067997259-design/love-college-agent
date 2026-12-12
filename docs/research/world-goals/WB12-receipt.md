# WB12：接入已采用的书店地点包与真实阅读消费方

状态：实现与合成端到端验收完成，2026-11-13，提交 `SELF`。分支 `codex/modloader-v2`；前置接口提交 WB12-I2 为 `1a8c93d`。本轮为执行模型工程自审，独立审阅留空；未移动冻结引用（`Hackathon`、`hackathon-2026-final`），且本提交未改动 `src/shared/`。

## 实现与退出条件

实际行为和限制见[书本实例与真实阅读材料](../../world-reading.md)与[地点内容包](../../place-packs.md)，机器可读索引见[本批证据](../evidence/world-wb12-20261112.json)。

| 本批目标 | 实际实现与证据 |
| --- | --- |
| 书店 v2 已采用资产与局部场景运行时核验 | `packs/builtin/lca.place.bookstore/`（`1.2.0`）启用 `lca.place.bookstore.book` 的 `reading: "bind-local-text"` 并重新生成 `src/renderer/src/dev/world-preview.ts`。12 张外景（白天 / 傍晚 / 夜晚三时段及 `window` / `bookmark` / `gap` 局部细节合成，夜景 `baked-night`）与 2 件 `1024×1024` RGBA 纪念品图标字节哈希全部对齐 manifest；扫描 420 个运行时与构建文件，历史废弃候选出现次数为 `0`。电子书页、迷你窗、日程见闻、换日历史照片回放与缺包回退均在真实 Electron 窗口核验 |
| 实例级本地文本绑定与路径隔离 | `src/main/world/reading.ts` 对照同 owner 已结算访问、获取事件及包版本校验绑定资格：仅 `1.2.0` 的 `lca.place.bookstore.book` 实例可绑定本地 `.txt` / `.md` / `.markdown`，同包 `bookmark` 与 `1.1.0` 旧书均拒绝且界面不显示入口。原生文件对话框选定的真实路径仅保存在主进程 `world-reading/private-sources.json`，拒绝符号链接、目录跳转及 `guardedRoots` 受保护目录 |
| 短期授权、DSH 真实阅读与零工具边界 | `createDshReadingRunner` 在每一步前按四维 owner、主进程激活代次、会话 `revision` 与 `turnId` 签发短期 `ReadingGrant`，经 `validateReadingAccess` / `validateReadingChunk` 校验 UTF-16 区间边界及 12,000 字符 / 12,000 UTF-8 字节双上限后送入固定 `0.2.2-rc.1` DSH 子进程。会话不注入任何 `lca_*` 工具，拒绝工具调用与审批；经 `validateReadingProgress` 核对实际成功输入回执、片段哈希与书桌随笔产物后才记入持久进度 |
| 覆盖诚实性、隐私路由隔离与会话重续 | `controller.ts` / `v12-commands.ts` 限定仅主书页窗口可调用 `world.reading.*`（迷你窗返回 `permission-denied`）。`GiftShelf.tsx` 区分节选读完（`completeWorkCoverage: false`，显式标注非整本）与完整作品全区间读完（`completeWorkCoverage: true`，`整本读完了`）。切换独立隐私路由后旧 `follow-main` 绑定转为 `needs-authorization`；未配置独立隐私槽位时拒绝回退主模型（`privacy-unavailable`），配置后仅在独立隐私模型执行。源文件字节变更立即转为 `unavailable`（`file-unreadable`），原字节恢复后恢复就绪；`recontinue` 撤回在线回合授权并保留已完成持久进度 |
| 非空 `.lca-save` 导出与恢复 | `src/main/world/reading-history.ts` 与 `src/main/backup/{archive,restore,service}.ts` 导出并校验 `world-reading-history/<ownerHash>.json` 及 `world-reading-history/notes/<sha256>.md`。逐条目检查压缩包不含本机路径、书本原文或活跃 grant；导入恢复重启后保留已完成进度与随笔查阅窗口，因无本机路径映射与在线授权，状态诚实保持 `unavailable` |

## 验证

所有列出的检查均在当前分支源码与构建产物上实跑通过，退出码均为 `0`：

| 检查 | 类型 | 结果 |
| --- | --- | --- |
| `pnpm typecheck` | 静态类型检查 | `tsconfig.node.json` 与 `tsconfig.web.json` 全部通过 |
| `pnpm lint` | 静态边界与规范 | 全仓 ESLint `0` 错误、`0` 警告 |
| `pnpm test` | 单元测试 | `177` 个测试文件通过（`3` 跳过），`1330` 项测试通过（`9` 跳过）；含 `tests/unit/world-reading.test.ts`（`10` 项）、`tests/unit/world-reading-service.test.ts`（`5` 项）与 `lint-boundaries.test.ts` |
| `pnpm test:place-art` | 离线像素与来源链门禁 | `10` 项 Python 像素/哈希测试与并发配额原子锁检查全部通过，`0` 外部调用 |
| `pnpm probe:life` / `node scripts/probe-electron.mjs backup` | Electron 合成探针 | SQLite 生活事实、重返物品来源与非空备份恢复探针全部 `ok: true` |
| `pnpm test:world-wb12` | Electron + DSH 合成端到端 | `5` 组书店画面 / 迷你窗 / 历史照片 / 缺包回退检查 + `8` 组真实阅读 / 隐私隔离 / `recontinue` / `.lca-save` 恢复检查全部通过；`0` 真实外部模型调用，`0` 付费调用 |

端到端截图位于 `test-results/world-goals/WB12/electron/`（`bookstore-window-day.png`、`bookstore-mini-day.png`、`bookstore-base-day.png`、`bookstore-bookmark-evening.png`、`bookstore-gap-night.png`、`bookstore-history-photo.png`、`bookstore-shelf-reading.png`），执行模型已逐张打开核验画面构图、夜景 `baked-night` 光照、圆形迷你窗裁切、历史照片回放与礼物架阅读控件渲染，哈希记录于[本批证据](../evidence/world-wb12-20261112.json)。

## 失败保留与工程自审

- 早期双向调用递归：`life.view()` 组合 `worldReading.view()` 时，若阅读服务再调 `life.view()` 取出行与物品记录会产生递归；已在 `src/main/life/service.ts` 拆出纯事实读取 `life.facts()` 解决。
- Windows NTFS 目录联接（junction）安全清理：`prepareDshProfile` 在临时运行目录内创建指向仓库 `dsh/lca-bridge` 的目录联接，早期直接对运行目录执行递归 `rmSync` 曾穿透联接删除桥内文件。已恢复 `dsh/lca-bridge` 原文件，并在 `src/main/world/reading.ts` 实现基于 `lstatSync` 的 `removeRunTreeWithoutFollowingLinks`（遇到符号链接或联接仅解除自身链接，绝不递归进入目标目录），同时在 `tests/unit/world-reading-service.test.ts` 加入真实联接回归测试。
- 本机 `dsh/runtime` 版本漂移：工作区缓存的 `0.2.1-rc.2` 与分支锁定的 `0.2.2-rc.1`（`cordis.patch.yml` 适配统一 `list_agents`）不一致，导致子进程启动报 `list_agents` 冲突退出；执行 `node scripts/prepare-dsh-runtime.mjs` 同步至 `0.2.2-rc.1` 后 `dsh-bridge-check.mjs probe` 与全部阅读步骤恢复正常。
- 热切换隐私路由的忙碌窗口竞争：`models.routing.set` 落盘重连 DSH 期间，1 秒快照刷新先一步反映 `needs-authorization`，而 `modelSettings.isBusy()` 尚未释放，导致紧接的 `world.reading.bind` 被 `blocked()` 判为 `unavailable`。测试改为同时等待 `modelSettings.status === 'saved'` 后稳定通过，保留了主进程在模型配置变更期间阻断新绑定的安全门。

## 范围、兼容与下一批

- 证据分级：本批完成静态检查、单元测试与本机合成 Electron + DSH 端到端验证（`realProvider: false`、`paidCalls: 0`、`installedPackage: false`）。未执行真实外部模型阅读探针，未打包覆盖安装，不冒充实际升级或长期体验结论。
- 兼容边界：旧 `src/main/life/work/`（仅接受 `source: 'fake'`）、加密日记、作息、好感度探索边界与既有地点包保持不变；恢复私人存档不恢复本机文件路径映射或在线阅读授权。
- 下一批按执行路径进入顺序 7（`IM03–IM04`：受控场景制品世界作用域绑定与私人存档衔接）。

## 审阅

- 执行模型工程自审：通过（2026-11-13）。
- 独立 stage-reviewer 审阅：待按阶段安排补充。
