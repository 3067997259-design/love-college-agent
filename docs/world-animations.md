# 地点分层与有限动画合同

状态：AN01 共享契约已定义（`src/shared/world-animations.ts`），播放器与合成工具由 AN02 实现，正式候选生产与采用经 D3 / D4 人审后在 AN03–AN04 接入。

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
