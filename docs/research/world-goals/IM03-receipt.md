# IM03 — 世界事实驱动的异步场景小图生成链

状态：主进程 `SceneBrief` 纯事实编译器、OpenAI/Flare 通用图片供应者、预算/账本隔离、D5 默认关闭、世界与主人作用域隔离、`ArtifactHub` 隐藏/恢复支撑与合成单元测试完成；书页 UI、日记关联与 `.lca-save` 恢复待 IM04 接入。

基线：`codex/modloader-v2` / `d105e05`（IM03-I1），所有验证基于合成服务与本地夹具，不包含真实模型/真实生图 API 调用与 Electron 端到端 UI 验收。

## 改动

- **共享制品预算与受控制品扩展**：
  - [budget.ts](../../../src/main/artifacts/budget.ts)：支持 `unlimited` 策略并兼容旧版只读账本条目。
  - [managed-store.ts](../../../src/main/artifacts/managed-store.ts)：`writeSanitizedPng` 清理非图像辅助块（如 `tEXt`）并对输入大小/尺寸/魔数校验后原子写入 `managed-artifacts/blobs/`。
  - [hub.ts](../../../src/main/artifacts/hub.ts)：扩展 `issueViewToken` 支持为 `hidden` 的当前制品签发 `viewToken` 以供 `artifact.show` 解除隐藏（同时保留 `readUser` 对隐藏或跨客户制品的读取阻断）；`artifactInfo` 校验 `.blob` 实体文件存在性；`loadHistoricalArtifacts` 防止覆盖已可读的当前条目，并在 `archiveWorldArtifacts` / `clearWorldArtifacts` 中支撑 IM04 只读存档。
- **配置与命令桥接**：
  - [providers.ts](../../../src/main/config/providers.ts)、[model-settings.ts](../../../src/main/config/model-settings.ts)：独立 `imageService`（`services.image`）凭据与脱敏投影，凭据不出主进程。
  - [v12-commands.ts](../../../src/main/bridge/v12-commands.ts)、[controller.ts](../../../src/main/bridge/controller.ts)：接入 `models.service.save`（`'image'`）及 `world.scenes.configure` / `world.scenes.regenerate`，区分 `'stale-epoch'` / `'quota-exhausted'` 错误码并经统一通道投影 `worldScenes`。
- **OpenAI/Flare 通用生图供应者与场景服务**：
  - [flare-image-provider.ts](../../../src/main/world/flare-image-provider.ts)：实现 OpenAI `/v1/images/generations` 协议适配（严格 `depictsCharacter: false` 与无人物负向约束，超时与中途断网返回 `effect: 'possible'` 记账提示，客户端或已知业务失败返回 `'none'`）。
  - [registry.ts](../../../src/main/world/registry.ts)、[scenes.ts](../../../src/main/world/scenes.ts)、[index.ts](../../../src/main/index.ts)：实现 `createWorldScenes` 纯世界事实 `SceneBrief` 编译器（仅消费安全世界位置/时段/氛围标签，屏蔽私密对话与原文）、D5 默认关闭策略、观测后顺序补全、按 `(owner, worldId)` 隔离设置账本与小图缓存账本、失败静态回退不改 `life.facts`、缺 `.blob`/卸载世界包自动降级，以及 `regenerate` 在保留旧缓存前提下按新 `bypassCache` 刷新。
- **合成检查与脚本**：
  - [world-scenes-service.test.ts](../../../tests/unit/world-scenes-service.test.ts)、[artifact-budget.test.ts](../../../tests/unit/artifact-budget.test.ts)、[artifact-hub.test.ts](../../../tests/unit/artifact-hub.test.ts)、[world-scenes-check.mjs](../../../scripts/world-scenes-check.mjs) 与 [package.json](../../../package.json)（`test:world-scenes`）。

## 验收（合成环境）

| 检查 | 结果 |
| --- | --- |
| `pnpm typecheck` | 退出 0 |
| `pnpm lint` | 退出 0 |
| `pnpm test:world-scenes` | 4 文件通过（44 项测试，涵盖 D5 默认关闭、无原文泄漏、PNG `tEXt` 净化、缓存命中与重新生成保留旧图/删图降级、count/cost/unlimited 额度、HTTP 500/429 静态回退、`artifact.hide`/`show` 权限） |
| `pnpm test:artifact-providers` | 退出 0（`checks: 10`, `starts: 5`, `modelRequests: 0`, `externalServiceRequests: 0`） |
| `pnpm test` (`vitest run`) | 178 文件通过、3 文件按既定条件跳过；1341 测试通过、9 跳过 |

说明：以上验证全部使用合成 HTTP/Fake 供应者与内存/临时目录夹具；真实图像生成接口与书页视觉渲染待 IM04 及后续真实探针按需核验。
