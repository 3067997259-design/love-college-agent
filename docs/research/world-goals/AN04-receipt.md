# AN04 阶段回执：接入已采用动画与静态回退

- **状态**：已完成（D4 方案 1 全量采用并接入生产地点包；零真实模型/零付费调用；`src/shared/**` 零修改）
- **提交哈希**：本批提交（SELF，见 Git 历史；前置基线 `b1f0223eee0d3c8e9e7c0b0a0bd6156ff7caf54f`）
- **关联计划**：[world-bubble-goal-execution-path-20261109.md](../world-bubble-goal-execution-path-20261109.md)、[world-animations.md](../../world-animations.md)、[place-packs.md](../../place-packs.md)
- **结构化证据**：[world-an04-20261114.json](../evidence/world-an04-20261114.json)
- **D4 采用决策**：[d4-adoption.json](../../../art/prompts/2026-11-13-world-animations-an03/d4-adoption.json)

## 交付内容

### 1. 已采用运行期分层资源（方案 1）

全部 3 处外景动画及旧书店白天人物头部透明 WebM 已落盘 `src/renderer/src/assets/character/taozi/away/layers/` 并在 [manifest.json](../../../src/renderer/src/assets/character/taozi/away/layers/manifest.json) 与各包清单中校验接入：

| 文件名 | 尺寸 / 格式 | 大小 (Bytes) | SHA-256 |
| --- | --- | --- | --- |
| `swing-day-clean-plate.png` | `440x696` / `image/png` | `469757` | `4303435c8db50cbc62b8c66c629a2cc026538f290f171c5d2d656eda29958f19` |
| `swing-day-pendulum-layer.png` | `440x696` / `image/png` | `521111` | `87007553c73f98e5e96f85d3b4b790aa50ab6f7e8da3f8299134518fdddb2ae9` |
| `bookstore-day-head-loop.webm` | `288x240` (`24` 帧 @ `12fps`, `2000ms`) / `video/webm` | `74915` | `0808a7537b1dabc459571306e09bbf909f7daa2efc153fe30897a0646ec8643a` |

### 2. 生产包接入与回归夹具对齐

- **旧书店 (`lca.place.bookstore`)**：更新 [manifest.json](../../../packs/builtin/lca.place.bookstore/manifest.json)、[assets.json](../../../packs/builtin/lca.place.bookstore/assets.json) 并新增 [animations.json](../../../packs/builtin/lca.place.bookstore/animations.json)，接入昼/暮/夜外景光柱飘移与尘埃微闪，以及 `bookstore-taozi-head-day` WebM 头部动作（保留 `"onOccluded": "static-fallback"`）。
- **林间秋千 (`lca.place.swing`)**：更新 [manifest.json](../../../packs/builtin/lca.place.swing/manifest.json)、[assets.json](../../../packs/builtin/lca.place.swing/assets.json) 并新增 [animations.json](../../../packs/builtin/lca.place.swing/animations.json)，接入白天物理摆动秋千（`swing-clean-plate` + `swing-pendulum-layer`）与昼/暮/夜海面/树冠光斑。
- **海岸 (`lca.place.coast`)**：更新 [manifest.json](../../../packs/builtin/lca.place.coast/manifest.json) 并新增 [animations.json](../../../packs/builtin/lca.place.coast/animations.json)，接入昼/暮/夜海面波光与天光飘移（黄昏沿用 `"lighting": "ambient"`）。
- **验证夹具边界隔离**：[world-animation-fixture.ts](../../../src/main/validation/world-animation-fixture.ts) 仅在 `LCA_DEV_ANIMATION_FIXTURE=1` 时将 `lca.place.coast` 收敛为静态（保持 `test:world-an02` 合同不变）；[world-reading-service.test.ts](../../../tests/unit/world-reading-service.test.ts) 的 `upgradedPacks` 升级测试夹具在模拟旧书店包升版至 `1.3.0` 时同步更新存在的 `animations.json` `location.packVersion`。

### 3. 渲染器绘制顺序、缓存保活与静态回退

- **两遍合成与边界保护**：[WorldAnimationLayer.tsx](../../../src/renderer/src/book/animation/WorldAnimationLayer.tsx) 按 AN03 约定改为 Pass 1 绘制外景层 -> 按就绪外景层的 `protectedRegions` 执行 `clearRect` -> Pass 2 绘制角色 `sprite-sheet` / `webm-clip` 层，保障外景特效零侵入静帧人物与手臂区域的同时正常显示头部动作。
- **异步媒体加载保活**：移除随 `animation` prop 引用刷新而中止在途媒体加载的 `canceled` 标志，改用 `cache.get(id) !== entry` 校验并提升已就绪元素，消除快照频繁推送时 `<video>` / `<img>` 长期停留在 `loading` 的竞态。
- **按层降级与全链路回退**：单层资产请求失败（含缺失层）只标记该层至 `data-degraded-layers` 并保持已就绪外景层继续播放；`reduced-motion`、Book 遮挡（`onOccluded: "static-fallback"`）与熄灯（`lightsOut`）时立即释放 `<canvas>` / `<video>` 并回退静帧底图，Mini 窗则降级人物层、安全续播外景光影。

## 验证证据与持续遥测

### Electron 真实渲染与 Pixel / CPU / 内存证据 (`pnpm test:world-an04`)

