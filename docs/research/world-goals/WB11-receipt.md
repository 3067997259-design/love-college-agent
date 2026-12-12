# WB11 — 书店地点包候选与制作回执

状态：**工作流候选清单完成，保留明确质量缺陷；未正式采用。** 原定 14 项全部返回并归档，另有一次脸部修正返回、一次脸部网络结果未知。用户已明确脸型问题记下，继续后续测试。

## 范围与来源

仓库 / 分支：`D:\lca-workspace\worktrees\lca-world-bookstore` / `codex/world-bookstore`。本批收尾基线 `a6410f0`（WB10-R4），本次提交为 `SELF`。先前首图、停止、局部修改、脸部首次未知及工具修订分别留有独立提交，本次不改历史回执。

最终总上限 **16**，实际 **16**，其中 **15** 次返回图像、**1** 次结果未知、未终结请求 **0**、剩余额度 **0**。返回型号、token 和美元费用均未报告，保留 null。没有独立收费 API、自动重试或额度外调用。

用户在首次脸部网络未知后明确“允许提高上限到16次”，据此另建一次恢复请求，原未知回执没有覆写。恢复返回图像，但用户判断“桃子还是一个样子”，故脸型修正记录为**语义目标未达成**。完整反馈、独立像素核对和来源见[脸部恢复证据](../evidence/world-wb11-face-recovery1-20261110.json)。原白天板继续作为三时段和细节测试底图，脸部实验单独保留。

参考限既已批准的设定图 v2、本批输出和区域遮罩。continuation-2 沿用冻结提示词原始字节，实际授权另记；旧 permissionRef 中的 Pending 文字属于历史清单，不伪造为新的批准。完整 manifest、approval、每次 ticket / 输入 / 原始返回 / 派生 hash 及审图项见[本批证据](../evidence/world-wb11-final-20261110.json)。原图保存在本机 art，未复制至运行时。

## 可审阅结果

[完整候选审阅页](../../../art/retouch/2026-11-10-bookstore-wb11/final-review/index.html)包含三时段九张视图、实际编辑区域、脸部对照及以下候选。各候选完整 SHA-256 在机器证据中；下表仅缩写。

| 请求 | 最终候选 | SHA-256 前 12 位 |
| --- | --- | --- |
| board-day | [候选](../../../art/retouch/2026-11-10-bookstore-wb11/raw/board-day.png) | `3246d1601881` |
| detail-bookmark-day | [候选](../../../art/retouch/2026-11-10-bookstore-wb11/bookmark-composite/composite.png) | `c9fc6975b02b` |
| board-evening | [候选](../../../art/retouch/2026-11-10-bookstore-wb11/raw/board-evening.png) | `91d92227529a` |
| board-night | [候选](../../../art/retouch/2026-11-10-bookstore-wb11/raw/board-night.png) | `855cc2d3407a` |
| detail-window-day | [候选](../../../art/retouch/2026-11-10-bookstore-wb11/continuation2-composites/detail-window-day/composite.png) | `9ea46a73210d` |
| detail-gap-day | [候选](../../../art/retouch/2026-11-10-bookstore-wb11/continuation2-composites/detail-gap-day/composite.png) | `af9c1f82787f` |
| detail-window-evening | [候选](../../../art/retouch/2026-11-10-bookstore-wb11/continuation2-composites/detail-window-evening/composite.png) | `32258f5dadbc` |
| detail-bookmark-evening | [候选](../../../art/retouch/2026-11-10-bookstore-wb11/continuation2-composites/detail-bookmark-evening/composite.png) | `9d2df9ab96f9` |
| detail-gap-evening | [候选](../../../art/retouch/2026-11-10-bookstore-wb11/continuation2-composites/detail-gap-evening/composite.png) | `5f5c3fda96cc` |
| detail-window-night | [候选](../../../art/retouch/2026-11-10-bookstore-wb11/continuation2-composites/detail-window-night/composite.png) | `6153dfd87393` |
| detail-bookmark-night | [候选](../../../art/retouch/2026-11-10-bookstore-wb11/continuation2-composites/detail-bookmark-night/composite.png) | `d9235bfd28ee` |
| detail-gap-night | [候选](../../../art/retouch/2026-11-10-bookstore-wb11/continuation2-composites/detail-gap-night/composite.png) | `e258864d8248` |
| souvenir-bookmark | [候选](../../../art/retouch/2026-11-10-bookstore-wb11/continuation2-composites/souvenir-bookmark/normalized.png) | `e91fb30b5829` |
| souvenir-book | [候选](../../../art/retouch/2026-11-10-bookstore-wb11/continuation2-composites/souvenir-book/normalized.png) | `b7b0e9714c70` |

两张图标真实返回均为 1254×1254 RGBA，已原样保存；经 WB10-R4 完整画布等比缩放与透明留边另存 1024×1024 派生图，未裁切、去背或重画。图标不能证明取得物品、绑定真实文本或读过全文。

## 检查结果与限制

- 七个生产账本经实际 CLI 校验，调用次数和每个 issued / result 一一对应；原始图、冻结输入、提示词、配方、报告与派生图逐文件重算 hash / 字节数。
- 9 个细节变体全部独立重算 RGBA：编辑框外改变 **0** 像素；原始服务输出均有框外漂移，控制来自本地合成，不能说服务本身严格遵守遮罩。脸部合成同样框外为 0，但这没有修好脸型。
- 三个真实时段各生成书页 640×800、小窗 360×360、历史照片 480×320，共 9 张实际制作预览；尺寸、透明留边与安全锚点检查通过。执行模型查看审图页：日 / 暮 / 夜光照可分，人物和空间未被裁掉。书页采用 contain 会留较多空白；这是制作预览，真实应用体验留待 WB12。
- 两张图标实际 alpha 为 0–255；标准化后四边至少 154 像素透明留边，源图原字节仍在账本。
- 每张候选分别记录身份、丝带侧别、服装、手、书本朝向、透视、遮挡与光照。无新增明显结构错误是目测范围内的观察；没有独立识别器 / 独立 reviewer 的可靠性结论。

**已知问题不阻止用户允许的后续测试：**

1. 脸型 / 五官比例与已采用表情差分不符，追加修正未达成；首次自审漏检由用户指出。
2. 站姿僵直，按用户决定暂缓。
3. 窗边书脊遮罩切过最外侧书脊，三个时段都有部分重着色边缘，后续正式素材需调整覆盖范围。
4. 傍晚书签目标变化较弱，不能仅凭像素变化认定圆角语义改善成功。
5. 两张透明图标边缘有少量杂色 / 晕边，保留待打磨。

## 结论与后续

这批证明了有界调用、来源留存、发现框外漂移、局部合成、真实时段扩展、目标区复查及尺寸派生链可运行；没有证明人物缺陷能被稳定自主发现或修复。完整清单交付与人物质量失败可以同时成立。

下一批为 WB12-I1：绑定真实材料的独立接口。用户已选择 A，必须有合法且获授权的真实本地文本才进入 9 点阅读候选；本批没有选择或读取用户文本、没有启动阅读。后续测试继续，正式运行时采用仍按具体文件与用户审阅落实。回退本次候选索引不会改变既有运行时资产、真实数据或未知调用历史。
