# WB11 — 一次脸部定点修正的具体提案

状态：**用户已批准新增一次额度，原夜间空位变体保留；脸部调用遇到网络错误，结果未知后停止。** 总上限已从 14 增到 15，累计调用 3 次（2 次返回图片、1 次结果未知），未修好脸型。见[本次回执](world-goals/WB11-face-attempt1-receipt.md)及此前[书签工作流检查点](world-goals/WB11-workflow-check-receipt.md)。

## 已确认的范围

用户明确答复：“没必要这么拘束。新增一次额度，夜晚书架空位变体和脸部修正都可以做。”因此不采用原先的额度替换建议：原 14 项全部保留，追加 `face-guided-day` 一次，对原白天底图做脸部定点修正，用已有设定图 v2 的平静表情作身份依据，保留姿势。当前已用 3 / 15 次，剩余 12 次未发出。

这次明确授权已补足[原 D3 清单](world-bookstore-production-request-20261110.md)中未包含脸部修正的范围。批准记录见[budget-extension.json](../../art/prompts/2026-11-10-bookstore/face-probe/budget-extension.json)，最初的 proposal.json 保留为被该决定替代的准备历史。参考来源范围仍为设定图 v2、本批输出和区域遮罩；本地查看过的书桌近景差分没有上传。

## 固定输入与目标

| 输入 | SHA-256 |
| --- | --- |
| 原白天底图 | `3246d160188195e4dc238e0794b30c55d6d408b612e9a580191678a513ef6762` |
| 已采用设定图 v2 | `9b66353021a6d872d2efc740011940fd1bceecbb07c5e43553a885a22a9f51b2` |
| 脸部灰度遮罩 | `1526ca79b02db9d4bc9e790190084f7fed8cc43419f97a8a46891acdfeb69888` |

具体[提示词](../../art/prompts/2026-11-10-bookstore/face-probe/prompt.txt)、[manifest](../../art/prompts/2026-11-10-bookstore/face-probe/manifest.json)和[事前判断标准](../../art/prompts/2026-11-10-bookstore/face-probe/proposal.json)已落盘。规范化 manifest hash：`550d813d99a1737ed4548ba45509ad14477043f3ca53ad9033da242f966b9d90`。

只纠正脸颊 / 下颌轮廓与五官形状、相对位置；适配当前正面角度和头部尺度，不直接粘贴参考脸。保持平静闭口、成年比例和原头位。姿势、服装、丝带侧别、头发外轮廓、背景与光线保持。修改区示意见[局部绿框与遮罩](../../art/retouch/2026-11-10-bookstore-wb11/review/face-probe-closeup.png)；这是本地技术标注，不是新生成的脸。

独立的修正用 blueprint 不会替换地点生产布局或放宽原细节槽的保护规则。允许框为原图像素 `[840,128,948,240)`，实际非零遮罩为其中 7,125 像素；遮罩与其余保护区无重叠。返回后仍仅合成非零遮罩区域，区域外每个 RGBA 字节应与原图相同。

## 执行和验收边界

1. 仅内置 `image_gen`，最多一次；失败或未知占次并停止，不自动重试。美元费用未报告时保持 null，不宣称免费。
2. 保留服务原件、实际回执、派生配方和修前 / 修后 / 参考对照；检查脸型、五官比例、颈部衔接、局部接缝和全部区域外像素。像素变化或工具成功都不等于修复成功。
3. 脸型问题已由用户指出，所以这仍是有提示的修正与复查实验，不证明独立发现未知缺陷。目测不确定就明确记录不确定。
4. 一次返回后先复查，不自动把结果扩散到其他时段；失败底图和原图继续保留。人物最终采用仍需要用户按确切文件决定。

最初预检根 `test-results/bookstore-face-probe-preflight-60f0e7d43c7b44069f7baf11aba7cab9/` 保留 `authorized: false / calls: 0 / unissued`，未篡改历史。获得上述明确授权后另建正式账本，批准绑定同一 manifest hash；已发出一次 ticket，工具返回网络错误。本机核对无新输出，账本终态 `unknown / halted: true`，详见回执。

一次人工恢复尝试已另备 [recovery manifest](../../art/prompts/2026-11-10-bookstore/face-probe/recovery-1-manifest.json)，提示词、来源和区域不变，新请求 / 新账本，不重放旧 ticket。为同时保留原 14 项和脸部修正结果，需要再增加一次上限到 16；这项恢复尚未批准、未调用。

WB11 的完整候选、最终采用、WB12-I1 / WB12 与后续批次仍分别验收；本提案不把缺项删出历史，也不提前标记完成。
