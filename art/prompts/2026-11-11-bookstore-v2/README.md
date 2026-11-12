# 书店地点包 v2 制作提示词与 D4 采用归档

状态：**全部 14 张候选资产（三时段主图 + 九张局部细节合成 + 两张透明纪念品图标）已于 `2026-11-12` 经主创人审确认并通过 D4 采用，正式接入内置包 [lca.place.bookstore](../../packs/builtin/lca.place.bookstore/manifest.json)（`v1.2.0`）。**

## 1. 预算、账本与 D4 审图回执

- **调用统计**：D3 授权总上限 `25` 次、费用上限 `$2.50 USD`；实际总调用 `25` 次，其中 `19` 次返回图像、`6` 次在早期代理空闲流超时中断并如实记为 `transport-unknown`（后续已在 `art/tools/openai-place-single.mjs` 增加系统代理自检、原生 `fetch` 流接收与 `4s` 间隔修复），实际计费 `$1.1933 USD`。
- **生产账本采用记录**：7 个胜出生产账本均已通过 `art/tools/place-workflow.mjs` 写入 `human-review`（`SceneObservation`）与 `record-adoption`（`SceneAdoption`，`decision: "adopt"`，`reviewerAlias: "afterrain"`）：
  1. `art/retouch/2026-11-12-bookstore-v2-gate1-v2c/ledger-gate1-v2c`（`board-day-v2c-unified`）
  2. `art/retouch/2026-11-12-bookstore-v2-gate2/ledger-gate2-boards`（`board-evening`）
  3. `art/retouch/2026-11-12-bookstore-v2-gate2/r2/ledger-gate2-boards-r2`（`board-night`）
  4. `art/retouch/2026-11-12-bookstore-v2-gate2/r4/ledger-gate2-details-r4`（`detail-window-{day,evening,night}`、`detail-bookmark-{day,evening}`、`detail-gap-{day,evening}`）
  5. `art/retouch/2026-11-12-bookstore-v2-gate2/r5/ledger-gate2-details-r5`（`detail-bookmark-night`、`detail-gap-night`）
  6. `art/retouch/2026-11-12-bookstore-v2-gate2/ledger-gate2-items`（`souvenir-bookmark`）
  7. `art/retouch/2026-11-12-bookstore-v2-gate2/items-r3/ledger-gate2-items-r3`（`souvenir-book`，俯拍约 70° 锁定平行对边修正梯形反透视）
- **归档清单与哈希**：见同目录 [d4-adoption-receipt.json](d4-adoption-receipt.json)、运行时外景清单 [away/manifest.json](../../src/renderer/src/assets/character/taozi/away/manifest.json) 及纪念品清单 [souvenirs/manifest.json](../../src/renderer/src/assets/character/taozi/souvenirs/manifest.json)。

## 2. 针对 WB11 核心缺陷的制作修正总结

1. **脸型比例与神态锚定**：
   - 剔除旧设定图左侧全身立正小人干扰，采用 `facing-user_calm.png` 与 `design-sheet-v2` 右侧四组无字多角度头像拼合为纯净头部锚点，配合 `swing-day.png` 锁定深藏青短披肩外出服、自身左侧发带与淡彩电影感柔光。
2. **自然站姿与三段错位**：
   - 采用头—胸—髋轻微错位的自然停留站姿，支撑脚平稳落地、另一脚微抬放松，避免立正军姿，同时不预先画成已购书或正在读完某本书。
3. **局部细节遮罩零漂移与纪念品透视修正**：
   - 九张局部细节均经本地像素合成校验，遮罩外改动像素严格为 `0`；白天与傍晚书签采用加宽遮罩保留完整系绳尾端。
   - 薄旧书纪念品图标在 `items-r3` 中改用约 70° 高机位俯视并保持约 15° 轻微旋转，消除先前 45° 斜放带来的远端发散梯形感，经整画布等比缩放保留透明留边输出 `1024x1024` RGBA。

## 3. 本地提示词编译与静态校验命令（零外部调用）

```powershell
node art/tools/place-workflow.mjs compile-prompt art/prompts/2026-11-11-bookstore-v2/board-day-spec.json art/prompts/2026-11-11-bookstore-v2/board-day.txt
node art/tools/place-workflow.mjs audit-prompt art/prompts/2026-11-11-bookstore-v2/board-day-v2c-unified.txt character-board
node art/tools/place-workflow.mjs audit-prompt art/prompts/2026-11-11-bookstore-v2/detail-window-day.txt detail-edit
node art/tools/place-workflow.mjs audit-prompt art/prompts/2026-11-11-bookstore-v2/souvenir-book.txt icon
```
