# WB04：安全投影接入所有界面

状态：本批完成，2026-11-10。界面已改读主进程 world/awayArt；完整 0A 门槛由 WB05 统一验收。

## 基线与范围

- 仓库/worktree：Love, College & Agent / `D:\lca-workspace\worktrees\lca-world-0a`，`codex/world-0a`。
- 前置：[WB03](WB03-receipt.md) `503de20`；联审插入独立修订 [WB03-R1](WB03-R1-receipt.md)，本批基线为 `1341b58810ccb29120a62ebdb0771248c2e63330`。
- 本批：`SELF`；标题“书页：外景、窗台和地点名改读快照里的世界投影”。

## 实际改动

- LeftPage/AwayScene、MiniCompanion、SillItems、GiftShelf、ScheduleSheet、LifeControls、labels 从安全投影读取名称、纸条和纪念品，按物品/出行 worldId 查询。未知地点为“别处”，未知物品保留，使用通用名称且不画到窗台上。
- `awayArt.ts` 删除地点/时段对照，只读取给定 awayArt 并确认 key 有已打包文件；`awayAssets.ts` 保留静态 key 到图片 URL 的查找。Character 导出原取图接口，现有 data-art 和外景 data-away 值不变，裁切/光线参数来自主进程。
- `book.zh.json` 去掉地点名字和地点纸条的重复来源；保留 giftName 仍使用的叶子/贝壳礼物名称。未知纪念品在礼物架中保留空图位，不错误宣称已展示在窗台。
- 开发场景与 fake bridge 在切场景、出门、回来和换时段后刷新投影。`scripts/generate-world-preview.mjs` 从实际主进程注册表生成 `dev/world-preview.ts`；浏览器只用这个合成夹具，不加载注册表或包。新增未知地点/物品场景不加入正式六包。
- `tests/unit/away-art.test.ts` 检查投影、18 个冻结结果、夹具与主进程一致、缺素材、未知/跨世界回退及独立礼物名称；`scripts/capture-world-0a.mjs` 增加边界截图、窗台纸条和动态出发/换时段/返回检查。

## 验收证据

根目录：`test-results/world-goals/WB04/`。

| 检查 | 结果 |
| --- | --- |
| `node scripts/generate-world-preview.mjs` | 退出 0，生成六处安全演示投影；`generate-preview.txt` |
| `pnpm typecheck` | 退出 0；`typecheck-final.txt` |
| 相关 renderer、开发工具、单测和两个脚本的 `pnpm exec eslint` | 退出 0；`lint-final.txt` |
| `pnpm exec vitest run tests/unit/away-art.test.ts tests/unit/world-life.test.ts tests/unit/world-registry.test.ts` | 3 文件、53 项通过；`unit-initial.txt` |
| `pnpm build` | 退出 0；`build-final.txt` |
| `node scripts/capture-world-0a.mjs test-results/world-goals/WB04/final-screenshots test-results/world-goals/WB01/baseline` | 退出 0，7 组浏览器截图、无页面错误/HTTP 错误；`capture-final.txt` |

视觉与交互：

- 原有三组为海岸白天、秋千夜里、窗台贝壳/叶子。WB01 原图与 WB04 最终图均已查看；画面主体区域 `(136,140)-(733,700)` 的三组逐像素比较差异均为 0，记录在 `final-pixel-comparison.json`。整张图不宣称逐像素一致：开发工具增加场景按钮，挂绳和时段过渡也有时间差；初次整图比较留在 `pixel-comparison.json`。
- 窗台 data-kind、标签、left/top/rotate 与旧基线完全一致。逐个打开叶子/贝壳纸条核对来源名；开发出门后秋千傍晚 → 换时段到夜景 → 返回，外景移除且窗台三件。
- 未注册地点：空房间、通用纸条、日程“别处”，无未知编号泄露到名称。迷你窗同样显示“她去别处了”，正常海岸仍取原画及裁切。
- 未知纪念品：数据列表保留两件，窗台和线稿只显示已知贝壳。初次看图发现空图位引起文字挤列，已补占位并重拍，最终姓名、来源、收存状态对齐；未将其画成叶子或贝壳。
- 六处 × 三时段的 key/focus/align/lighting 与冻结基线一致；morning 的预览夹具也与主进程一致。旧礼物叶子/贝壳命名仍通过单测。

## 决定与自审

- WB03 为可编译性已迁移的纪念品消费者，本批完成其地点名与完整画面验证。
- 保留 `resolveAwayArt` 函数名用于统一“缺少已打包 key”回退；它不再按地点或时段推导外景。
- 所有有来源的显示查询传 worldId；本批联审发现的主进程漏传问题已按单独 WB03-R1 提交，未藏在 renderer 提交中。
- 浏览器截图是合成 UI 验证，不代表 Electron 安装、真实模型或新美术采用；本批未改图片文件。回退使用独立提交，不动日志或素材。
- 执行模型完成代码与截图自审；未冒称独立审阅。下一批 WB05 运行统一静态/单测/源码 Electron 与三探针，并交付格式文档和阶段回执。

## 审阅
