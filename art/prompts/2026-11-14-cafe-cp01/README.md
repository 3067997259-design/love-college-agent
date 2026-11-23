# 咖啡馆地点包（CP-CAFE-01）制作提示词与候选归档

状态：**全部 14 项图像候选（三时段主图 + 九张局部细节合成 + 两件透明纪念品图标）及外景程序化动画候选已完成生产、像素校验、人审确认，并于 `2026-11-23` 经用户 D4 正式采用接入运行时**（`packs/builtin/lca.place.cafe/` `1.2.0` 与 `src/renderer/src/assets/character/taozi/{away,souvenirs}/`）。候选生产回执见 [CP-CAFE-01 回执](../../docs/research/world-goals/CP-CAFE-01-receipt.md)，正式采用账本索引见 [d4-adoption-receipt.json](d4-adoption-receipt.json)，集成与端到端回执见 [CP-CAFE-02 回执](../../docs/research/world-goals/CP-CAFE-02-receipt.md)。

## 1. 预算与账本摘要

- **模型与执行器**：`gpt-image-2.6-sunburst`，严格经 `art/tools/openai-place-single.mjs` 与 `art/tools/place-workflow.mjs` 串行发出并落账。
- **调用与费用**：D3 授权总上限 `24` 次 / `$2.00 USD`；实耗 `24 / 24` 次，**24/24 全部 HTTP 200**，零重试、零失败、零未知结果，合计 `1,435,409` micros（`$1.4354 USD`）。
- **胜出生产账本（本机 `art/retouch/` 忽略目录保留完整原图与哈希链）**：
  1. `art/retouch/2026-11-20-cafe-cp01-gate1-r4a/ledger-gate1-r4a`（`board-day-r4a-offset`，24px 内侧羽化合成版 `board-day-r4a-offset-composite-feathered.png`）
  2. `art/retouch/2026-11-20-cafe-cp01-gate2/boards/ledger-gate2-boards`（`board-evening`、`board-night`）
  3. `art/retouch/2026-11-20-cafe-cp01-gate2/details/ledger-gate2-details`（`detail-window-{day,evening,night}`，遮罩外零改动合成）
  4. `art/retouch/2026-11-20-cafe-cp01-gate2/details-r2/ledger-gate2-details-r2`（`detail-vase-{day,evening,night}-r2`、`detail-coaster-{day,evening,night}-r2`，锁框遮罩外零改动合成）
  5. `art/retouch/2026-11-20-cafe-cp01-gate2/items/ledger-gate2-items`（`souvenir-coaster`、`souvenir-sleeve`，经 `normalize-icon` 6% 留边标准化至 `1024x1024` RGBA）

## 2. 审图与工艺记录

1. **Gate 1 腿脚坐姿收敛（`v1` → `r2` → `r3` → `r4a` / `r4b`）**：
   - `v1` 存在远侧腿反超伸直与双脚走钢丝共线；`r2` 90° 垂直齐平显得僵硬截短；`r3` 出现倒 V 劈叉与反重力踮脚；最终以 `v1` 为基准双轨对照方案 A（`r4a` 并膝斜落 + 紧凑微错位平放）与方案 B（`r4b` 脚踝轻交叠），经用户于 `2026-11-20` 选定 `r4a` 羽化合成版过审，脸部、左侧深藏青丝带、双手、花瓶与吧台与 `v1` 保持 `0` 像素改动。
2. **Gate 2 细节槽位锁框重修（`details` → `details-r2`）**：
   - 首轮 `window` 三时段一次通过；`vase` 因遮罩包含瓶身导致花瓶位移，`coaster` 因遮罩覆盖吧台折角导致木台边弯曲与杯垫放大。
   - `details-r2` 改用像素坐标测量后的手术级收紧遮罩：`vase-r2-mask` 严格止于瓶口上方 `y=396` 锁死白瓷花瓶，`coaster-r2-mask` 严格限于平整台面 `x=1344..1496, y=374..432` 锁死吧台斜角与原直径比例，6 项全部通过 `place_pixels.py compose`（遮罩外变动 `0` px）。`vase-r2` 合成图在 1:1 放大镜下瓶口右侧 `y=396..400` 残留约 `6–8px` 旧叶尖微点，已由用户确认直接采用以严守原账本遮罩派生哈希链。
3. **外景程序化动画候选**：
   - [animations-candidate.json](animations-candidate.json) 仅在纯外景区域（`window-light`、`counter-atmosphere`，`excludeProtectedRegions: true`）声明 `light-drift` 与 `shimmer`，不修改角色或几何结构。
