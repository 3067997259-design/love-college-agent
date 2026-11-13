# AN01 回执 — 地点分层与有限动画共享契约

日期：2026-11-13  
分支：`codex/modloader-v2`  
前置基线：`a4344a2`（IM04）  
本次提交：`SELF`  
结论：**已完成（纯共享契约与单元测试通过；未修改任何主进程/渲染进程消费方与内置地点包）**

## 范围与改动

- 新增 [world-animations.ts](../../../src/shared/world-animations.ts)：
  - 定义五种有限动画规格：`pendulum`、`light-drift`、`shimmer`（外景分层程序动画），以及兼容的 `sprite-sheet`、`webm-clip`（人物微动作方向）。
  - 定义 `WorldAnimationValidationError`、`validatePlaceAnimationManifest` 与 `projectWorldSceneAnimation`：严格拒绝 GIF、HTML/SVG、未知种类、越界参数、循环/逆序遮挡、与人物保护区重叠的摆动区域，以及与 `PlaceSceneLayout` 冲突的布局；内置 `worldEffect: 'none'`。
  - 定义 `WorldSceneAnimationView` 与纯函数 `resolveWorldAnimationPlayback`，固定 `reducedMotion`、`surface-disabled`、`missing-layer-asset`、`lights-out`、`sleeping`、`surface-occluded`、`document-hidden` 与 `active` 的优先级。
- 向后兼容扩展 [world.ts](../../../src/shared/world.ts) 与 [world-schema.ts](../../../src/shared/world-schema.ts)：为 `WorldContentManifest['content']` 增加可选 `animations`，为 `WorldAssets` 增加可选 `animationLayers`（互斥 `builtin` / `file` 且校验扩展名与 MIME 一致）。
- 扩展 [state.ts](../../../src/shared/state.ts) 与 [index.ts](../../../src/shared/index.ts)：为 `CompanionView` 增加可选 `awayAnimation?: WorldSceneAnimationView | null`，保持 `WorldAwayArt` 字段完全不变。
- 新增合同负例测试 [world-animations-contract.test.ts](../../../tests/unit/world-animations-contract.test.ts) 与合同说明 [world-animations.md](../../world-animations.md)，同步更新 [docs/README.md](../../README.md) 与 [批次状态](README.md)。

## 验证与证据

- 运行 `pnpm typecheck`、`pnpm lint`、`pnpm test`（详见 AN01 提交前验证输出，含 [world-animations-contract.test.ts](../../../tests/unit/world-animations-contract.test.ts)）与 `git diff --check`。

## 审阅

（留空待审）
