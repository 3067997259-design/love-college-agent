# IM04 回执 — 书页场景小图接入与 `.lca-save` 资产恢复

日期：2026-11-13  
分支：`codex/modloader-v2`（基于 `3c4b7f8`）  
结论：**已完成（合成 Electron 与单元测试通过；真实生图服务未调用）**

## 范围

- 书页消费：将运行时场景小图接入日程页（[ScheduleSheet.tsx](../../../src/renderer/src/book/sheets/ScheduleSheet.tsx)）与只读日记页（[DiaryBook.tsx](../../../src/renderer/src/book/sheets/DiaryBook.tsx)），抽取共享视图组件 [VisitSceneVignette.tsx](../../../src/renderer/src/book/sheets/VisitSceneVignette.tsx)。
- 设置与交互稳定性：修复 [LifeControls.tsx](../../../src/renderer/src/tools/LifeControls.tsx) 在快照广播时重置未保存表单、`send()` 未校验返回值及默认目标未选中的问题，补齐 [ServiceControls.tsx](../../../src/renderer/src/tools/ServiceControls.tsx) 与中文文案（[book.zh.json](../../../src/renderer/src/voice/book.zh.json)、[providers.zh.json](../../../src/renderer/src/voice/providers.zh.json)）。
- 跨重启归属持久化：在 [extension-catalog.ts](../../../src/main/dsh/extension-catalog.ts) 导出 `ensureExtensionCatalogIds`，并在 [index.ts](../../../src/main/index.ts) 初始化世界作用域前固化 `connections/extension-v2.json` 中的 `profileId` / `dataRootId`，修复冷启动后重新随机生成 ID 导致已生成小图失配的问题。
- `.lca-save` 场景小图归档与恢复：新增 [scenes-history.ts](../../../src/main/world/scenes-history.ts)，接入 [archive.ts](../../../src/main/backup/archive.ts)、[service.ts](../../../src/main/backup/service.ts)、[restore.ts](../../../src/main/backup/restore.ts) 与 [hub.ts](../../../src/main/artifacts/hub.ts)（`hasHistoricalBytes`）；恢复条目强制标为 `historical: true` 与 `canRegenerate: false`，缺失历史字节时回退静态已采用场景底图。
- 日记投影：在 [diary/service.ts](../../../src/main/diary/service.ts) 返回 `sceneVisitIds` 供只读日记页关联当日外出小图。
- 冒烟与检查脚本：新增 [smoke-world-im04.mjs](../../../scripts/smoke-world-im04.mjs) 与 [package.json](../../../package.json) `test:world-im04` 脚本，并更新 [world-scenes-check.mjs](../../../scripts/world-scenes-check.mjs)。

## 验证与证据

- 合成 Electron 全链路冒烟（`pnpm test:world-im04`）：退出码 `0`，见证据 [world-im04-20261113.json](../evidence/world-im04-20261113.json)（`ok: true`、`realProvider: false`、`paidCalls: 0`、`installedPackage: false`、`imageCalls: 5`、`chatCalls: 2`、`errors: []`）。
- 8 项冒烟检查全通过：`defaultOffCheck`、`promptCheck`（校验 `zero people` 与 `depictsCharacter` 为 `false`）、`quotaCheck`（每日 2 次上限截断第 3 次并保留静态回退）、`scheduleCheck`、`diaryCheck`、`hideAndRegenerateCheck`（`artifact.hide` 后移除 `<img>`、`world.scenes.regenerate` 生成新图）、`restartCheck`（冷重启保留）与 `archiveAndRestoreCheck`（`.lca-save` 恢复历史只读小图、无操作按钮、私聊/密钥/上游元信息隔离，以及 `outing-im04-fail` 静态底图回退）。
- 人工审图通过 `test-results/world-goals/IM04/electron/` 下 `02-schedule-generated.png`、`03-diary-vignette.png`、`05-schedule-hidden.png`、`06-schedule-regenerated.png` 与 `07-restored-historical.png`（本地未跟踪测试截图目录，不随本次提交入库）。
- 静态与回归校验：`pnpm typecheck`、`pnpm lint`、`pnpm test`（含 [extension-catalog.test.ts](../../../tests/unit/extension-catalog.test.ts) 与 [world-scenes-history.test.ts](../../../tests/unit/world-scenes-history.test.ts)）、`pnpm test:artifact-providers`、`pnpm test:world-scenes`、`pnpm probe:backup`。

## 未验证边界

- **真实生图供应者**：全程使用本地合成 HTTP `/images/generations` 与聊天服务，未触发真实 OpenAI / Flare API 计费调用（`paidCalls: 0`）。
- **安装升级与多机长期日用**：未在 NSIS 实际安装/升级包体、第二台机器或跨真实自然日连续运行条件下验收。
