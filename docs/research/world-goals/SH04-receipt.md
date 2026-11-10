# SH04 — 独立校园 facade 的 DSH 适配包

状态：实现与本机合成验收完成，2026-11-10，提交 `SELF`。仓库 LCA，分支 `codex/world-campus`，worktree `D:\lca-workspace\worktrees\lca-world-campus`。本批 base 为 `b9d05951c9810f3fe6c77888c2bd2976214ac367`（IM02-R1 检查清单修订）。执行模型工程自审完成，独立审阅留空；没有合并、推送、发布或改变冻结引用。

## 前置与范围

- 阶段起点 IM02：`7991e6dc67754856281fd1e9b5ab696b80d4e9f3`，继承 EX05 和 0A/0B。
- LCA 接口：SH04-I1 `95032252261264f6d64f1a0481004f9191642f78`、SH04-I3 `84045cc772be65eb1c60b5280506c1d982836580`、SH04-I4 `959f688a45f844f078d4fd83dcfe3fa195dba546`。本实现不再修改 shared 合同。
- 独立 Student Hub：SH03 `d50f1e8fe6dc356e45c6b80194da3ba8bfb40389`，SH04-I2 `34bd789051c34f2675a6bf97d47cff7fe31679a7`，最终 SH04-R1 `19ea311862518506776ef591b4652bb2738f75b0`。回执为该 checkout 的 `docs/world-goals/{SH03,SH04-I2,SH04-R1}-receipt.md`，后端最终套件 340 项通过；本提交只属于 LCA。

源 `D:\student-hub` 的 HEAD 仍为 `432c81cf17c8ef9ee248b48fd7fede6b1ab6fee2`，SH00 登记的 44 个源码文件 SHA-256 本轮重新核对全部相同。没有读取或迁移真实数据库、配置、DPAPI 材料或浏览器。后端源码与临时合成数据库严格分开；不实现 M0–M7。

## 实现与退出条件

| 目标 | 实际行为与证据 |
| --- | --- |
| 通用服务消费者 | `service-config.ts` / `service-transport.ts` 实现独立 stdio-v1，主进程持有启动配置、每进程临时 HMAC、有限方法与单飞请求。DSH 仅得到公开 read/proposal 通道；私有原文/选择/制品直达服务，不经过适配器签名 API |
| 独立后端与配置 | `plugin-packages/campus-assistant/{lca.json,adapter/,serve.py,service/}` 使用已安装的 StudentHubAssistant.application；配置固定账户/来源/实例/世代。新路径没有 SQL 直读和 sourceMails 包装；旧 v1 文件暂留 SH05 兼容验证 |
| 准备/读取/提案 | 实际 Cordis 启用只握手，不改临时数据库。明确 refresh 后才发布原文与审核；主进程成功隐私提取才产生短期输入引用。13 项 Python 测试另验证失败/旧会话无权引用、完整 Unicode 范围和来源变化先退役旧 hash |
| 精确决定/计划 | 主进程真实呈现 token 与选择证明进入 Python，再映射后端精确 review/plan/version/hash。组合回执保留全部受影响版本；完整前后字段、计划块、容量与假设不截断。新 action.prepare ID 是新建议，仍需重新选择 |
| 本地交付 | 真实后端产生 Markdown/ICS 元数据与字节；按原操作 ID 经 IM02 私有块校验/导入。实际 Cordis 闭环完成 Markdown 导入，Python 分块校验与附件文本提取件读取通过；没有外部日历或待办写入 |
| 任务归属与幂等 | 两个独立客户端共享一个真实本机合成 worker：created/attached 区分，取消 A 不取消 B。先记 intent，丢回执仅查原操作；明确拒绝与未知结果分开。重启可核对旧操作但不恢复旧批准 |
| 失败与可选性 | 未装插件、缺 Python、后端进程退出均不阻塞核心聊天。失联缓存失去可用句柄，已校验文件保留；服务故障不会被后续正常 dispose 状态覆盖。显式停用成功才清除当前失败显示，隔离状态不自动重试 |

改动包括 DSH bridge 的有限 service-call 入口、host/execution/catalog 与主进程组装、成功输入引用和原文前缀校验；新增校园包与合成装置。`package.json` 新增 `test:campus-facade`，探针加入 node typecheck；说明见[校园 facade](../../campus-facade.md)、[通用桥](../../extension-bridge.md)。机器可读证据见[索引](../evidence/world-sh04-20261110.json)。

