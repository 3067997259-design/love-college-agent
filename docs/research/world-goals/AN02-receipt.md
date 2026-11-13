# AN02 完成回执（动画：实现受限播放器与合成工具）

- 状态：已完成并发起提交前验证
- 提交哈希：`SELF`
- 关联计划：顺序 8（AN02：`动画：实现受限播放器与合成工具`，依据 D6 方向：优先外景分层程序动画并兼容精灵表 / 透明 WebM；0 次真实外部调用 `realProvider: false`, `paidCalls: 0`；未改动 `src/shared/*` 与生产 `packs/builtin/*`）

## 交付内容

1. **主进程校验与投影**：
   - [manifest.json](../../../src/renderer/src/assets/character/taozi/away/layers/manifest.json)：新建外出动画图层与 WebM 空清单骨架（待 AN03/AN04 审核采用后填表）。
   - [registry.ts](../../../src/main/world/registry.ts)：新增 `'invalid-animation'` 错误码、校验 `animationLayers` 与 `manifest.content.animations`，并实现 `animationForPlace` 投影。
   - [controller.ts](../../../src/main/bridge/controller.ts)：同步映射 `snapshot.companion.awayAnimation`。
   - [world-animation-fixture.ts](../../../src/main/validation/world-animation-fixture.ts) 与 [index.ts](../../../src/main/index.ts)：新增隔离开发夹具 `LCA_DEV_ANIMATION_FIXTURE=1`（仅非打包开发态生效）。
2. **Renderer 受限播放器与界面接入**：
   - [index.html](../../../src/renderer/index.html)：CSP 增补 `media-src 'self' blob: lca-media:;`。
   - [animationAssets.ts](../../../src/renderer/src/book/animation/animationAssets.ts)、[playerLease.ts](../../../src/renderer/src/book/animation/playerLease.ts)、[proceduralMath.ts](../../../src/renderer/src/book/animation/proceduralMath.ts)、[WorldAnimationLayer.tsx](../../../src/renderer/src/book/animation/WorldAnimationLayer.tsx)、[animation.css](../../../src/renderer/src/book/animation/animation.css)：实现单表面租约、FPS 上限、重叠保护区显式清零、`data-photo-omit` / `data-photo-ready` 与完整卸载清理。
   - [LeftPage.tsx](../../../src/renderer/src/book/LeftPage.tsx)、[AwayScene.tsx](../../../src/renderer/src/book/life/AwayScene.tsx)、[MiniCompanion.tsx](../../../src/renderer/src/companion/MiniCompanion.tsx)：接入左页外景与迷你陪伴窗，互切时由主控状态自动暂停非活跃表面。
3. **离线分层核验、精灵表与透明 WebM 工具链**：
   - [world_animation_tools.py](../../../art/tools/world_animation_tools.py) 与 [world-animation-workflow.ts](../../../art/tools/world-animation-workflow.ts)：实现外景摆动保护区检查、`hair-silhouette` 轮廓带精灵表拼合与 `libvpx-vp9` `yuva420p` 透明 WebM 编解码核验。

## 本地与合成验证证据

- `pnpm test:world-animations`：契约、播放器与租约数学 13/13 单测通过；离线工具链脚本 `scripts/world-animation-check.mjs` 验证保护区 0 侵入、精灵表轮廓 0 越界、VP9 透明 WebM 解码保真（`transparentMeanAlpha: 0.019`, `opaqueMeanAlpha: 254.98`）。
- `pnpm typecheck` & `pnpm lint`：全部通过（0 时钟/定时器边界与 renderer 越权导入错误）。
- `pnpm test`：全套单元测试通过（`181 passed | 3 skipped (184)` 文件，`1358 passed | 9 skipped (1367)` 用例）。
- `node scripts/smoke-world-an02.mjs`：隔离 Electron E2E 验证通过（`protectedAlphaPixels: 0`、`history.photo.capture` 清洁通过、大小窗互斥暂停/恢复、`prefers-reduced-motion` 清理画布回退、熄灯回房与秋千缺层静态回退 `0` 页面/控制台错误），人工检查 4 张截图干净。
- `pnpm test:mini` & `pnpm test:history`：既有迷你窗与历史拍照全流程回归通过。
