# IM02-R1 — 基础 Electron 接口清单修订

状态：检查脚本修订完成，2026-11-10，提交 `SELF`。仓库 LCA，分支 `codex/world-campus`，base `959f688a45f844f078d4fd83dcfe3fa195dba546`。仅修改 `scripts/smoke-electron.mjs` 的精确 preload 接口清单和本回执，不改变实现或开放新接口。

SH04 组合检查发现基础冒烟清单仍缺 EX04 的 `readExtensionOriginal` 和 IM02 的 `readArtifact`。已逐项核对 `src/preload/index.ts`，添加这两项，仍用 deepStrictEqual 拒绝任何额外方法。没有改为子集判断或放宽 renderer 权限。

`pnpm test:electron` 首次因该清单过时退出 1；修订后退出 0，覆盖初始/重启窗口、隔离、IPC、退订、原文限制、字体、CSP 和持久重启。日志分别为 `test-results/world-goals/SH04/electron-first-failure.txt` 和 `electron.txt`。测试运行于带 SH04 尚未提交实现的隔离工作区，不冒称 IM02 原始提交独立重跑，也不代表真实服务或安装验收。

执行模型已自审差异，独立审阅留空。SH04 主体仍单独提交；后续批次从本提交继续，前置接口提交不重写。

## 审阅

