# 天台场景制作进度

2026-12-12 核对了 12 月 1–2 日的本地制作记录。**CP-ROOFTOP-01 进行中，三时段拼板待人审。** [初始方案](../../../docs/research/world-rooftop-brief-20261201.md)记录了首批构图与预算。后续试做了倚栏姿态，当前拼板使用白天 A1。尚无 D4 采用记录，[内置天台](../../../packs/builtin/lca.place.rooftop/place.json)仍沿用原有文字内容。

## 先看这组候选

原图、拼板、遮罩和批次账本留在本机的 `art/retouch/` 下。表中路径相对于该目录。单独检出 Git 仓库只能取得制作规格和提示词。

| 内容 | 本地文件 | SHA-256 |
| --- | --- | --- |
| 白天 A1 | `2026-12-01-rooftop-cp01-gate1-poses-v2/out/raw/board-day-a1.png` | `bf7eea029e1e29f7b4e7a4dfe8b3dcaef87c9c2e8088dd578e9630772f9be29e` |
| 傍晚 | `2026-12-02-rooftop-cp01-gate1-dayparts/out/raw/board-evening.png` | `cfb6fa1a09821f7bae2f871940fd64582c9573153f6b9d02e2304e01307c55a8` |
| 夜晚 | `2026-12-02-rooftop-cp01-gate1-dayparts/out/raw/board-night.png` | `1d56c3c48ce8df30dbfd47aa88c11f9bf42c79a3ecdee2a73055d0964bad1ec4` |
| 书页、小窗、历史照片九宫格 | `2026-12-02-rooftop-cp01-gate1-dayparts/previews-9grid-out-v2/review-sheet.png` | `c3e0031cfbe42b1cf4a33f0548cbe1744c8cea43963592513a0447af9bb9b440` |

五份 Gate 1 账本共记录 7 次请求，均有返回。初版与 R2 均因视觉审查停止。原 `poses` 批次没有发出请求，三份姿态候选出自 `poses-v2` 批次。九宫格报告的 `reviewState` 为 `needs-human`。

## 继续制作

1. 核对三时段与三个窗口的角色姿态、构图和细节位置。先确认审图结论和下一批额度，不重放已有请求。
2. `2026-12-02-rooftop-cp01-gate2-prep/` 中的薄荷、落叶和天际线遮罩已在白天 A1 上通过预检。更换底图或时段时分别复核。目录中的 9 份细节提示词、2 份纪念品提示词以及[动画方案](animations-candidate.json)仍在准备阶段。
3. 按[制作与审图流程](../../../docs/place-art-workflow.md)留存最终图像和采用记录，再进入 CP-ROOFTOP-02 的运行时接入与验收。
