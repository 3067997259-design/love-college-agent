# WB11 / D3 — 书店候选生产请求

状态：**D3 已获用户批准完整 14 次，准备时实际调用 0**。本页不是采用记录，也不代表 WB11 完成。前置：WB09 `55cd872`、WB10 `350d46c`、WB10-R1 `35dfa0a`；[方向与真实阅读决定](world-bookstore-brief-20261110.md)已确认，不重复询问。

执行更新：本页保留原 14 次 D3 清单。首图停止、工作流优先与脸部追加 / 恢复均另有记录；用户最终将上限提高至 16，并明确脸型未修好不阻止后续测试。原 14 项候选现已完成，实际 16 次（15 张返回、1 次未知），见[最终回执](world-goals/WB11-receipt.md)。原停止账本未恢复或覆写。

## 本次申请

使用内置 `image_gen`，最多 **14 次**，严格逐张串行：3 张时段背景，3 个细节槽各做 3 个时段变体，共 9 张局部编辑结果，再做书签与薄旧书各 1 张透明外观。没有备用重试次数，也没有付费 VLM、放大或动画调用。

计量采用内置工具次数；工具未提供可核验的美元计价 / 剩余额度，所以美元上限与花费记为 **null（未报告）**，不宣称免费。**不使用独立收费 API，不读 API 密钥，不切换到旧探针脚本或其他服务。** 若希望用指定 API 和美元预算，应改写 D3 后再执行，不能复用本页次数批准。

失败、超时、结果未知都占一次，并停止整个清单；不自动补发。若白天母版的身份、服饰、丝带侧别或构图有明显问题 / 无法确认，也先停止，不用错误母版继续生成其余图片。图片尺寸是提示词目标，内置工具没有此处可设置的尺寸参数；返回尺寸不符时保留原文件并停止核对，不改写回执假装满足。

可以批准全部 14 次，也可以只批准第一张白天母版。后者会把生产请求清单收窄到一项后再发出，余下 13 项不获得授权。任何选择都不自动采用图片，完成候选后仍按 D4 看图决定。

## 输入与参考

唯一现有图片参考是[已采用的桃子设定图 v2](../../art/design-sheet/design-sheet-v2.webp)，当前实际 SHA-256：

```text
9b66353021a6d872d2efc740011940fd1bceecbb07c5e43553a885a22a9f51b2
```

来源和采用见[角色形象参考](../../art/design-sheet/README.md)。本轮使用其出门服：白色圆领衬衫、藏青短披肩与小金扣、淡紫长裙、白袜、棕色乐福鞋；成年比例、脸、发型与她左侧的发带保持。仅提供身份、服饰、配色和线稿参考，不复制设定图排版和文字。

未选旧探针书店图、海岸图或用户参考截图，避免带入旧构图与朝向。后续编辑只引用本批对应请求的确切输出，以及本地生成的三个区域遮罩；发出前登记实际输出 hash。遮罩由蓝图坐标确定，源文件/hash 已包含在 manifest 内，不是正式美术候选。

## 固定请求顺序

