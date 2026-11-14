# AN03 / AN04 世界动画候选与 D4 采用归档（2026-11-13 / 2026-11-14）

本目录保存 `AN03（美术：提交世界动画候选与循环证据）` 的追踪提示词、D3 授权范围与四份候选 `PlaceAnimationManifest` 清单，以及 `2026-11-14` 用户 **D4 方案 1** 确认采用后的接线记录（见 [d4-adoption.json](d4-adoption.json)）：正式接入三处外景程序/分层动画（`packs/builtin/lca.place.{bookstore,swing,coast}/animations.json`）及旧书店白天人物头部透明 WebM（`src/renderer/src/assets/character/taozi/away/layers/`）。

- **D4 采用边界**：仅将 `swing-day-clean-plate.png`、`swing-day-pendulum-layer.png` 与 `bookstore-day-head-loop.webm` 放入运行时 `away/layers/`；`bookstore-day-head-sheet.png` 保留作离线精灵表合成源（不重复打包），`bookstore-animations.candidate.json` 保留作纯外景对照归档。

## D3 授权与实际调用账本

- 决策基线：`D6` 外景分层程序动画优先（兼顾人物微动兼容）；`D3` 方案 B（`gpt-image-2.6-sunburst`，总上限 4 次 / `0.50 USD`，`retry: "never"`，`failureCounts: true`、`unknownCounts: true`、`stopOnFailure: true`）。
- 实际调用：**2 / 4 次**（零重试），合计 **`180517` micros（`0.1805 USD`）**：
  1. `swing-day-clean-plate`（[swing-clean-plate.txt](swing-clean-plate.txt)）：HTTP 200，耗时 `41.7s`，成本 `61767` micros（`0.0618 USD`），输出 `1024x1024`，ticket `3dc7fcc1-addb-4e1e-88d7-fd811e4e3ee1`。
  2. `bookstore-day-sprite-3x2`（[bookstore-sprite-3x2.txt](bookstore-sprite-3x2.txt)）：HTTP 200，耗时 `49.3s`，成本 `118750` micros（`0.1187 USD`），输出 `3072x2048`，ticket `9832cefa-689a-4136-8465-6e47c483a1df`。

## 本地合成与校验产物（`art/retouch/2026-11-13-world-animations-an03/`，`.gitignore` 忽略）

- 秋千外景分层（`verify-exterior-layers`）：
  - `candidates/swing-day-clean-plate.png`：`440x696` PNG，`469757` bytes，`sha256: 4303435c8db50cbc62b8c66c629a2cc026538f290f171c5d2d656eda29958f19`。
  - `candidates/swing-day-pendulum-layer.png`：`440x696` RGBA PNG，`521111` bytes，`sha256: 87007553c73f98e5e96f85d3b4b790aa50ab6f7e8da3f8299134518fdddb2ae9`。
  - `verify-exterior-layers` 结果：`protectedRegionIntrusionPixels = 0`、`outsideRegionDiffPixels = 0`、`neutralMadInsideRegion = 2.3606`。
- 书店白天人物微动（`compose-sprite-sheet` + `encode-webm`）：
  - `candidates/bookstore-day-head-sheet.png`：`864x480` PNG（`3x2`，6 帧 `288x240`），`369714` bytes，`sha256: 6fdbe436836d444b647b0a814466b186af3bb49894ec667478d45853674829d8`。
  - `candidates/bookstore-day-head-loop.webm`：`288x240` VP9+Alpha WebM（24 帧 @ 12fps，`2000ms`），`74915` bytes，`sha256: 0808a7537b1dabc459571306e09bbf909f7daa2efc153fe30897a0646ec8643a`。
  - `compose-sprite-sheet` / `encode-webm` 结果：`contourViolationPixels = 0`、`maxProtectedRegionMad = 0.0`、`seamMadFirstLast = 6.8092`、`audioStreams = 0`、`vp9AlphaPreserved = true`（`transparentMeanAlpha = 0.004`、`opaqueMeanAlpha = 254.424`）。
- 审图拼板（位于本地 `qa/` 并已复制到本次对话产物目录）：
  - `world-an03-swing-layers-review.png`
  - `world-an03-bookstore-sprite-raw-grid.png`
  - `world-an03-bookstore-webm-composite-review.png`
  - `world-an03-procedural-scenes-preview.png`

## 本目录跟踪文件

- [d3-authorization-scope.json](d3-authorization-scope.json)：D6/D3 授权上限与真实账本记录。
- [swing-clean-plate.txt](swing-clean-plate.txt)：秋千白天清洁底板提示词。
- [bookstore-sprite-3x2.txt](bookstore-sprite-3x2.txt)：旧书店白天 `3x2` 人物微动精灵表提示词。
- [bookstore-animations.candidate.json](bookstore-animations.candidate.json)：旧书店三时段纯外景程序动效候选清单（待 D4 抉择）。
- [bookstore-animations-with-character.candidate.json](bookstore-animations-with-character.candidate.json)：旧书店三时段外景 + 白天人物透明 WebM 联合候选清单（待 D4 抉择）。
- [swing-animations.candidate.json](swing-animations.candidate.json)：秋千白天物理摆动 + 三时段海面/树荫光斑候选清单。
- [coast-animations.candidate.json](coast-animations.candidate.json)：海岸三时段海面粼光与天光飘移候选清单。