- 执行脚本：[scripts/smoke-world-an04.mjs](../../../scripts/smoke-world-an04.mjs)（`LCA_DEV_ANIMATION_FIXTURE` 未开启，`realProvider = false`，`paidCalls = 0`，`pageErrorCount = 0`，`consoleErrorCount = 0`，预期 `webRequest` 拦截 1 次缺层请求 `expectedMissingLayerAborts = 1`）。
- **4.5 秒持续运行遥测（旧书店日景）**：`durationMs = 4505`，`rafCallbacks = 744`，`effectiveDisplayFps = 165.14`，`p95DeltaMs = 6.2`，`maxDeltaMs = 6.4`，`framesOver50ms = 0`，`headSampleCount = 7`，`headLoopMaxChangedPixels = 1979`，`cpuSampleCount = 18`，`avgTotalProcessCpuPct = 2.57%`，`peakTotalProcessCpuPct = 3.44%`，`peakWorkingSetMB = 1206.14`，`rendererHeapStartMB = 14.5`，`rendererHeapEndMB = 14.5`，`rendererHeapDeltaMB = 0`。

| 场景检查点 | 画布尺寸 | 保护区侵入非零像素 | 活动探测 maxProbeDiffRatio | 探测 maxProbeAlpha | 补充结论 |
| --- | --- | --- | --- | --- | --- |
| 旧书店日景 (`bookstoreDay`) | `1536x1024` | `taozi-left-arm: 0`, `taozi-body-below-head: 0` | `0.9478` | `255` | 角点像素 `[0,0,0,0]`；导出合影 PNG 通过 |
| 旧书店迷你窗 (`bookstoreMini`) | `1536x1024` | `protected-0..2: 0` | `0.1567` | `21` | Book 释出 `<canvas>`/`<video>`；Mini 仅播外景光束与尘埃 |
| 旧书店夜景 20:15 (`bookstoreNight`) | `1536x1024` | `protected-0..2: 0` | `0.0811` | `14` | `reduced-motion` 与 `lightsOut` 回退静态/回房（`0` 动画层） |
| 秋千日景 (`swingDay`) | `1516x1037` | `protected-0..3: 0` | `0.2154` | `255` | 欠层拦截时标 `swing-pendulum-day` 降级且外景光斑继续播放 |
| 海岸黄昏 (`coastEvening`) | `1517x1037` | `protected-0: 0` | `0.0309` | `24` | `"lighting": "ambient"`，零轮廓溢出，重启回到房间 |

- **Electron 视觉截图校验产物（`test-results/world-goals/AN04/electron/`，已由 `.gitignore` 排除，未入库）**：

| 截图 | 大小 (Bytes) | SHA-256 |
| --- | --- | --- |
| `01-bookstore-day-book.png` | `929634` | `166d52bc0815a81b3050ade74c5cc469006765ca9838a660b763d8cf839cf15e` |
| `02-bookstore-resized.png` | `635950` | `5a9111233873011207808161eb9cb3069ae877943d8c873cb0e3a28a871385bc` |
| `03-bookstore-mini.png` | `206636` | `2dc3ec99c0adc3b0bb9a5bd17b4dd9da4df6844382cd3ccf676c2f0d06d7a56c` |
| `04-bookstore-night.png` | `919424` | `5c83508ba47d03c98cb865356dab604208451d08b4c5df2c9a036637121d77c8` |
| `05-swing-day-pendulum.png` | `992911` | `e0afabd1a749686c2f0d6e228247021a3e6e42f4a603b43a04df6a08e27d8aa9` |
| `06-coast-evening.png` | `970392` | `ed5a0d7b45f154e1ef4514e951ddacb2f97af1a277eee442908f6004cd2db328` |

### 静态、单测与回归检查汇总

| 命令 | 作用域与时机 | 结果 |
| --- | --- | --- |
| `pnpm typecheck` | 修复 `world-reading-service.test.ts` 后 | 通过 (`tsc --noEmit` node + web) |
| `pnpm lint` | 修复测试夹具后与最终文档落盘后 | 通过 (`eslint .` 0 错误) |
| `pnpm test` | 修复 `world-reading-service.test.ts` 后全量单测 | `181` 通过、`3` 跳过（环境依赖集成测试）、`0` 失败（共 `184` 文件 / `1360` 用例通过、`9` 跳过） |
| `pnpm test:world-animations` | 修复后重跑动画契约、播放器单测与编码核验 | `2` 文件 `14/14` 通过；`world-animation-check.mjs` 返回 `ok: true` |
| `pnpm test:world-an02` | `WorldAnimationLayer.tsx` 改动后（纯文档更新前） | 通过（`LCA_DEV_ANIMATION_FIXTURE=1`, `ok: true`, `4` 张截图） |
| `pnpm test:world-an04` | `WorldAnimationLayer.tsx` 改动后（纯文档更新前） | 通过（生产包直出，`ok: true`, `6` 张截图） |
| `git diff --check` | 最终文档落盘后 | 通过（无空白字符或换行异常） |

## 审阅

- 本批执行模型完成编码、全量回归与 Electron 端到端实测；提交后即交由 **阶段 8 独立审阅（`AN01–AN04`）** 与后续 `PK01` 规划。
