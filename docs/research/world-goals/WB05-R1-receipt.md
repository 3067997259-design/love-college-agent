# WB05-R1：基础 Electron 冒烟清单对齐既有接口

状态：修订完成，2026-11-10。基线 `ab03623c8d0b48aed5d04ba1bc8b03cb3a0365e2`，分支 `codex/world-0a`。本批提交 `SELF`，只含 `scripts/smoke-electron.mjs` 与本回执。

统一 0A 验收的首轮 `pnpm test:electron` 在精确 preload 方法清单断言处失败。实际多出 `readConnectionTest`、`readMemberSteps`；核对 `git show ada6054:src/preload/index.ts`，两者在 WB01 之前已存在，非世界泡新增权限。当前 shared 合同、preload 和 IPC 一致；IPC 限定 book 窗口，controller 分别验证模型槽位和成员地址。

修订将两个已有方法加入精确预期清单，并实际调用非法槽位、非法成员参数，要求均拒绝。未改应用接口、权限或实现，没有把额外任意方法放行。

验收：`pnpm exec eslint scripts/smoke-electron.mjs` 退出 0；重跑 `pnpm test:electron` 退出 0，实际 Electron 的初次与重启字体/CSP、隔离、IPC、取消订阅、受限读取、日页持久化和旧 epoch 拒绝均通过。两个非法参数也通过拒绝断言。证据在 `test-results/world-goals/WB05-R1/`；原始失败保留于 `test-results/world-goals/WB05/electron.txt`。

所有数据来自独立 smoke profile 和不存在的测试 providers 路径，无真实模型调用。执行模型自审；只调整测试，回退不涉及用户数据。WB05 的格式文档仍未提交，不包含在本修订。

## 审阅
