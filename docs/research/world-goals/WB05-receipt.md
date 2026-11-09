# WB05：格式文档与 0A 统一验收

状态：本批完成，2026-11-10。分支 `codex/world-0a`，worktree `D:\lca-workspace\worktrees\lca-world-0a`。本批基线 `dc7ccf7b0b165c94afd8dd13cf79bcaf1454d3b0`；前置为 WB04 及两个独立修订 WB03-R1/WB05-R1。本批提交 `SELF`。

交付 [地点内容包格式](../../place-packs.md)、docs 导航、插件/技术说明、计划状态与 D1 决定同步、[完整 0A 阶段回执](../world-bubble-0a-receipt-20261110.md)，以及 `scripts/smoke-world-0a.mjs` 旧日志实际书页/迷你窗验收工具。

统一 typecheck/lint 退出 0；全仓单测 1112 通过、8 项显式 PostgreSQL 集成项跳过；基础 Electron 修订后通过；life/journal/backup 三探针全部通过。新增旧日志 Electron 验收三例通过、6 张截图，核对旧字节前缀、规范新行、书页与迷你窗；该脚本 eslint 通过。四项目标、七项不变条件、失败记录与全部证据路径详见阶段回执。WB04 的最终三图主体区域逐像素无差异，素材目录无变更。

执行模型完成工程与证据自审，不冒称独立审阅、实际安装、真实服务或人审采用。基础 Electron 旧清单失败已通过单独 WB05-R1 修订，WB05 未混入产品功能补丁。9 份文档的 130 个本地链接全部存在（`WB05/docs-links.json`），`git diff --check` 通过。原五个批次完成，附加两个修订均有独立提交；整个顺序 1–12 队列继续，尚未完成。

数据及回退：本批只新增验收工具和文档，合成旧行仅追加到关闭后的随机测试 profile。日用数据、原始素材和凭据不参与；文档回退不需要迁移日志。下一批 WB06 使用已核验的 0A 提交作为基线，按已授权队列推进，D1 已确定。

## 审阅
