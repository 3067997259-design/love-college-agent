# CP-CAFE-01 回执：咖啡馆地点包候选生产与审图归档

- **Goal ID**：`CP-CAFE-01`
- **仓库与分支**：`love-college-agent` / `codex/modloader-v2`
- **Base SHA**：`05563642145484de5a571b494b3bad5689338b42`（前置 `PK02` + 2026-11-19 安全边界加固）
- **本批提交**：`SELF`（`美术：提交咖啡馆地点包候选`，纯候选与来源记录，**零改动运行时资产与 `packs/builtin/`**）
- **结构化证据**：[world-cp-cafe-01-20261123.json](../evidence/world-cp-cafe-01-20261123.json)
- **依据文档**：[咖啡馆一页纸](../world-cafe-brief-20261114.md)、[制作提示词归档](../../../art/prompts/2026-11-14-cafe-cp01/README.md)、[离线制作说明](../../place-art-workflow.md)

## 1. D3 授权与预算执行

| 阶段 | 批次目录（本机 `art/retouch/` 忽略区） | 调用数 | 状态 | 实耗（micros / USD） |
| --- | --- | --- | --- | --- |
| Gate 1（白天底图与坐姿收敛） | `gate1` + `r2` + `r3` + `r4a` + `r4b` | `5` | 全部 HTTP 200 | `351,430` / `$0.3514` |
| Gate 2 主图（傍晚 / 烘焙夜景） | `2026-11-20-cafe-cp01-gate2/boards` | `2` | 全部 HTTP 200 | `149,524` / `$0.1495` |
| Gate 2 纪念品（杯垫 / 杯套） | `2026-11-20-cafe-cp01-gate2/items` | `2` | 全部 HTTP 200 | `108,510` / `$0.1085` |
| Gate 2 细节首轮（`window` × 3 胜出） | `2026-11-20-cafe-cp01-gate2/details` | `9` | 全部 HTTP 200 | `494,747` / `$0.4947` |
| Gate 2 细节重修（`vase` / `coaster` × 3） | `2026-11-20-cafe-cp01-gate2/details-r2` | `6` | 全部 HTTP 200 | `331,198` / `$0.3312` |
| **合计** | 严格单请求串行、无重试 | **`24 / 24`** | **0 失败 / 0 未知** | **`1,435,409` / `$1.4354`**（上限 `$2.00`） |

## 2. 交付与退出条件核对

| 退出条件 | 实际结果与证据 |
| --- | --- |
| 一页纸、蓝图、全部提示词与动画候选归档 | 提交 [world-cafe-brief-20261114.md](../world-cafe-brief-20261114.md) 与 `art/prompts/2026-11-14-cafe-cp01/` 下 `28` 份提示词/蓝图/动画候选文件及索引 `README.md` |
| 身份、丝带侧别、服装、手、透视与光照核对 | 沿用 `ref-heads-anchor.png` 与 `swing-day.png` 双锚点；深藏青细丝带锁定在桃子自身左侧（正面画面右侧）；空手自然坐姿无未确认消费/阅读道具；`r4a` 羽化合成与 `evening`/`night` 三时段经 `book`/`mini`/`history` 9 宫格预览核验 |
| 局部细节遮罩外零像素改动 | 9 项胜出局部细节（`window` × 3、`vase-r2` × 3、`coaster-r2` × 3）全部经 `art/tools/place_pixels.py compose` 校验 `compositeOutside.changedPixels = 0` 并以 `recordDerived` 记入对应账本哈希链 |
| 透明纪念品纯透明底与留边标准化 | `souvenir-coaster` 与 `souvenir-sleeve` 经 `normalize-icon`（`paddingFraction: 0.06`）输出 `1024×1024` RGBA 标准化派生图并归档至 `ledger-gate2-items`，无文字、无反透视 |
| 仅交候选，不改变运行时采用状态 | 本提交未修改 `src/`、`packs/builtin/` 或任何运行时图片；全部候选精确 SHA-256 与字节数记录于 [world-cp-cafe-01-20261123.json](../evidence/world-cp-cafe-01-20261123.json) |

## 3. 已知细节说明与回退

- `detail-vase-{day,evening,night}-r2` 为从物理上锁死白瓷花瓶本体 `0` 像素位移，遮罩下缘止于瓶口上方 `y=396`，合成图在 1:1 放大镜下瓶口右侧 `y=396..400` 保留一颗约 `6–8px` 的旧叶尖浅影（provider 原图本身干净）。用户在 `2026-11-23` 审图后明确拍板直接采用当前合成图，严守账本原遮罩派生链。
- 本批包含 24 次已执行的外部生图调用（`$1.4354 USD`，不可由本地回退撤销）；本地仓库改动仅为提示词、蓝图与文档，可安全回退且不破坏既有包与真实数据。
- **下一批**：用户已于 `2026-11-23` 正式确认 D4 采用全部 14 项资产与外景程序化动画，可立即推进 `CP-CAFE-02`（写入 D4 采用记录、升级 `packs/builtin/lca.place.cafe` 至 `v1.2.0` 与外部包夹具验收）。

## 审阅
