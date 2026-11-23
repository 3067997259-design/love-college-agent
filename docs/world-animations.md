# 地点分层与有限动画合同

状态：AN01 共享契约（`src/shared/world-animations.ts`）、AN02 受限播放器/注册表校验/离线工具链、AN03–AN04 已采用动画（旧书店、秋千、海岸）均已落地；`CP-CAFE-02` 进一步为 `lca.place.cafe`（`1.2.0`）接入三时段纯外景程序化光影（`packs/builtin/lca.place.cafe/animations.json`）。

## 定位与 D6 方向

- **D6 优先级**：优先落地外景分层程序动画（`pendulum`、`light-drift`、`shimmer`），Place Pack 仅声明数据参数，不携带可执行脚本。
- **人物小动作兼容**：同一契约兼容全彩精灵表（`sprite-sheet`）与带透明通道 WebM 片段（`webm-clip`），供离线合成工具与后续可选方向使用；未选方向不生产正式运行时候选。
- **纯表现边界**：所有剪辑固定 `worldEffect: 'none'`，动画状态仅影响视觉表现，不推进业务时间、出行结算、事件记录或物品获得。

## 契约与校验规则

契约位于 [world-animations.ts](../src/shared/world-animations.ts)，并在 [world.ts](../src/shared/world.ts)、[world-schema.ts](../src/shared/world-schema.ts) 与 [state.ts](../src/shared/state.ts) 增加向后兼容的可选字段：

1. **禁止 GIF 与不安全格式**：拒绝 `image/gif`、`.gif`、HTML/SVG 或未知 `spec.kind`，仅允许有界 `image/png`、`image/webp` 与 `video/webm`。
2. **锚点、遮挡与保护区**：
   - 每个 `clip` 的有效区域须完全落在对应 `anchor.region` 内；`sprite-sheet` / `webm-clip` 仅限 `character` 角色锚点。
   - `layers` 的 `order` 唯一且 `occludes` 仅允许指向 `order` 更低的图层，禁止自遮挡或环。
   - `pendulum` 区域禁止与 `face` / `ribbon` / `clothes` 保护区重叠（`protected-region-unmasked`）；运行时绘制阶段也按 `protectedRegions` 清零透明覆盖像素。
3. **跨表面播放与降级优先级（`resolveWorldAnimationPlayback`）**：
   - 无动画 → `reduced-motion`（固定 `static-fallback`） → 当前表面未启用 → 缺层回退 → `lightsOut` → `sleeping` → 表面被遮挡 / 书本与小窗互斥切换（`activeWindowMode !== surface`） → 页面隐藏 → `playing`。
   - 书本（`book`）与迷你陪伴窗（`mini`）严格受限于各自的 `maxFpsBook` / `maxFpsMini`，同一时刻仅活跃窗口允许运行帧循环。

## AN02 运行时实现与离线合成工具

1. **主进程注册表与投影**（[registry.ts](../src/main/world/registry.ts)、[controller.ts](../src/main/bridge/controller.ts)）：
   - `parseWorldPack` 校验 `assets.json` 的 `animationLayers`（对应 [layers/manifest.json](../src/renderer/src/assets/character/taozi/away/layers/manifest.json)）与 `manifest.content.animations`，不合法时抛出 `WorldPackError('invalid-animation')` 等固定错误码。
   - `animationForPlace` 按 `placeId` / `daypart` / 当前 `staticAssetKey`（含兼容细节变体）通过 `projectWorldSceneAnimation` 投影 `snapshot.companion.awayAnimation`。
   - 隔离开发夹具（[world-animation-fixture.ts](../src/main/validation/world-animation-fixture.ts)）仅在未打包开发模式且显式设置 `LCA_DEV_ANIMATION_FIXTURE=1` 时启用，用于离线端到端回归，不修改生产包。
2. **Renderer 受限播放器与页面接线**（[WorldAnimationLayer.tsx](../src/renderer/src/book/animation/WorldAnimationLayer.tsx)）：
   - [playerLease.ts](../src/renderer/src/book/animation/playerLease.ts) 保证每个表面（`book` / `mini`）同一时刻至多存在一个激活的 `requestAnimationFrame` 循环；`quantizeFrameStep` 严格限制帧率；全程使用 `performance.now()` 与 `requestAnimationFrame`，禁用业务时钟与全局变量计时器。
   - 重叠保护区显式在每帧绘制末尾通过 `ctx.clearRect(...)` 逐一清零（不使用 `evenodd` 裁剪），防止光影叠加侵入人物脸部、丝带或衣物区域。
   - 外层带 `data-photo-omit`，`<canvas>` 设 `data-photo-ready="true"`，兼容历史拍照隔离；进入 `static-fallback` 或卸载时立即取消 `rAF`、释放租约并停止/清空离屏 `<video>`。
   - [index.html](../src/renderer/index.html) CSP 增加 `media-src 'self' blob: lca-media:;`；分别接入 [AwayScene.tsx](../src/renderer/src/book/life/AwayScene.tsx)（经 [LeftPage.tsx](../src/renderer/src/book/LeftPage.tsx) 传入 `occluded`）与 [MiniCompanion.tsx](../src/renderer/src/companion/MiniCompanion.tsx)。
