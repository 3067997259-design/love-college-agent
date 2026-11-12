# WB12-I2 — 书本阅读绑定命令与状态投影接口

状态：共享命令与安全投影接口完成，单元测试、类型检查与静态边界检查通过；主进程消费方与书页交互待 WB12 接入。

基线：`codex/modloader-v2` / `d6ddb7a`（书店 v2 正式运行资产接入），本次独立接口提交遵循 `src/shared/` 先行原则。

## 改动

- 在 [world-reading.ts](../../../src/shared/world-reading.ts) 补齐 `readingProgressViewSchema`、`bookReadingViewSchema` 与 `worldReadingCommandSchema`（`world.reading.bind`、`world.reading.revoke`、`world.reading.read`、`world.reading.open`）。
- 命令契约仅接受书本实例 ID、绑定 ID、范围覆盖类型、权利依据与有序区间；拒绝任何本机路径、原文片段、活跃 grant 或 owner 字段经 renderer 传入。
- 在 [world.ts](../../../src/shared/world.ts) 为 `WorldSouvenirView` 增加可选 `reading?: 'bind-local-text'`，为 `WorldLifeView` 增加可选 `readings?: readonly BookReadingView[]`；在 [commands.ts](../../../src/shared/commands.ts) 将 `WorldReadingCommand` 并入 `AppCommand`。
- 同步更新[阅读合同](../../world-reading.md)与 [world-reading.test.ts](../../../tests/unit/world-reading.test.ts)，保留全部 WB12-I1 纯校验用例与内置包未启用状态，新增命令与投影负例校验。

## 验收

| 检查 | 结果 |
| --- | --- |
| `pnpm exec vitest run tests/unit/world-reading.test.ts` | 1 文件、10 项通过（含 WB12-I1 8 项与 WB12-I2 2 项） |
| `pnpm typecheck` | 退出 0 |
| `pnpm exec eslint src/shared/world-reading.ts src/shared/world.ts src/shared/commands.ts tests/unit/world-reading.test.ts` | 退出 0 |
| `git diff --check` | 通过 |

下一步在 WB12 消费方批次接入主进程阅读服务、DSH 私有分段读取、书架交互与合成验收。
