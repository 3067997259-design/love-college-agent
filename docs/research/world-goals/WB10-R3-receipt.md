# WB10-R3 — 单张候选的窗口尺寸复查

状态：**维护者工具修订与离线复查完成，工程自审通过。** WB11 仍未完成；真实调用累计 2 / 14，未新增生图、VLM 或实际人审采用。脸部修正的范围替换仍待用户选择。

## 基线与改动

- 仓库 / 分支：`D:\lca-workspace\worktrees\lca-world-bookstore` / `codex/world-bookstore`。
- base：`f084628771eb309e4cd0a06833d6cb08fd74be9a`，前置书签实测提交 `26f86cc3f1c8ab92c9bf5eb03abe2a16a6e1b522`；本次提交记为 `SELF`。
- 实际缺口：既有 `previews` 必须提供三个时段，无法在只返回一张白天候选时立刻检查窗口尺寸。不能把同一张图标为三个时段充数。
- 维护者 CLI 新增私有 `preview` 像素 job：layout、daypart、image；复用相同的 contain、裁切、安全锚点、尺寸与来源 hash 检查，输出三个实际窗口和一行审图页。完整 `previews` 仍要求三个时段。
- 报告明确列出已有时段和 `completeDaypartSet`。没有改共享接口、运行时消费方或素材采用规则。

## 验证

| 命令 / 检查 | 结果 |
| --- | --- |
| `pnpm test:place-art` | 退出 0；9 组 Python 检查通过，实际 CLI 单张 / 三时段预览、合成、派生登记和双进程额度竞争通过；证据 `test-results/place-workflow-jnmgKt/` |
| 新增语义检查 | 单张只生成 day 三个视图及审图页，不生成另外两个时段；尺寸、透明留边和实际色块正确；未知时段与缺项的完整预览被拒绝 |
| `pnpm exec tsc --noEmit -p tsconfig.node.json` | 退出 0 |
| `pnpm exec eslint art/tools/place-workflow-cli.ts scripts/place-workflow-check.mjs` | 退出 0 |
| 真实候选离线处理 | 原白天图和书签合成图分别跑实际 `pixels ... preview` CLI，均退出 0；八个输出的字节数 / hash 全部复核，报告均为 `availableDayparts: [day] / completeDaypartSet: false` |

测试是本地夹具；真实候选处理只读取上一轮已经生成的图片，没有新的外部调用。未重复运行应用或安装流程。

## 实际画面观察

使用制作蓝图的三种规格，原始尺寸并排查看修改前后：[书页](../../../art/retouch/2026-11-10-bookstore-wb11/day-preview-check/book-native-comparison.png)、[小窗](../../../art/retouch/2026-11-10-bookstore-wb11/day-preview-check/mini-native-comparison.png)、[历史照片](../../../art/retouch/2026-11-10-bookstore-wb11/day-preview-check/history-native-comparison.png)。

| 制作规格 | 执行模型观察 |
| --- | --- |
| 书页 640×800 | 书签米白到浅桃的变化可见；主构图、人物和细节锚点未裁掉，未见明显硬切边 |
| 小窗 360×360 | 已知位置的颜色变化仍可辨认；圆角差异很细，不能以此单独判断修改成功 |
| 历史照片 480×320 | 颜色变化可见，未见明显合成接缝；人物与其他区域未出现新增变化 |

这是已知目标的并排自审，不是未知缺陷发现或独立 reviewer 的判断。身份仍沿用“脸型未通过”，人物不变不证明原脸正确。缩放报告只记录像素差，语义观察单独保存；重采样可使差异扩散到相邻像素，不能把缩放后边缘差异误称为源合成图的框外违规。

实际图片 / 配方 / 报告在 `art/retouch/2026-11-10-bookstore-wb11/day-preview-check/`，可提交摘要见[证据](../evidence/world-wb10-r3-20261110.json)。这些是蓝图尺寸的制作预览，并不替代 WB12 的真实应用窗口、傍晚 / 夜间、交互与采用验收。

## 回退与后续

回退本次工具提交不会改变原图、服务回执、账本或运行时素材；新预览只是另存的离线证据。后续仍等待[脸部定点修正范围选择](../world-bookstore-face-probe-20261110.md)，不将这个离线补充视为新调用授权，也不把缺失候选或 D4 改成完成。

## 审阅