## 验证

日志在 `test-results/world-goals/SH04/`，下列通过项退出码为 0：

| 检查 | 结果 |
| --- | --- |
| 全仓 unit | 167 文件通过 / 2 跳过；1,244 项通过 / 8 跳过，`unit.txt`。在最后少量故障显示/探针/来源刷新修订之前运行，不把数量冒称最终每行重跑 |
| 最终相关 TS 回归 | 5 文件、52 项，`unit-final.txt`；覆盖合同、原文资格、生命周期、真实独立子进程、超时/单飞、缺可执行文件、身份失效 |
| 最终 Python | 13 项，7.230 秒，`python-final.txt`；真实临时 SQLite、合成 worker、两个客户端、完整变更、附件授权退役、日志损坏、丢回执与冷恢复 |
| 合同和语法 | `campus-contracts.py --check` 通过；11 个本批 Python 文件在内存编译，不生成 pyc |
| 实际校园组合 | `pnpm test:campus-facade`，9 项，`runtime-final.txt`；实际 Cordis/main/Python，loopback 模型，完整读取/提案/决定/规划/导出及失联/缺 Python/核心聊天 |
| 既有通用桥组合 | `pnpm test:extension-ports`，14 项 / 11 次本机模型替身请求，`ports-runtime.txt`；两个包、节奏门、隐私失败、双客户端选择、原操作核对、来源退役和重启 |
| 类型、静态、构建 | 最终 `pnpm typecheck`、`pnpm lint` 通过；`pnpm build` 及 Electron 测试内构建通过，日志 `typecheck-final.txt`、`lint-final.txt`、`build.txt` |
| Electron 基础窗口 | `pnpm test:electron` 通过，`electron.txt`；初始/重启、隔离、IPC、退订、原文限制、字体与 CSP。没有运行安装器 |

校园组合最终目录为 `C:\Users\86130\AppData\Local\Temp\lca-campus-facade-iqBJeF`；通用桥目录为 `C:\Users\86130\AppData\Local\Temp\lca-extension-ports-runtime-cCBjfZ`。随后仅补充 Python refresh 对旧原文 hash 的明确退役，13 项最终 Python 测试包含该回归；没有把此前组合结果标为这条新增分支的端到端验证。

失败证据保留：`w5rs9M` 为测试误用包 ID 与不存在的清理方法；`HWRaMp` 为测试未给予第三方内容后的单次允许；`qGBz7M` 发现真实故障状态被 dispose 覆盖，已修复并重跑。附件首个断言误以为提取件无后端说明前缀，修订为实际字节/长度/hash 核验，日志 `python-attachment-first-failure.txt`。Electron 首次旧接口清单失败见 `electron-first-failure.txt`，已单独提交 IM02-R1。均未重试任何真实模型、学校或收费服务。

## 边界、回退与下一批

- 这是 SH04 的底层合成闭环，不是 SH05 完整校园页。来源健康、日期/全天/未知时区的专用界面、计划/番茄关联、有限备份和旧入口退役继续由 SH05 完成。
- 附件授权限同一 conversation / 60 秒，换用户回合失效；选择后及时导入的书页动作尚待 SH05。后端 reviews.presented / brief.claim 的真实呈现整合尚未完成，不伪报 asked 或已投递。
- 原文、选择和 token 不进入普通日志。服务映射当前不进私人存档，不把旧备份倒灌后端；旧校园数据与原 ICS 身份保留。私有文件均有大小限制，超限停止，不截断内容或自动删历史。
- 回退先停用/停止此实例，再切回前置代码。保留后端操作账本、映射日志和本地制品；已经确认的后端操作不能靠代码回退撤销。未知结果先核对，不重放。配置/依赖环境仍由独立安装管理，程序 hash 检查不是同用户 OS 隔离。
- 下一批 SH05 以前述已提交接口和本实现为 base，继续同一 `codex/world-campus` 分支；阶段末再做校园双端组合审查。独立审阅、真实学校/提取质量、安装、第二机和长期体验均尚未声称通过。

## 审阅
