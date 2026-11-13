# IM03-I1 — 运行时场景小图生成设置与书页投影接口

状态：共享契约与合同测试完成，单元测试、类型检查与静态边界检查通过；主进程编译器、图片适配与书页消费方待 IM03–IM04 接入。

基线：`codex/modloader-v2` / `0d6df06`（WB12），本批遵循 `src/shared/` 独立接口先行的原则，不改动任何主进程、preload 或 renderer 消费方。

## 改动

- 在 [artifact-providers.ts](../../../src/shared/artifact-providers.ts) 为 `artifactBudgetPolicySchema` 增加可选 `unlimited` 标记，并约束其仅在 `dailyCalls: 0` 与 `dailyMaximum: null` 时有效，兼容现有策略结构。
- 在 [world-scenes.ts](../../../src/shared/world-scenes.ts) 新增 D5 与 IM04 共享契约：
  - `worldSceneLimitSchema`（按张数上限 `count`、按每日消费金额 + 单张上限 `cost`、不限每日上限 `unlimited`）。
  - `worldSceneImageTargetSchema` 与 `worldSceneTargetOptionSchema`（已配置的生图服务或已注册的 DSH `image` 供应者）。
  - `worldSceneSettingsViewSchema` 强制开启状态必须同时选定 `target` 与 `limit`。
  - `worldSceneVignetteViewSchema` / `worldScenesViewSchema` 投影出游场景小图状态、artifact 引用、显示 token、隐藏标记、静态回退键与只读 `historical` 约束（存档条目禁止标为 `canRegenerate: true`）。
  - `worldSceneCommandSchema`（`world.scenes.configure`、`world.scenes.regenerate`），拒绝前端传入路径或自定义 prompt。
- 在 [state.ts](../../../src/shared/state.ts) 为 `ModelSettingsView` 增加可选 `services.image` 与脱敏 `imageService`（仅含供应商标签、脱敏主机与模型名），为 `AppSnapshot` 增加可选 `worldScenes`，为 `DiaryRead` 增加可选 `sceneVisitIds`。
- 在 [commands.ts](../../../src/shared/commands.ts) 将 `models.service.save` 扩展为 `'tts' | 'rodin' | 'image'` 并将 `WorldSceneCommand` 并入 `AppCommand`。
- 同步更新[场景合同](../../world-scenes.md)、[制品与供应者合同](../../artifact-providers.md)、[合同负例测试](../../../tests/unit/world-scenes.test.ts)与 [artifact-providers-contract.test.ts](../../../tests/unit/artifact-providers-contract.test.ts)。

## 验收

| 检查 | 结果 |
| --- | --- |
| `pnpm exec vitest run tests/unit/world-scenes.test.ts tests/unit/artifact-providers-contract.test.ts` | 2 文件通过 |
| `pnpm typecheck` | 退出 0 |
| `pnpm exec eslint ...`（改动 TS 文件） | 退出 0 |
| `git diff --check` | 通过 |

下一步按顺序进入 IM03（主进程 `SceneBrief` 编译器、OpenAI/Flare 生图适配、世界作用域缓存、预算与静态回退）与 IM04（书页 UI、隐藏/重生成、可选日记插图与 `.lca-save` 恢复）。