3. **离线验证、精灵表与透明 WebM 工具链**（[world_animation_tools.py](../art/tools/world_animation_tools.py)、[world-animation-workflow.ts](../art/tools/world-animation-workflow.ts)）：
   - `verify-exterior-layers`：校验清洁底板与动效层在中性角与 `±amplitudeDeg` 摆角下对人物保护区侵入像素为 `0`、目标区域外零差值，并生成三联预览表。
   - `compose-sprite-sheet`：按 `characterContourMask` 校对头发剪影带越界像素（`0`）、人物保护区漂移 MAD 与首尾帧接缝 MAD，拼合 RGBA PNG 精灵表（上限 `4096×4096`）。
   - `encode-webm`：使用 `libvpx-vp9`（`-pix_fmt yuva420p -auto-alt-ref 0 -an`）编码无音频透明通道 WebM，再由 `libvpx-vp9` 解码回 RGBA 帧逐像素核对透明底与前景 Alpha 保真。

## AN03 正式候选与循环证据（D4 已采用）

- **D3 授权与实际账本**：在 `D6` + `D3`（方案 B，`gpt-image-2.6-sunburst`，上限 4 次 / `0.50 USD`）授权下共发起 **2 / 4 次** 真实生成（`swing-day-clean-plate`、`bookstore-day-sprite-3x2`），零重试，合计花费 **`0.1805 USD`**；详细范围、票据与哈希见 [d3-authorization-scope.json](../art/prompts/2026-11-13-world-animations-an03/d3-authorization-scope.json) 与 [world-an03-20261113.json](research/evidence/world-an03-20261113.json)。
- **三处地点候选清单**：[候选归档](../art/prompts/2026-11-13-world-animations-an03/README.md) 包含四份已通过 `validatePlaceAnimationManifest` 与 `projectWorldSceneAnimation` 校验的 `.candidate.json`（旧书店纯外景、旧书店外景+人物头部 WebM、秋千物理摆动+海面/树荫光斑、海岸波光/天光）；经 **D4 拍板（方案 1）** 已在 `AN04` 全部采用并接入正式包。

## AN04 已采用动画与运行期接入

- **D4 采用范围与正式图层（方案 1）**：[d4-adoption.json](../art/prompts/2026-11-13-world-animations-an03/d4-adoption.json) 记录用户拍板采用全部 3 处地点外景动画及 `bookstore-day` 人物头部透明 WebM，具体接入 [packs/builtin/lca.place.bookstore/animations.json](../packs/builtin/lca.place.bookstore/animations.json)、[packs/builtin/lca.place.swing/animations.json](../packs/builtin/lca.place.swing/animations.json) 与 [packs/builtin/lca.place.coast/animations.json](../packs/builtin/lca.place.coast/animations.json)；三个新增运行期分层文件落地于 `src/renderer/src/assets/character/taozi/away/layers/`（`swing-day-clean-plate.png`、`swing-day-pendulum-layer.png`、`bookstore-day-head-loop.webm`），详细 SHA-256 见 [AN04 回执](research/world-goals/AN04-receipt.md) 与 [world-an04-20261114.json](research/evidence/world-an04-20261114.json)。
- **合成绘制顺序与边界保护**：[WorldAnimationLayer.tsx](../src/renderer/src/book/animation/WorldAnimationLayer.tsx) 执行两遍合成：Pass 1 先绘制 `procedural-overlay` 与 `sprite-sheet` 外景层，随后对已就绪外景层的 `protectedRegions` 执行 `clearRect` 清理，Pass 2 再绘制含非静态 `protectedRegions` 的角色动画层（`sprite-sheet` / `webm-clip`），避免旧书店左侧光束与漂浮尘粒越界覆盖人物轮廓，同时保留头部 WebM 摆头表现。
- **异步媒体加载保活与按层回退**：`WorldAnimationLayer.tsx` 移除因父级 `animation` prop 引用刷新而把在途 `<video>` / `<img>` 加载卡死在 `loading` 的 `canceled` 标志，改为基于当前缓存条目比对并在就绪时提升状态；任一层加载失败（含真实文件请求中止场景）时将该层记入 `data-degraded-layers` 并保持其余外景层运行，不再整包清空。
- **遮挡、减弱动态与熄灯回退**：`bookstore-taozi-head-day` 保持 `"onOccluded": "static-fallback"`，进入迷你窗时 Book 面板立即释放 `<canvas>` 与 `<video>` 并切回静态帧，Mini 窗则保留可安全降级的外景光束/尘粒（`protectedRegions` 清零侵入）；开启 `reduced-motion` 或熄灯（`lightsOut`）时释放全部动画媒体资源并回退到 `staticFallbackAssetId` 静态底图。
- **Electron 端到端与持续运行证据**：`pnpm test:world-an04`（[smoke-world-an04.mjs](../scripts/smoke-world-an04.mjs)）在不启用 `LCA_DEV_ANIMATION_FIXTURE` 的生产包下以零真实模型/零付费调用跑通旧书店日景、缩放、迷你窗、恢复展开、减弱动态、熄灯截断、旧书店夜景（20:15）、秋千欠层拦截+完整三层物理摆动、海岸黄昏 `ambient` 光照及重启恢复，`pageError` 与 `consoleError` 均为 `0`，4.5s 连续遥测 `framesOver50ms: 0`、平均总 CPU `2.57%`、渲染器堆增长 `0 MB`。
- **后续扩展地点（`CP-CAFE-02`）**：`lca.place.cafe`（`1.2.0`）采用纯程序化外景配置 [packs/builtin/lca.place.cafe/animations.json](../packs/builtin/lca.place.cafe/animations.json)（6 条片段，覆盖 `day` / `evening` / `night` 及全部 9 个局部细节变体，`light-drift` + `shimmer`，不新增位图或视频分层文件），`protectedRegions`（`taozi-body`、`face-ribbon`）与 `reduced-motion` 静态回退由 `pnpm test:world-cp-cafe` 逐像素核验。
