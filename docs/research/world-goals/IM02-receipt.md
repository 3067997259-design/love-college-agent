# IM02：供应者任务与受控制品存储

状态：实现与合成验收完成，2026-11-10，提交 `SELF`。LCA / `codex/world-artifacts`，独立 worktree `D:\lca-workspace\worktrees\lca-world-artifacts`。base / 前置 IM02-I1 为 `90d211bb2927af678d031ca1f49cac00d82466ac`；IM01 为 `be23751b60dacfe181424038552ae89952080a48`，EX05 为 `e66a36915e20b8db5611b0a549435832288b9449`。本轮为执行模型工程自审，独立审阅留空；没有移动协调检出、其他工作树或冻结引用。

## 实现与退出条件

实际行为和限制见[制品与供应者](../../artifact-providers.md)，机器可读索引见[本批证据](../evidence/world-im02-20261110.json)。本批消费已提交接口，没有修改 shared schema。

| 本批目标 | 实际实现与证据 |
| --- | --- |
| 有界资产管理与按 hash 读取 | `src/main/artifacts/managed-store.ts` 分配内容寻址路径，拒绝外部路径、目录重定向和硬链接；UTF-8 文本 / Markdown / ICS / JSON 和限定 PNG 校验真实字节、总长及 SHA-256。最多 64 MiB / 件、1 MiB / 私有块、1 GiB 总存储；只清理自身刚创建且身份复核通过的临时文件 |
| 持久事实与预算 | `facts.ts` / `ledger.ts` 保存序号、身份和摘要链，不含输入正文、grant、bytes 或 UI token；`budget.ts` 在私人存档之外用原生 SQLite 锁保护跨进程预留 / fsync，默认 0 次。两个实际原生进程竞争单次额度仅一个获准 |
| 调用前后崩溃区分 | 预留后再取任务创建时间；先写 charged 和 attempted，再发送。确定未发送的恢复为 cancelled / released；预算已 charged 而任务记录仍 reserved 的崩溃窗口恢复为 unknown / uncertain，不错误返还 |
| 选择、超时、取消、恢复 | `hub.ts` 只接受主进程一次性输入对象许可；供应者须显式选择。任务和读取均有 Clock 截止；取消等待 / 断开不冒充上游取消。只读核对绑定原 task / generation / operationId / requestHash，新运行实例用新 lease；不重新 start。双客户端取消只发送一次，上游确认取消仍 charged |
| 迟到结果与权限 | 当前 scope / 来源 / conversation / 选择 / lease 在发送前、回包后及私有块读取间复核。停用、来源退役、重新继续和切换选择撤销旧等待；迟到结果不成为新实例结果，已 superseded / source-retired 的材料不能经旧查询复活 |
| 缓存、回退与历史 | 缓存含完整作用域、稳定 provider / binding、输入 / 参数摘要及确切 visit；新 visit 新 generation，旧 blob 不覆盖。允许新实例读已验证稳定缓存，仍需新的输入许可。静态回退只保留获准引用，不冒充 ready 或改世界事实；具体场景显示由 IM03 接入 |
| 真正跨进程复用 | `host.ts` / `execution.ts` 与 `dsh/lca-bridge/` 接独立 artifact 家族，主进程核验完整 envelope / digest；Cordis 按 fiber 计数 / 撤销。两个本地合成包分别导入 / 生成文件与 PNG，无模型或真实服务 |
| 书页读取 | controller / preload / IPC 仅给实际 book 主 frame 用户读取通道，token 绑定客户端、作用域、可见性和期限。`ArtifactPanel` 提供显式选择、任务状态 / 核对、纯文本 / PNG 预览与隐藏 / 显示；预览不进入通用快照或模型输入 |

实现文件为 `src/main/artifacts/{managed-store,facts,budget,ledger,hub}.ts`，既有 DSH、扩展来源查询、bridge、preload 与 main 组合处，以及 `src/renderer/src/plugins/ArtifactPanel.tsx` / PluginCenter / 样式。合成入口为 `scripts/artifact-providers-check.mjs`、`scripts/smoke-artifact-providers.mjs`、`scripts/fixtures/artifact-*`；新增三组 unit 测试。`package.json` / `tsconfig.node.json` 加入验收入口与探针类型检查；合同说明、扩展桥、隐私说明、测试说明和导航同步更新。

## 验证

本批日志位于 `test-results/world-goals/IM02/`，所有列出的通过项退出码均为 0：