| 次序 | ID / 提示词 | 目的与前置 |
| --- | --- | --- |
| 1 | [board-day](../../art/prompts/2026-11-10-bookstore/board-day.txt) | 1536×1024 白天母版；暖木旧书店、左窗、中右桃子、左前低桌，三细节槽；只用 v2 身份参考 |
| 2 | [board-evening](../../art/prompts/2026-11-10-bookstore/board-evening.txt) | 以上一项为编辑目标，只改傍晚光线，保留人物和空间 |
| 3 | [board-night](../../art/prompts/2026-11-10-bookstore/board-night.txt) | 仍以白天母版为目标，烘焙暖室内光和冷暗窗外，不叠改傍晚结果 |
| 4 | [detail-window-day](../../art/prompts/2026-11-10-bookstore/detail-window-day.txt) | 白天窗边小排书脊的配色排列变体 |
| 5 | [detail-bookmark-day](../../art/prompts/2026-11-10-bookstore/detail-bookmark-day.txt) | 白天桌上单张纸书签，浅桃色圆角变体 |
| 6 | [detail-gap-day](../../art/prompts/2026-11-10-bookstore/detail-gap-day.txt) | 白天下层窄空位与紧邻两本书的局部排列 |
| 7 | [detail-window-evening](../../art/prompts/2026-11-10-bookstore/detail-window-evening.txt) | 同槽傍晚变体，保留该时段光线 |
| 8 | [detail-bookmark-evening](../../art/prompts/2026-11-10-bookstore/detail-bookmark-evening.txt) | 同槽傍晚变体 |
| 9 | [detail-gap-evening](../../art/prompts/2026-11-10-bookstore/detail-gap-evening.txt) | 同槽傍晚变体 |
| 10 | [detail-window-night](../../art/prompts/2026-11-10-bookstore/detail-window-night.txt) | 同槽夜间变体，保留烘焙夜光 |
| 11 | [detail-bookmark-night](../../art/prompts/2026-11-10-bookstore/detail-bookmark-night.txt) | 同槽夜间变体 |
| 12 | [detail-gap-night](../../art/prompts/2026-11-10-bookstore/detail-gap-night.txt) | 同槽夜间变体 |
| 13 | [souvenir-bookmark](../../art/prompts/2026-11-10-bookstore/souvenir-bookmark.txt) | 1024×1024，一张无字纸书签的透明外观，不画人 |
| 14 | [souvenir-book](../../art/prompts/2026-11-10-bookstore/souvenir-book.txt) | 1024×1024，一本无字薄旧书的透明外观，不画人；不提供真实全文或阅读证据 |

每个细节请求直接从其时段母版开始，不串改前一个细节结果。返回后按 WB10 仅合成相应授权区域，保留原输出、最终图、非目标像素差、提示词、实际工具回执与 hash；未经批准不改脸。输出保存在新的 `art/retouch/` 候选目录，不覆盖原图或运行时素材。

## 可执行准备与审阅

- [完整请求索引](../../art/prompts/2026-11-10-bookstore/request-index.json)，包含全部 14 项、唯一现有参考及实际文件 hash。
- [地点板 manifest](../../art/prompts/2026-11-10-bookstore/boards-manifest.json)：最多 12 次，规范化 hash `9a042b7b3f290ff8567110940641af0eaa63770fec606b56410f175bf1f70595`。
- [纪念品 manifest](../../art/prompts/2026-11-10-bookstore/items-manifest.json)：最多 2 次，规范化 hash `26100aef0add561a067fba6013b802bda42c7fe7443864f2a3c5d4bc9e85ccee`。
- [地点蓝图](../../art/prompts/2026-11-10-bookstore/boards-blueprint.json)与[物品蓝图](../../art/prompts/2026-11-10-bookstore/items-blueprint.json)：没有虚构资产绑定。书页 / 小窗 / 历史照片预览为本次离线检查规格，运行时实际尺度仍属 WB12 验收。
- 两份 manifest 已经真实 CLI 初始化并逐文件核对；批准文件均为 null，状态为 `authorized: false / calls: 0`。证据根：`test-results/bookstore-d3-preflight-87dd8fb97e854e75a1c1a003b31c846a/`。这是预检档案，不能将其中的 null 改成“默认已批准”继续使用；实际授权后新建生产目录。

两份账本属于同一个 D3 总清单，合计上限 14；第一份失败后第二份也不开始，不能以拆目录规避停止或预算。执行模型逐张做工程与视觉自审，人物最终采用必须由用户决定。WB11 只有在批准范围内交付相应候选和真实回执后才提交完成；当前准备文件保留待审，不作为 WB11 完成证据。

## D3 批准记录

用户明确答复“批准完整 14 次（推荐）”，问题 ID `call_be9b389a10cc4c1f80718d74409de691`，记录时间 2026-11-10 07:10:28 UTC。批准的是本文完整 14 项、内置 image_gen 次数计量、失败或未知占次并停止、无自动重试；没有独立收费 API 或素材采用授权。两份 manifest 保持上述批准 hash 不变。实际逐次结果另记 WB11 制作回执。

后续用户明确追加一次脸部修正额度，保留本文全部 14 项，合计上限为 15；没有用脸部修正替换夜间空位变体。追加请求采用独立清单和 hash 绑定批准，原清单不改写。该次内置调用遇到网络错误，结果未知、占一次并停止；累计 3 / 15，详情见[脸部首次尝试回执](world-goals/WB11-face-attempt1-receipt.md)。
