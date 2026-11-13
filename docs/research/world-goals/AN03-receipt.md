# AN03 阶段回执：提交世界动画候选与循环证据

- **状态**：已完成（等待 D4 人审采用；未修改 `src/**` 或 `packs/builtin/**`）
- **提交哈希**：本批提交（见 Git 历史）
- **关联计划**：[world-bubble-goal-execution-path-20261109.md](../world-bubble-goal-execution-path-20261109.md)、[world-animations.md](../../world-animations.md)
- **结构化证据**：[world-an03-20261113.json](../evidence/world-an03-20261113.json)

## D3 授权与真实调用账本

- 在 D6（外景分层程序动画优先、兼顾人物微动兼容）与 D3（方案 B：最多 4 次、总预算 `0.50 USD`、`gpt-image-2.6-sunburst`、`retry: "never"`、`failureCounts: true`、`unknownCounts: true`、`stopOnFailure: true`）授权下执行：
  1. `swing-day-clean-plate`：HTTP `200`，耗时 `41.7s`，花费 `61767` micros（`0.0618 USD`），输出 `1024x1024`；移除秋千绳索、木板与打开的书并补全树叶、海面与草地。
  2. `bookstore-day-sprite-3x2`：HTTP `200`，耗时 `49.3s`，花费 `118750` micros（`0.1187 USD`），输出 `3072x2048`；生成书店白天头部轻微眨眼/看视角/回看书架的 `3x2` 连续动作网格。
- 实际总计：**2 / 4 次**，合计 **`180517` micros（`0.1805 USD`）**，零重试、零停机拦截，所有提示词与账本范围内资产位于跟踪目录 [art/prompts/2026-11-13-world-animations-an03/](../../../art/prompts/2026-11-13-world-animations-an03/README.md)，真实原始导出与合成中间产物位于被 `.gitignore` 忽略的 `art/retouch/2026-11-13-world-animations-an03/`。

## 交付内容

1. **三处地点候选动画清单**（已按 `validatePlaceAnimationManifest` 通过，暂存提示词目录待 D4 拍板后于 `AN04` 合入包内）：
   - [bookstore-animations.candidate.json](../../../art/prompts/2026-11-13-world-animations-an03/bookstore-animations.candidate.json)：旧书店昼/暮/夜纯外景光柱飘移（`light-drift`）与尘埃/玻璃微闪（`shimmer`），严格对齐现有 [scene.json](../../../packs/builtin/lca.place.bookstore/scene.json) 三处人物保护区并兼容全部细节变体。
   - [bookstore-animations-with-character.candidate.json](../../../art/prompts/2026-11-13-world-animations-an03/bookstore-animations-with-character.candidate.json)：在旧书店外景层之上叠加白天人物头部透明 WebM（`288x240`、`12fps`、`2000ms`），供 D4 比较采用。
   - [swing-animations.candidate.json](../../../art/prompts/2026-11-13-world-animations-an03/swing-animations.candidate.json)：秋千白天绳索木板物理摆动（`pendulum`，支点 `y=0`、摆幅 `1.6 deg`、`5600ms`）叠加昼/暮/夜海面粼光与树冠光斑；四块人物保护区与秋千摆动盒零重叠。
   - [coast-animations.candidate.json](../../../art/prompts/2026-11-13-world-animations-an03/coast-animations.candidate.json)：海岸昼/暮/夜远海波光粼粼（`shimmer`）与海岸天光飘移（`light-drift`），保护人物剪影区。
2. **离线工具链实测证据**：
   - `verify-exterior-layers`（秋千清洁底板 + 独立秋千层）：`protectedRegionIntrusionPixels = 0`、`outsideRegionDiffPixels = 0`、`neutralMadInsideRegion = 2.3606`。
   - `compose-sprite-sheet`（书店 `3x2` `864x480`）：`contourViolationPixels = 0`、`maxProtectedRegionMad = 0.0`、`seamMadFirstLast = 6.8092`。
   - `encode-webm`（`24` 帧 `@ 12fps` VP9+Alpha `74915` bytes）：`audioStreams = 0`、`vp9AlphaPreserved = true`、`transparentMeanAlpha = 0.004`、`opaqueMeanAlpha = 254.424`。
3. **D4 视觉评审材料**：四张多视图/叠合校验拼板已输出至 `art/retouch/2026-11-13-world-animations-an03/qa/` 并同步提交至对话交互审阅单 `world-an03-review.md`。

## 验证证据

- 四份 `.candidate.json` 经临时校验脚本调用 `validatePlaceAnimationManifest`、`projectWorldSceneAnimation` 与 `resolveWorldAnimationPlayback` 全量通过（书店清单联动 `sceneLayout` 与四类静帧细节变体）。
- `pnpm test:world-animations`、`pnpm typecheck`、`pnpm lint`、`git diff --check` 通过。
- 工作区边界检查确认零改动 `src/**`、`packs/builtin/**` 与 `src/renderer/src/assets/character/taozi/away/layers/manifest.json`。

## AN04 接线注意事项

- 当前 [WorldAnimationLayer.tsx](../../../src/renderer/src/book/animation/WorldAnimationLayer.tsx) 约第 407 行在渲染循环末尾统一对 `protectedRegions` 执行 `clearRect`。若 D4 选择采用书店人物头部 `webm-clip` 与外景光影共同播放，进入 `AN04` 时须调整绘制顺序为：**先绘制全部外景层并执行保护区 `clearRect`，再绘制人物 `webm-clip` / `sprite-sheet` 图层**，以免外景防侵入清零把人物小动作层一并抹除。

## 审阅

- 本批执行模型自审完成；正等待用户完成 **D4 视觉采用拍板** 后开启 `AN04`。