| 检查 | 结果 |
| --- | --- |
| 全仓 `pnpm test` | 165 文件通过 / 2 跳过，1229 测试通过 / 8 跳过，`unit-all-initial.txt`；此后主进程小修由下面最终定向测试覆盖，没有将此数量冒称最后每行的整仓重跑 |
| 最终存储 / 预算 / 宿主定向测试 | 3 文件、24 项通过，`core-final-clock.txt`；包含真实时钟在预留期间前进的回归、按 visit 分代、未知结果、源 / scope / token / visibility、只读核对和不可退款 |
| node / web typecheck | `typecheck-reviewed.txt`；新增合成探针也纳入检查 |
| ESLint | 全仓 `lint-all.txt`，最后补充文件 / 修改 `lint-reviewed.txt` |
| `pnpm test:artifact-providers` | 最终 10 项实际 Cordis / Electron Node 检查，5 次本地合成 provider.start、0 模型 / 0 外部服务，`runtime-final.txt`；目录 `D:\.lca-cache\tmp\lca-artifact-providers-ak4DDl` |
| 构建与实际书页 | `build-lifecycle.txt` 和 `book-lifecycle-fixed.txt`；6 项通过，书页只导入合成文件，日生成额度仍为 0，没有生成任务 |
| 既有扩展桥回归 | `extension-ports-regression.txt`：14 项、11 次本机脚本模型、0 真实 / 外部服务；目录 `D:\.lca-cache\tmp\lca-extension-ports-runtime-Jn3Wmr` |
| 既有生命周期回归 | `extension-runtime-regression.txt`：12 项、13352 个程序文件保留、0 模型；目录 `D:\.lca-cache\tmp\lca-v2-runtime-CUH14A` |
| Markdown 链接 / diff | 提交前 `links.json` / `diff-check.txt`；完整证据索引见上方 JSON |

实际书页截图位于 `test-results/artifact-providers-ui-6df9aea9-375b-4f80-958b-ad4dfbc6712a/`。执行模型已查看 `document-preview.png` 与 `png-preview.png`：完整文字、隐藏按钮和 PNG 均可见；浏览器实际解码 PNG 为 96 × 64，文件为故意简单的合成色块，未生成或采用美术。`disabled-provider-file.png` 另记录停用后仍可读取原件。最终小修只涉及任务期限、查询限制、失败导入幂等与测试，不改变该书页渲染。

## 失败保留与工程自审

- 早期 `typecheck-core-initial.txt` / `typecheck-core-syntax.txt` 为 catch 括号和状态表类型错误；`typecheck-wiring.txt` 为测试 ID 的 UUID 推断过窄；`typecheck-with-probe.txt` 缺 MJS 测试工厂声明。修正实现 / 类型后检查通过，未关闭类型规则。
- `lint-delta-initial.txt` 发现未用类型、控制字符正则、finally 中 throw 和测试变量声明；已改为显式字符检查、安全清理及正确声明。
- `core-after-wiring.txt` 的 3 项失败来自旧测试把 book command 受理当成异步任务完成；现在先断言仍 unknown，再检查真正完成回执。没有把 accepted 当完成。
- `runtime-initial.txt`：实际时钟在预算落盘期间前进，任务创建时刻早于预留而被合同拒绝；调整取时顺序并加专门回归。原失败目录 `<TEMP>/lca-artifact-providers-WZMtIN` 保留。修复后先有 `runtime-clock-fixed.txt`，最终又以当前宿主跑 `runtime-final.txt`。
- `book-initial.txt`：Cordis 已 active，但管理操作尚在收尾，错误地把它当成全局制品禁读；已改为当前 lifecycle / lease 准入，仍保留 backup / recontinue / model-settings 门。没有绕过安装、启用、重启或停用的真实书页批准。失败目录 `artifact-providers-ui-3876cc51-c023-4d26-ba70-72495ca64490` 保留。
- 自审另核对：来源退役和重新继续后不能经查询复活、对两个客户端的 revision 与 running 门、未发送 / 已发送的预算恢复、相同失败导入返回原失败、不接受任意路径、输出必须有实际验证字节才成为 ready、缓存不能跨 visit 或配置 binding。

## 范围、兼容与下一批

本轮 IM01–IM02 的通用制品宿主已完成工程自审。没有真实模型、学校扫描、邮箱、付费生成或其他真实外部动作；上表 5 次生成只属于最终本机合成供应者探针。扩展包装入隔离 DSH profile 不等于 Windows 应用安装。未发布、未升级日用安装，也没有第二机或长期体验结论。

生产默认额度为 0，没有运行时图片入口或凭据配置、没有任意 prompt / 预算的 renderer 写入通道。当前宿主支持的 MIME 是合同的明确子集，仅支持文本生成输入；参考制品输入和其他二进制格式未启用。主进程会保留历史文件而不因停用删除；内容隐藏不回滚世界、外部任务或预算。DSH 仍是共享可信代码边界，不是恶意 JavaScript 的 OS 沙箱。

`managed-artifacts/` 和独立扩展账本尚未加入 `.lca-save`；本批只保证同数据根冷恢复，不保证跨机器私人存档恢复。IM04 / SH05 / QA01 继续处理用户产物、扩展事实与不可倒灌预算 / 外部操作的区别。当前普通供应者绑定的 worldId 为 null，IM03 必须具体绑定 SceneBrief 的世界作用域，不能把 null 当作全世界授权；若发现公开合同缺口，先独立接口批。静态回退引用也须在那一批绑定已采用资产。

旧礼物、TTS、校园 `ArtifactStore`、世界和已采用美术保持原入口。回退先停止新任务 / 停用对应包，保留 blob、任务事实和外部预算，再新增 revert；不能用代码回退退款、重放或清空未知操作。

下一批按顺序进入 SH01–SH03 的 Student Hub facade 合同 / 后端实现，在该仓库的独立工作树完成；随后 SH04–SH05 回到 LCA。每批仍独立 review 和提交。

## 审阅
