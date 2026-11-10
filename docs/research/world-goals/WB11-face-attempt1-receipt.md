# WB11 脸部首次尝试 — 追加额度后网络结果未知

状态：**未返回新图片，脸型未修复，WB11 未完成。** 用户明确增加一次额度，总上限 15，原夜间空位变体及其余原清单全部保留。累计内置调用 3 次：2 次有图片，1 次传输结果未知；剩余 12 次未发出。本次停止，没有自动重试。

## 基线与授权

- 仓库 / 分支：`D:\lca-workspace\worktrees\lca-world-bookstore` / `codex/world-bookstore`；base `34277f37dfe9040d42b9eefbde0de5cac895573f`，提交记为 `SELF`。
- 用户明确答复：“没必要这么拘束。新增一次额度，夜晚书架空位变体和脸部修正都可以做。”这替代了此前建议的额度替换，详见[批准范围](../../../art/prompts/2026-11-10-bookstore/face-probe/budget-extension.json)。
- 沿用已经准备和预检的脸部请求，不改提示词、v2 来源、底图或遮罩；正式批准绑定 manifest hash `550d813d99a1737ed4548ba45509ad14477043f3ca53ad9033da242f966b9d90`，记录时间 2026-11-10 11:15:04 UTC。原预检与旧停止账本未修改。
- 精确提示词 SHA-256：`5265262a99074fa0f4f3a52fe235efbf54b794a2f82c21be5aa346d0b5d23c97`。调用前重新查看底图、v2 与遮罩，使用冻结字节发出请求。

## 实际请求与核对

请求为 `face-guided-day`，ticket `8ea3814c-360a-4494-9671-ab84ba8b170a`。内置工具在约 95.5 秒后返回：

```text
image generation failed: network error: error sending request
```

没有输出图片、provider request ID、模型版本或用量回执；这些值保持 null。错误不足以确认上游未执行，也不能据此声称零费用。

2026-11-10 11:20:52 UTC 对本会话的工具默认输出目录做只读核对，只看到此前的首图和书签图，未发现本次可确认的新图片。没有可查询的上游任务 ID。将该请求以 `unknown / transport-unknown` 结算，保留已用次数，并追加停止记录；正式账本呈现 `authorized: true / calls: 1 / maxCalls: 1 / halted: true`。

本地记录在 `art/retouch/2026-11-10-bookstore-wb11/face-probe-reconciliation.json`、`face-probe-result.json` 和 `bookstore-face-guided-probe/journal.jsonl`；可提交摘要见[证据](../evidence/world-wb11-face-attempt1-20261110.json)。原底图、书签图和运行时素材没有改变。这里证明了实际请求及异常归档，不能当作图像修复或审图通过。

## 后续恢复准备

按原 D3“失败或未知占次并停止”的约定，本次没有自动重发，也没有自动发出同组其他请求。未改变内置工具路线或调用独立收费 API。

已准备同输入的一次人工恢复尝试，使用新请求 / 新账本，不重放旧 ticket：[manifest](../../../art/prompts/2026-11-10-bookstore/face-probe/recovery-1-manifest.json)，hash `269f5420ddbe008118a783b893149cf0a35adbcac681c3f8deeef9e1798d73c2`。预检根 `test-results/bookstore-face-recovery1-preflight-c7189d13c60347919f9fe050caa4544a/`，批准为 null、调用为 0。只做 schema、来源字节与几何检查，无外部调用。

当前还缺原清单 12 项及脸部修正结果；若要保持全部结果范围并再试脸部一次，总上限至少需 16。这个新增恢复窗口尚未批准。未知结果记录不会在获准恢复后改写或退款；后续实际结果单独记账。

本次仅新增授权与异常回执、恢复准备和文档，未改应用代码；未重复运行之前已经通过的 9 组像素检查、类型或安装测试。

## 审阅
