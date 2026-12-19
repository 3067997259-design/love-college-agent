# 测试与验证

`pnpm test:world-visual-01` 在隔离开发书上验证[完整画页](research/world-visual-01.md)的预览、选入、隐藏、历史恢复及像素位置。仅用合成图，测试入口在安装包中关闭。

`pnpm test:world-visual-02` 用[回环模拟画室](research/world-visual-02.md)核对订单、重启、额度与错误响应，另以服务端独立计数复查。无需配置或运行画室。

`pnpm test:world-visual-03` 在[场景编译与协议转换](research/world-visual-03.md)中核对四种合成视角、历史参考、多人留存、版本边界、V02 旧单、工作流缺项与原画保留。另可在仓库根目录运行 [32 人与 4096 条接触的容量复验](research/evidence/world-visual-03-capacity-20261217.mjs)（`node docs/research/evidence/world-visual-03-capacity-20261217.mjs`），只编译合成场景。

`pnpm test:world-book-15` 用[两册独立合成书](research/world-book-15.md)验证旧画、书外私聊、附件去向、途中工作、同行见闻、重启和百日间章。使用统一测试时钟和固定 DSH 的本机脚本模型。验收核对实际请求与落盘产物，不读试用书。

`pnpm test:world-book-16` 用[讲座对照与借电脑](research/world-book-16.md)验证主进程核对、同名来客、转达、提醒与旧批准。只启动本机 DSH 与合成邮箱。验收时可设 `LCA_TEST_VISUAL_RUN=02`，将本轮图片和百日明细写入 `test-results/visual-persist-02/`，保留前一轮证据。

`pnpm test:world-visual-04-preflight` 生成[七张合成联调样单](research/world-visual-04-preflight.md)，离线演练换版复领、断线和回执核对。使用独立的无脚本预览页。真实画室与供应商不参与。

`pnpm test:world-visual-04a` 校验冻结 RC1 四份契约/向量输入摘要，并运行协议、持久队列、Windows 假 Render 子进程、合成溯源、权限隔离与 C01–C06 故障矩阵（`realAtelierCalls=0`，拒绝真实画室路径）。`pnpm test:world-visual-04a-book` 严格复用已构建 `out/`（缺构建或指纹不符直接报错，不自动重编），运行真实 Electron 三册对比、冷重启原键找回、一次性 `duo` 丢执演练、权限隔离及真实墙钟 ≥120 秒假子进程慢图（途中对话、交付、推进与 `.lca-save` 备份）。`pnpm test:world-visual-04a-handoff` 离线校验只读脱敏交接包摘要、字段、计数与脱敏规则，并在干净临时目录验证缺件、改字节、伪造通过和泄密四类负例均被拒绝。隔离联调启动与恢复入口为 `pnpm world-visual-04b:book -- --run <runId> --mode mock`（默认替身演练、按 `<runId>` 复用独立数据根并拒绝日用路径；V04-B 本机实联需显式 `--mode local-real --i-confirm-v04b-local-only`，历史证据见[V04-A 验收报告](research/world-visual-04a-acceptance.md)）。

2026-12-18 复核 M3.1 的 G01–G09 和同版 RC1 向量。实联与替身应分别使用全新 run ID。开发书从模拟日 10:00 按 1 倍速运行。进入「工具与设置 → 本机画室隔离联调」后，实联必须先选安装根、再选独立测试工作区。能力应为 `atelier.render/1`、`lca-scene`、`lca.scene/1` 和 `local`，核对目标再启用。重启保留订单，实联总开关回到关闭。换库、切到外发或执行文件变化时停下核对，禁止换键补单。

首轮按 `empty`、`aisle`、`duo` 各一单。前两张等到入册，第二单期间插入无关事件。第三单勾选一次性丢执，推进到修订 5，重启后原键找回，预期只归修订 4 历史。界面次数按进程分段，最终对齐双方持久记录、三张图摘要和零外发动作。修复后通过 101 项专项与 Electron 三册替身回归，真实双程序尚未验收。

第二轮阶段 B 如需验证单幕外发，必须与本机书严格分离，使用独立 `r2b-*` 隔离书：`pnpm world-visual-04b:book -- --run r2b-<id> --mode external-once --scene aisle|duo --i-confirm-round2-external`（与 `--i-confirm-v04b-local-only` 互斥，受 `LCA_FORBID_REAL_ATELIER=1` 拦截）。外发书默认总开关关闭，只允许核准后的 `external` 目标（禁止回落本机预览），按 `r3 → r4` 顺序每幕最多一次 `mayHaveSent` 提交额度且跨重启持久保留，提交前须通过主进程原生弹窗确认（120 秒过期、暂停/漂移失效），并在画室回退 `local` 止血时保留原工作区已发订单的只读找回与复领。

`pnpm test:world-visual-cost` 用无图、百日复用一图、百日各有一图三组书，逐一核对归档、恢复、体积和翻页延迟。按[百日脚本](../scripts/world-visual-cost.mjs)记录原始样本。只比较同机、同构建、同输入的结果。这些专项都用源码检出，清除继承的 `LCA_TEST_EXECUTABLE`，为测试分配独立的 `LCA_TEST_DATA_ROOT` 和 `LCA_TEST_CACHE_ROOT`。

`pnpm test:model-routing` 使用临时日页和证据库。普通邮件可确认、忽略和导出，旧校园候选只读。模型请求中只应有仍有效的事项，读过邮件后再读刚上传的文件仍须批准。另跑 `pnpm test:campus-facade` 验证新版校园助手的授权、决定、计划和文件交付。按[校园助手接入说明](campus-facade.md)选择匹配的后端源码和已装依赖的 Python 环境，使用可执行文件实际路径，避免目录链接触发启动完整性保护。Windows 上的应用执行别名可能能启动 Python，却无法读取程序本体来核对摘要。应把该次检查的 `LCA_TEST_PYTHON` 指向能读取和执行、已安装依赖的解释器，保留完整性检查。

当天重新继续使用 `pnpm test:recontinue`：实际 Electron 和固定 DSH、本地脚本模型，验证右键/悬浮消息菜单、不可用原因、预览、短暂回执、归档、草稿、重启、重新发送、私人存档恢复及 04:00 拒绝。版本撤销、消息反馈和失败重试另有服务/记忆单测；记忆排序、完整摘要覆盖和工作证据边界继续由现有单元测试覆盖。[范围与证据](recontinue.md)。该命令不调用真实服务。

`pnpm exec vitest run tests/unit/dsh-journal.test.ts -t undo` 使用真实临时日志和模拟 DSH 主机，覆盖撤权失败、切换项目、日志写入前后异常、清理失败、回执丢失、清理期间撤权和旧缓存。每个场景核对日志与可见历史，并检查继续发送和重启后的实际投递目标。

按改动选择检查，分别报告静态、合成流程、真实服务和实际使用的证据。完整脚本以 [package.json](../package.json) 为准，`pnpm run` 可查看当前列表。

世界泡的 `pnpm test:world-book-01` 复跑[空书、非空旧书往返和日志与画面基线](research/world-book-01.md)。`pnpm test:world-book-02` 用 Electron 验证[隔离书页](research/world-book-02.md)的出行、打断、跨日与重启。手动试玩用 `pnpm demo:world-book`。三条命令都使用独立开发者数据，不需要日用存档或真实模型。

`pnpm test:world-book-14` 在合成书中通过脚本模型、DSH 与实际 Electron 走聊天、同行、先行离开、自主外出、翻旧景、重启、索引重建、途中导出和跨日恢复。用 `LCA_TEST_EXECUTABLE` 指向候选包内 EXE 后可单独运行 `node scripts/smoke-world-book-together.mjs`。另设 `LCA_PREVIOUS_RELEASE_DIR` 指向第八版构建目录，运行 `node scripts/smoke-world-book-pre-together.mjs` 检查已有独自出行能否在新版继续。两者只使用新建的合成书。另可在 UTC+8 08:00 至 21:00 的出行时段运行 `node scripts/smoke-world-book-working.mjs`。它用普通模式、真实时钟和本机回环的两个脚本模型，在同行中委派写文件，等工作进行时再聊一句，核对只有一项工作、交付凭证、文件散列与未改变的行程。自然语言理解和长期体验须另验。详见[在场与同行](research/world-book-14.md)及[第 14 批验收](research/world-book-14-check.md)。

`pnpm test:world-book-03` 先跑存档校验、原生数据库、故障与回退测试，再构建并用 Electron 导出超过旧版三项上限的合成书，预检后恢复到另一份独立数据目录。每轮合成原书、存档和恢复副本合计约 1.3 GiB。见[存档格式、测试说明与结果](research/world-book-03.md)。

`pnpm test:world-book-04` 验证[生活记录与检索](research/world-book-04.md)。先跑生活、见闻、索引与存档单测，再用隔离 Electron 书本跨日赴约，恢复较早的档案并重启。最后按 365 天、每天 8 小时且出行 1 次的合成负载检查生活变化与分钟记录合计低于 20 MiB。报告在 `test-results/world-book/04/report.json`。

`pnpm test:world-book-05` 验证[书签画面纠错](research/world-book-05.md)。先测三种书签、三档光照、错误观察、限额、迟到结果和存档，再断言绘制单与生成器只能产出待核验候选。最后构建并用隔离 Electron 和本机模拟服务跑日程、日记、隐藏、重画和恢复。回执在 `test-results/world-book/05/electron.json`，画面在同目录的 `electron/`。全程无需真实模型。

`pnpm test:world-book-06` 运行[百日回放与年度恢复](research/world-book-06.md)。按日比较关闭生图、正常图片和损坏图片三轮结果，用 Electron 检查第 13、64、100 天的礼物架和来源页。另生成 365 页生活日志，测打开、检索、导出、恢复和再次重启。原始报告和五张截图在 `test-results/world-book/06/`，使用独立开发者目录和手动时钟。

`pnpm test:world-book-07` 对照[五种起点与不同打开方式](research/world-book-07.md)，读取原有偏差样本，用当前实现重跑同一矩阵，另核对人物、见闻和自主改道的前因，结果写到 `test-results/world-book/11/compare.json`。`pnpm test:world-book-08` 验证[隔离间章](research/world-book-08.md)的分段一致性、期限、见闻以及关闭 Electron 后的百日重开。手动试玩用 `pnpm demo:world-book-08`。隔离演示回执保存在 `test-results/world-book/08/`。

`pnpm test:world-book-09` 验证[普通间章写入和恢复](research/world-book-09.md)，覆盖旧档起点、时点查询、写入中断、时钟回拨、休眠事件、存档和索引重建。隔离 Electron 书本采用普通生活服务。运行结果在 `test-results/world-book/09/report.json`。操作系统休眠使用 Electron 事件模拟。

`pnpm test:world-book-10` 验证[旧书店初遇与再遇](research/world-book-10.md)，覆盖同称呼不同人、改称呼、各自见闻、间章、旧档和恢复边界。构建后在隔离 Electron 书本上检查日程，重建索引，再到另一数据目录依次恢复两份私人存档。回执和两张日程截图在 `test-results/world-book/10/`。

`pnpm test:world-book-11` 验证[经历如何改变选择](research/world-book-11.md)。用同一次初遇对照分支，单独移除邀请验证因果，并检查忙碌、提前返回、时钟回拨、分段重开和见闻隔离。构建后在隔离 Electron 书本中核对日程、索引重建，以及有无后续选择的两份私人存档。回执和截图在 `test-results/world-book/11/`。

`pnpm test:world-book-12` 覆盖[间章回看与共同见闻](research/world-book-12.md)，包括并发查询回执、暂存和撤回。隔离 Electron 翻阅两个百日空档，检查按需读取的地点插图与重建后的书页。结果在 `test-results/world-book/12/`。

`pnpm test:world-book-13` 串行验证[两组百日配对、年度恢复和首屏成本](research/world-book-13.md)。包含 12 的构建与专项用例。全量配对和年度回放均耗时较长，性能测量时请避免并行重负载。两组均按编号保留样本，使用 `node scripts/world-book-holdout.mjs --case=46` 重放原组单例，增加 `--confirm` 切换独立复核组。低频结果只报告可达性，完整的比例等效判定另用 `--require-equivalence`。验收步骤见[Windows 候选构建计划](research/world-book-build-acceptance.md)。

## 日常检查

```powershell
pnpm typecheck
pnpm lint
pnpm test
```

纯文档改动检查链接、命令、一致性和 `git diff --check`，无需为文案重跑所有 Electron 场景。代码改动先跑相关单测与场景，扩大检查须有具体原因。

校园 Python 纯协议与映射账本可用 `pnpm test:campus-protocol` 验证，只需 `LCA_TEST_PYTHON` 指向本机 Python 3；脚本主动移除 `LCA_TEST_STUDENT_HUB_ROOT`，不依赖外部仓库。设置 Python 后，默认 `pnpm test` 也运行这一关；未设置时明确跳过，不表示 Python 层通过。完整 `pnpm test:campus-facade` 及 `scripts/fixtures/campus-facade-tests.py` 另需只读后端 checkout 的 `LCA_TEST_STUDENT_HUB_ROOT`，仅使用临时合成数据。旧世界兼容场景入口为 `pnpm test:world-0a`。

连续协作者实验分支的单会话关卡为 `node scripts/memory-conversation-gate.mjs`：固定 DSH、生产 controller／execution／记忆工具、真实文件 DuckDB，以及本地脚本模型与合成 768 维向量。验证记住→审阅→召回→纠正→原生压缩→新值及派生回复不重抽；脚本答案从实际注入的引用读取，金标准只用于断言。`smoke-memory` 另经实际书页审阅、更正、配置向量、压缩、分批日回顾及重启。两者均不代表真实模型质量。

执行关卡为 `pnpm test:continuity:execution`：一个实际 DSH 宿主、独立前台和两个工作 root、本地脚本模型及工具屏障。覆盖前台响应、同任务补充、事件幂等、指定停止、旧模型步骤在目标变更后不得执行动作，以及接收／消费回执。整条故事继续执行原生文件写入、检查点发布、立即追问、实际 SQLite 日页切换、DuckDB 更正、历史展开及次日旧摘要冲突检查；不是完整 T1–T16 或恢复验收。结果保存在 `test-results/continuity/execution/`；`continuous-work.test.ts` 检查调度、检查点与进度边界，`experience-index.test.ts` 检查长日覆盖、31 日分批汇总、失效及忘记后历史版本不复活。

GitHub `Engineering checks` 在 Windows runner 上执行锁文件安装、类型、lint 和单元测试。旧心流的 `probe:desk-command:runtime` 已随功能移除，不再作为 CI 入口；DSH、包内流程和实际升级仍按下文单独验收，不由静态 CI 结果替代。

[P2 工单核对记录](research/p2-reliability-20261212.md)列出当前实现、已退役入口和对应的回归证据。

连续协作者恢复关卡为 `node scripts/continuity-recovery-gate.mjs`：隔离 Electron 与实际 utility process，使用同一非空夹具验证完整向量、忘记回执、原 outbox、采集游标、检查点、交付水位、显式继续、旧存档和中断回滚。报告保存在 `test-results/continuity/recovery/`，不访问真实模型或镜像；Node 原生对应测试为 `continuity-backup-native.test.ts`。

`pnpm test:continuity` 对一个源码指纹顺序运行完整单测、类型和 lint、三个原生关卡、固定 DSH bridge／family／collaboration、一次生产构建及相关 Electron 场景。末尾的 T1–T16 审计只接受该次运行实际生成的报告，不查找旧的“最近通过”结果；保留每项检查和日志哈希。90 条检索样本与 24 条故事仍保留，完整真实模型回答／成本矩阵另行授权。`--list` 可查看任务列表。

`node scripts/probe-memory-stories-quality.mjs --work-interruption` 仅复测冻结的 S16／S20，不带此选项仍为完整 24 条。预检加 `--self-test`，准备授权加 `--prepare <预检目录> <新模板>`，各阶段都必须使用相同范围，并设置固定的 `LCA_TEST_EXECUTABLE` 和新建 `LCA_QUALITY_RUN`。真实模式另需明确授权及已有的模型／向量配置；范围、顺序、限额和源码哈希必须与授权一致，不能拿两例预检生成全量授权。子集报告始终标记 `fullSuitePassed: false`，结果见[候选 11 独立复测](research/continuity-candidate11-interruption-live-20261104.md)。

`--remaining-stories` 只执行其余 22 条；`--pending-stories` 是本候选七例已通过后剩下的固定 17 条（S23、S24、S01–S15）；`--completion-stories` 只执行最后的 S13–S15。这三个选项和 `--work-interruption` 互斥，各范围绑定自己的预检与授权。用于同一候选分批验收时，必须另行核对各批证据的版本、判定条件与覆盖并集，不能把子集的 `qualityPassed` 当作完整 24 条通过。当前推进范围及原检索超时的诊断边界见[质量验收目标](research/continuity-quality-goal-20261104.md)。

`node scripts/audit-memory-quality.mjs <输入清单.json> <新报告.json>` 是上述质量测试的离线汇总核验入口。清单指定 `retrievalRoot` 和 `storyRoots`，只读取测试报告、原始逐例结果、评审回执及源码快照；核对同一候选、真实请求、90 条重算评分及全部 24 条覆盖。缺项或证据不一致时报告 `ok: false` 并非零退出，不读取连接配置或发请求。

候选 11 已完成上述完整核验：90 条检索达到固定阈值、四个独立授权窗口覆盖 24/24 条故事，最终报告 `ok: true`、无缺项或证据错误。逐例结果和失败修复记录见[最终验收记录](research/continuity-quality-goal-20261104.md)。真实范围为受控材料上的模型回答、工具步骤和 Voyage 检索；自动抽取质量、实际安装／升级、第二台 Windows 及长期体验保持各自证据边界。

故事 IO 会将每个向量结果绑定到原请求，记录不含地址、密钥或正文的传输阶段和错误码。模型准入检查生产 runtime 的实际存储／向量错误；完工投递与用户上下文可交错准备，不能把任意在途查询当成超时。语义审阅前会等待已发出的向量结束并核对无失败；失败后不重试、不把迟到结果改判为通过。汇总核验允许明确审计过的旧 IO／harness 精确指纹组合保留其已完成且全部请求成功、查询未超时的案例，同时核对新 IO 依赖指纹和关闭时零在途向量；不通配接受任意旧夹具。

自动验收现包含六个普通产品世界引用场景和生活作品入口；`test:continuity:world` 可在构建后单独执行。`test:continuity:postgres` 只对本次新建的独立 Docker pgvector 容器测试，缺环境时报告 unavailable；成功退出不意味着 PostgreSQL 已通过，需检查其 status。`test:continuity:prepare-live <本次报告目录>` 仅生成待授权的真实服务清单和额度建议，不调用模型。完整范围、失败记录及证据边界见[自动验收记录](research/continuity-automatic-acceptance-20261101.md)。

`node scripts/continuity-postgres-gate.mjs --product` 复用同一隔离数据库入口，另跑正常设置页的镜像开启、断库更正、待同步队列重启、重试幂等、带待同步删除的非空存档、恢复后新镜像代次和再次重启共七组检查。使用预置的已审阅长期记忆和本地合成向量，不调用真实模型或 embedding，也不评估长期记忆晋升质量。构建后可直接测源码；设置 `LCA_TEST_EXECUTABLE` 可测指定包，报告记录 asar 哈希。`LCA_TEST_PGVECTOR_IMAGE` 指定已经存在的本地镜像；`LCA_TEST_DATA_ROOT` 为每次新 profile 提供短路径根，报告留在 `LCA_CONTINUITY_RUN_DIR`。Windows 上不要把 SQLite profile 嵌套到较长的报告路径中；测试退出后只停止本次容器，保留数据与失败证据。

连续工作实验中的 `smoke-collaboration` 通过正常产品入口开工，保持 Worker 的成员请求阻塞，检查前台聊天、工作选择、成员步骤、任务板和停止／重启；`smoke-v12-recovery` 复用该路径，再验证待核对状态、显式继续、非空工作存档与两次冷启动。早期由前台直接创建成员的 P5／P6 脚本保留于 Git 历史；其固定 DSH 来源、安全和成员控制合同仍由 bridge／family／collaboration 检查承担，不能把新脚本报告称作旧 UI 矩阵全量重跑。

大体积合成数据可通过 `LCA_TEST_DATA_ROOT`（相关 Electron profile）、`LCA_TEST_ARTIFACTS_DIR`（原生单测）和 `LCA_TEST_CACHE_ROOT` 指向单独卷；每个场景仍创建独立 ID，端口顺序使用或由系统分配。`pnpm test:continuity:package` 读取 `LCA_RELEASE_DIR` 的固定构建回执，核对原生模块后在包内 EXE 执行 SQLite、完整非空恢复、记忆书页和工作恢复。它不安装或卸载应用，也不替代完整 `test:package`、升级、第二台 Windows 或真实服务验收。

## 主要场景

| 命令 | 核验重点 |
| --- | --- |
| `test:electron`、`probe:sqlite`、`probe:journal` | 原生模块、受限 IPC、日志和重启。另见 `tests/unit/session-carry.test.ts`，覆盖跨日番茄事件在重复投影、无关追加和重新打开日志后只出现一次 |
| `test:harness`、`test:failure-narrator`、`test:questions` | 工具回合、取消、失败与有界询问 |
| `test:developer` | 开发者 profile、调试 MCP、脚本模型经本地接口跑在 DSH 上、场景导出与展位拒绝 |
| `test:providers`、`test:model-slots`、`test:model-routing` | 配置、热路由、隔离、上下文、候选和重启；`test:providers` 另覆盖经 DSH 的连接测试、错误密钥的三角警示与详情对话框（服务商原话、请求地址、Esc 关闭后焦点返回）及快照不含密钥 |
| `test:documents`、`test:campus` | 文件解析、原文边界、版本确认与真实本地交付 |
| `test:plugins`、`test:mcp`、`test:student-hub`、`test:student-hub-candidates` | 安装、指纹、工具白名单。旧校园插件的测试副本从合成库读取一条事项，首次启用和重启均核对实际写入尝试、零新增卡片与交付、快照无原文。此项不验证真实校园服务和旧插件的中文解码 |
| `test:memory`、`test:history`、`test:optical` | 来源、摘要、旧页、可选光学守卫和恢复 |
| `test:pomodoro`、`test:mini`、`test:resources` | 计时、双窗口、显示器边界与资源准入 |
| `test:dsh-bridge` | 真实 DSH 运行时 + 本地脚本模型：引用及本地时间 / 时区随开场消息、下一轮退役（含重启后）；第三方结果降级本轮、下一轮退役（含重启后）；聊天与工作模型交接、思考档位、自主额度、事件步数上限、项目信任；`probe` 场景经真实适配器做连接测试（一条路由通过，另一条返回 401 与服务商原话） |
| `test:state-routing` | 隔离 Electron + 本地 HTTP：门牌直接工作、文本状态交接、过期回复拒绝、状态持久化与无重放重启。DSH bridge 的 `state-*` 场景另覆盖截断、主进程拒绝及交接后来源限制不降级 |
| `test:model-capabilities` | 隔离 Electron / HOME + 本地 HTTP：手动能力保存及 DSH 元数据、思考参数映射、off 的省略 / 显式值 / 默认语义、输出上限、图片正反路径、模型切换、重启、恢复自动与凭据隔离 |
| `test:dsh-family` | 1.2 P2：临时项目／HOME／profile、本机脚本模型；真实 DSH + 生产 bridge 的成员审批、撤销、闲置主角色、多层委派、跨项目拒绝、迟到消息、摘要与冷恢复，原 14 场景，加 P3 的 `spawn-manager` 权限绕过回归，共 15 场景。fixture 不代改权限或退役内容；合成证据边界见 [P2 回执](research/v1.2-p2-20261023.md)。原反例保留在 [P0 / P1 回执](research/v1.2-p0-p1-20261023.md)对应提交 |
| `test:dsh-extensions` | P3：隔离 HOME / profile / 本地合成 bundle，生产 main 服务和 bridge、Electron Node 模式与随附 pnpm；PATH 排除系统 Node / pnpm。完整生命周期、独立脚本批准、运行中取消、丢失 IPC 回执冷恢复、核心保护与加载失败状态。不是页面或安装升级验收，见 [P3 回执](research/v1.2-p3-20261023.md) |
| `test:extension-cordis` | EX03：固定 Cordis Loader 的实际 fiber 与两个合成包，验证暂存贡献回滚、迟到结果、重复激活和有界清理；资源为合成夹具，不代替完整 DSH 安装 |
| `test:extension-runtime` | EX03：生产 main / DSH 管理器离线安装、配置、启用、依赖撤回、丢失回执、共享进程回收、升级与卸载；对比 LCA / DSH 程序逐文件 hash；零模型和外部服务调用 |
| `test:extension-v2` | EX03：构建并启动隔离 Electron 书页，走原生目录 / 配置选择、批准、实际激活与停用回收；截图及证据在 `test-results/extension-v2-*`。不是真实服务、包内或安装升级验收 |
| `test:extension-ports` | EX04–EX05：生产 main / 固定 DSH / 两个合成包及本机脚本模型；事件节奏、原文隐私、直接输入拦截、两客户端选择竞争、丢回执只读核对、日程健康和代次撤销；零真实模型和外部服务调用 |
| `test:extension-ports-book` | EX04–EX05：构建后实际书页安装两个包；呈现、原文、来源退役、决定与只读核对、完整标题的番茄草案 / 确认，以及停用后独立计时不写回；截图在 `test-results/extension-ports-ui-*` |
| `test:artifact-providers` | IM02：真实固定 Cordis、原生跨进程预算锁、本地文件 / PNG 合成供应者；私有传输、缓存、丢回执只查原操作、双客户端取消、停用与冷重启；零模型 / 外部服务调用 |
| `test:artifact-providers-book` | IM02：构建后书页安装合成包、零额度登记 / 显式选择、本地文本 / PNG 预览、隐藏撤销旧 token、停用后保留文件；截图在 `test-results/artifact-providers-ui-*` |
| `test:extensions` | P4：隔离 Electron 书页、原生选择的合成目录与逐次审批；本地 bundle 安装 / 启停 / 重启 / 移除、独立构建批准、丢失回执后同 ID 核对，Markdown 技能导入 / 优先级 / 修改删除 / 跨项目 / 冷启，以及实际 DSH 技能与 MCP 调用。仅本机合成模型与服务，截图和回执写到 `test-results/p4-*`，见 [P4 回执](research/v1.2-p4-20261023.md) |
| `test:dsh-collaboration` | P5：固定 DSH 的普通委派 / Team 共存、单一控制路由、成员关系、任务 revision / 依赖 / 范围提示、持久来源退役、两类容量、失败占位、断连回执、冷恢复及整组自主额度；Electron Node 模式，隔离 HOME / profile，PATH 排除系统 Node / pnpm |
| `test:collaboration` | P5：实际书页中的成员和任务、消息、单成员停止、整组停止、断连后刷新核对同一操作、冷恢复及窄窗口；V1：左页底部手账分镜（最多三格、同工位 `×N`、已结束汇总纸签）、整房远景改为手动打开，冷恢复后仍可手动看房间、点帮手的卡片与“更多”；只用本机脚本模型。复用已构建产物可运行 `node scripts/smoke-collaboration.mjs`；设置 `LCA_TEST_EXECUTABLE` 可指定包内 EXE。证据在 `test-results/p5-*`，见 [P5 回执](research/v1.2-p5-20261024.md) |
| `test:v12-recovery` | P6：跨项目、冷启动、审批中取消、成员忙碌边界、DSH 退出、来源退役的实际请求、可控时钟日切、私人存档恢复及再次冷启。隔离 profile / HOME / 项目、本机脚本模型；可用 `LCA_TEST_EXECUTABLE` 复跑包内 EXE。不是实际跨日长期使用，见 [P6 回执](research/v1.2-p6-20261024.md) |
| `test:sleep` | 隔离 Electron 与合成时钟 / 模型：手动睡眠、夜灯 / 熄灯、夜间安全日切、06:00 自动醒来、08:22 恢复时校正、手动存档保留、最终素材与动画完成截图 |
| `test:life-port`、`test:life-work`、`test:room` | 生活状态、实际产物、日记与重启 |
| `node scripts/smoke-world-0b.mjs [输出目录]` | 构建并准备 DSH 后，跑 8 天两地点访问、改期、界面、本机脚本模型实际输入、重启和非空存档恢复。另核对旧书店当次插图及天台无图纸条。可设 `LCA_TEST_EXECUTABLE` 指向包内 EXE |
| `test:world-scenes` | 场景小图纯逻辑、跨重启归属持久化、历史归档与恢复、静态规则与合成服务边界校验 |
| `test:world-animations` | 地点分层与有限动画共享契约、受限播放器单测，以及离线分层护栏、精灵表头发轮廓带、VP9 透明通道 WebM 编解码实测（0 次外部调用） |
| `test:world-an02` | 仅源码 Electron，清除 `LCA_TEST_EXECUTABLE`。隔离夹具模拟书店程序光影，检查双表面播放、保护区清零、历史拍照、熄灯、减缓动效和缺层回退。包内程序禁用开发夹具 |
| `test:world-an04` | 用正式资产检查书页、迷你窗、角色动作与场景、历史照片、暂停和返程重启。可设 `LCA_TEST_EXECUTABLE` 指向包内 EXE |
| `test:world-im04` | 隔离 Electron + 本地合成 `/images/generations` 与聊天服务：默认关闭检查、启用配额、日程/只读日记小图展示与隐藏/重生成、跨重启保留，以及 `.lca-save` 历史恢复与缺图回退（0 次真实付费调用） |
| `test:world-cp-cafe` | `CP-CAFE-02`：隔离 Electron + 固定 DSH；核验内置 `lca.place.cafe` `v1.2.0` 全部 14 项已采用资产与零废弃候选泄漏、三时段（含夜景 `baked-night`）与三处细节变体、外景程序化光影与保护区零侵入及 `reduced-motion` 回退、迷你窗、历史照片回放、双纪念品（纸杯垫与纸杯套）窗台/礼物架渲染，以及外部内容包夹具的安装、卸载、缺包墓碑（保留媒体 vs 文字线稿回退）与 `.lca-save` 冷恢复往返（0 次真实模型或付费调用） |
| `test:place-art` | 离线地点美术像素与账本门禁：含遮罩对齐/余弦内羽化合成、`preflight-mask` 硬门禁与坐标叠加图、`review-pack` 汇总审图板、透明图标标准化、并发配额原子锁与来源链校验（0 次外部调用）；配套 `tests/unit/place-art-automation.test.ts` 覆盖 `openai-batch-runner.mjs`、`codex-place-single.mjs`（`tool-quota` / `builtin-image-gen` 自动路由与无逗号 `-i` 暂存）与 `openai-vlm-critic.mjs` 的离线夹具回归 |
| `test:gifts`、`test:backup`、`test:characters` | 礼物同意、存档与角色作用域 |
| `test:package --unpacked-only` | 构建回执、包内 EXE 和独立测试数据 |

表中省略 `pnpm` 前缀。多数 Electron 脚本自带 build；复用构建或指定安装 EXE 时先读对应脚本，不能随意绕过前置检查。

`dsh-bridge-check.mjs state-source-restart` 覆盖读外部来源后切换状态、下一轮来源退役并执行新命令、第三轮冷恢复。系统 / 开发者提示的替换记录必须在 DSH 已打开的步骤内写入当前坐标：桥在 `agent/request` 钩子完成退役，再允许模型请求；不能在 `session/event` 内递归追加。会话不存在才允许新建，损坏或不可读的既有日志保留原错误和文件。此修复防止生成新的损坏记录，不自动修复旧日志。

团队远景 V2 补充检查：`tests/unit/dsh-member-focus.test.ts` 用假时钟核对窗口、换位与长思考；`dsh-member-steps.test.ts` 验证有界回放、路径 / URL 摘要、来源退役后仍隐藏旧目标和字段剥离；`team-scene.test.ts` 验证按种类摆位、稳定座位、溢出与家具深度。`test:dsh-collaboration` 新增工具 / 思考 / 同伴消息阶段、最近 12 步、成败、已卸载成员的只读回放、跨根拒绝和受限来源隐藏目标。`test:collaboration` 新增实际子代理读文件后的 `data-station`、中文步骤卡片与快照无目标检查。

`node scripts/team-room-preview.mjs` 用本机已装 Chrome 检查 `team-working`、`team-workstations`、`team-statuses`、`team-blocked` 假场景，保存工位 / 状态、白天、夜间、减少动画、干净 / 受限卡片和窄窗口截图到 `test-results/team-v2-preview/`。左页默认保留近景，脚本先手动打开“看看房间”再检查整房远景；验证全部 15 张小桃子与 2 台电脑、每个茶桌座位一台电脑、可见头部点击、键盘与焦点返回，并检查隐藏房间不截获点击。开发场景切换条会盖住页角，脚本用 DOM 点击打开远景；实际安装包不带此工具条。`--serve` 只启动预览服务，端口由 `LCA_SHOT_PORT` 指定。不下载浏览器，不调用真实模型；这些截图不代表真实模型日用验收。

若需要单独复核团队房间，可在 build 后运行 `node scripts/smoke-collaboration.mjs --team-room-only`：仍检查消息、停止、任务操作、冷恢复和新书页路径，只把“丢失回执”故障注入换成正常重开任务。回执写明 `teamOnly: true`，不能称为完整验收。2026-10-28 已修复回执先通知后落盘的竞态并通过完整脚本，旧失败证据保留。

2026-10-28 的检查结果、失败证据与美术交接见[团队远景 V2 回执](research/team-room-v2-20261028.md)。

开发者场景的脚本回复由本地模型接口交给 DSH：脚本里不带 `lca_` 前缀的 LCA 工具名会按 DSH 提供的名字发出；`get_context` 是 DSH 最近一次发给模型的请求。她的回合比旧循环慢一点：脚本要等模型请求真正到达（看 `get_context`）再拨时钟，她说话时被拒绝的命令（如导出存档）用 `whenIdle` 重发。

1.1 移除了旧心流、书桌命令、预览电脑、网页读取、分身和任务对象，以及它们的脚本（`test:heart-flow`、`test:task-object`、`test:timeline-safety` 等）与审计探针 `probe-context-continuity`；历史结果留在 git 记录和 [研究记录](research/) 里。旧心流的会话仍可在设置里查阅状态与差异，`test:room:upgrade` 覆盖迁移、只读差异与失败写入过滤。

测试窗口默认透明并使用 `showInactive`，不抢焦点；需要目视验收时设置 `LCA_TEST_SILENT=0`。不另装 Playwright 浏览器。开发与测试使用合成来源和独立 profile，不借参考项目的真实数据填样例。

## 真实服务与资源

真实请求必须属于当前获授权任务，配置可用不等于授权调用。普通文档、单测或合成回归不会自动升级成以下探针：

- `test:real-model` 要求显式 `LCA_REAL_MODEL=1` 与授权 providers 文件；检查流式、工具往返、普通 UI 与 `probe:cache-live` 缓存 usage 对账，结果不打印正文或密钥。
- `node scripts/smoke-real-spend.mjs`（体验打磨新增）同样要求 `LCA_REAL_MODEL=1` 与授权 providers 文件：在隔离临时档案里通过普通产品书页发送 1 轮聊天，然后读本机 journal 与快照账本，核对 `model/attempt` 预留、报告 token 和 `resources.model.totalReservedUnits`；输出只有布尔和计数，不打印正文或密钥。一次运行约一次 chat 请求，不含后台、隐私或工作槽位；运行后删除临时档案。
- `probe:cache-live`（M1 缓存观测）使用合成提示词与独立临时 profile，最多 6 次调用 / 20,000 输入 token / 90 秒单次超时；报告只含数字、布尔与槽位别名，验证供应商原始 usage 与 `model/attempt`、重启后 journal 三方一致。`LCA_CACHE_PROBE_PAIR_SLOTS` 可指定做相同前缀两次的槽位，`LCA_CACHE_PROBE_REPORT` 写本地证据。两种供应商形状已于 2026-10-19 用授权端点完成真实 payload 验证；换端点后重跑即可复验。
- `probe:privacy` / `probe:model` / `probe:harness` 可能调用已配置模型。`probe:harness` 用真实模型跑一个 DSH 回合并调用一次 LCA 时钟工具。失败不回退 fake，真实质量与连通分别评价。

`node scripts/probe-continuity-provider.mjs` 是单独授权的最小 OpenAI 兼容 provider 诊断：固定五个协议请求，再运行一次 DSH 时钟往返；最多 8 次实际转发、128,000 预留单位、零自主预算，单次网络等待 45 秒。需设置 `LCA_REAL_MODEL=1`、授权的 `LCA_PROVIDERS_FILE`、固定候选 `LCA_TEST_EXECUTABLE` 和全新的 `LCA_PROVIDER_PROBE_RUN`；已有运行回执拒绝覆盖。`--self-test` 只调用本地假服务并验证超限拒绝，不读取真实连接。该入口在隔离的包内 Electron 主进程载入源码执行适配器，使用包内 DSH／桥接文件；不是普通产品书页和 Worker 整场景。真实报告只含状态、计数、时间和用量；运行时不得自动重试整批或重置账本。当前首批结果见[真实探针记录](research/continuity-provider-live-20261101.md)。

`pnpm test:continuity:world-live` 则走指定包的普通产品书页，使用六个世界状态和逐例语义审阅。独立授权上限为 12 次、256,000 预留单位、零自主额度；运行目录由 `LCA_WORLD_PROBE_RUN` 指定，`--self-test` 不访问真实服务。每次转发绑定已发布且未消费的应用准入回执，报告区分产品完成、语义审阅和网关失败。首次真实批次因第五例网关失败停止，未执行第六例；不能重置账本自动重试。结果及离线修复见[世界表达真实复测](research/continuity-world-live-20261101.md)。

指定 `LCA_WORLD_PROBE_CASE=early-return` 可只运行第五例，硬限 1 次请求／16,000 单位。`--self-test --hold-after-done` 用本地服务复现协议已结束而 HTTP 仍开放的条件；原探针误报、修复及额外授权后的真实单例结果见[单例复测记录](research/continuity-world-single-retest-20261101.md)。

`test:continuity:work-live` 与 `test:continuity:memory-live` 通过指定包的普通产品入口执行工作和记忆整链路。`--self-test` 使用本地脚本服务；仅此模式下，省略 `LCA_TEST_EXECUTABLE` 可以复用 `pnpm build` 后的源码 Electron，报告记录 out 文件与桥接指纹，不能记为包内验收。两种模式均要求全新的 `LCA_CONTINUITY_PROBE_RUN`。真实执行仍要求固定包、匹配包／桥接指纹和批次额度的一次性授权。`test:continuity:prepare-probe <work目录> <memory目录> <新输出目录>` 只生成待授权模板。工作交付的自主额度包含在总额内；记忆还单独限制向量请求及字符数。结果、恢复缺陷修复、使用方法和未测边界见[工作／记忆预跑](research/continuity-probes-preflight-20261102.md)。取消世界单例另见[真实结果](research/continuity-world-cancelled-20261102.md)。

工作 self-test 故意重放 `inspect_work → 猜测 update_work → 额外 start_work`，再测试用户撤回后再次调用修改也被拒绝；随后验证正常澄清的两条原文确实进入同一工作。含糊场景对整个工作集合、目标版本、代次和状态做前后比较，并要求实际出现澄清，不能只检查原先两项的版本。`work-request.test.ts` 另覆盖原文作用域、名称与旧输出值混淆、审批／未提交回答、重复创建、重开去重及明确请求的正常执行。

此前独立候选 `continuity.6` 的同包基础四项、本地工作八组、记忆七组和真实本机 PostgreSQL 镜像产品七组通过，见[候选 6 验收](research/continuity-candidate6-acceptance-20261102.md)。该本地轮次没有安装／发布或真实模型调用。`continuity.5` 的真实记忆七组及人工语义复核完成，但收尾 JSON 读取竞态使原自动报告失败；工作在排序断言处停止，当轮未执行尾段。旧版本结果、消耗及 Docker 修复见[候选 5 续验](research/continuity-candidate5-acceptance-20261102.md)，此前失败见[首轮服务实测](research/continuity-services-20261102.md)。`dsh-bridge-check.mjs state-foreground state-foreground-sign state-worker` 可离线验证独立车道下的门牌与工具范围。

上述本地轮次之后，候选 6 的新授权真实工作批次完成 31 次完整响应；前四组通过，第五组含糊指令实际改变 WORK_B 版本并额外创建工作，首次失败后已停止并关闭额度。这个缺陷与旧排序误报不同；停止／恢复尾段没有继续执行，见[真实工作失败与边界](research/continuity-candidate6-work-live-20261102.md)。

该缺陷的主进程修复、原文与澄清边界、故意发送错误工具调用的回归和本机候选 8 结果见[修复与离线复验](research/continuity-work-request-20261103.md)。随后获授权的[候选 8 真实工作复测](research/continuity-candidate8-work-live-20261103.md)以 36 次请求完成九项检查与语义核对，零向量调用；该批已关闭，下一批另需授权，候选 6／8 的余额均不复用。

同一生产源码的 [22 步骤完整统一回归](research/continuity-candidate8-regression-20261103.md)随后通过，包含 968 项单测、另跑的 8 项本机 PostgreSQL 集成检查及 T1–T16。新增 `node scripts/probe-embedding-inputs.mjs --self-test` 在隔离 Electron 中调用生产适配器，单独验证 Voyage `document/query` 参数，不能替代普通产品记忆故事。固定包、新目录、授权模板和上限见[记忆／Voyage 复测说明](research/continuity-candidate8-memory-plan-20261103.md)；真实模式需单独授权，旧报告和额度不可复用。

该次获授权的[真实记忆复测](research/continuity-candidate8-memory-live-20261103.md)中参数两项通过，记忆前六组和恢复状态已验证，但恢复后的第 33 次模型请求触及 32 次硬上限；保留自动 `ok:false`，没有用事后九条回复复核替代完整通过。下一次应在新授权下独立补恢复尾段。

独立入口 `node scripts/probe-memory-restore.mjs --self-test` 已补齐，绑定原非空存档、固定包和新数据目录；`--prepare <通过的预检目录> <新模板>` 仅生成未授权模板。真实尾段曾因首个模型流未交付输出、再次 HTTP 尝试缺少新准入而停止；随后空流／流内错误诊断修复和正常尾段五项离线检查通过，见[尾段结果与新窗口范围](research/continuity-candidate8-memory-restore-20261103.md)。`[DONE]` 本身不等于有可用输出；故障注入只能用于离线模式，不能放宽真实调用准入。旧窗口关闭后不可续用额度，该窗口没有完成真实最终答复。

随后[新的独立尾段真实补测](research/continuity-candidate8-memory-restore-retest-20261103.md)完成五项和语义核对，2 次模型、4 次向量，窗口已关闭。只读 DSH 审计确认先前是缺少 `finish_reason` 引发重试；探针随后补齐 `MISSING_FINISH_REASON` 离线检查，29 项相关单测通过。旧失败不改写为通过，新的真实证据仍绑定运行时的原探针指纹。

人工审阅 `answers-for-review.json` 后，先在另一文件写完 `{ "batch": "work或memory", "accepted": true, "reason": "实际核对依据" }`，再用 `node scripts/publish-continuity-review.mjs <运行目录> <决定文件>` 原子发布。若审阅不通过，设置 `accepted: false` 并说明原因。发布器不覆盖已有回执、不修改已结束批次，不调用模型。不要直接创建目标 `semantic-review.json` 后逐步写入。

- `probe:student-hub-live` 要求显式 `LCA_STUDENT_HUB_LIVE=1`，使用临时库的只读邮件范围；不扩大到课程提交或外部写入。
- `probe:imap` 读取获授权文件夹；`probe:rodin` 会提交真实生成任务并可能收费。旧任务的预算不作为新任务的通行证。
- `test:pomodoro:realtime` 使用真实时间，区别于冻结或加速时钟。

## 安装与发布

`test:package --unpacked-only` 不安装 / 卸载，不能称为安装器升级验收。默认 `test:package` 发现已有同名用户安装会拒绝，不覆盖用户实例。

实际安装验收在空白 Windows 测试账户中串行执行，使用独立的合成数据根。先设 `LCA_RELEASE_DIR` 指向含构建回执、安装器和 `win-unpacked` 的候选目录。给 `LCA_INSTALL_TEST_ROOT` 指定含中文、没有逗号和 `&` 的短路径。不要通过修改日用账户的登记信息来绕过安装保护。

- `pnpm test:package` 核对注册版本、安装位置、EXE、应用归档和归档外的 DSH 启动脚本哈希。通过 Chromium 进程的域名解析限制和窗口离线模拟检查首启，随后正常重开并访问同一回环端点作为对照。卸载后重装，核对会话与安静模式。再跑历史、世界书日历、非空日页迁移和应用场景，最后核对卸载和注册清除。该测试不切断宿主机网络或让整机休眠。
- 固定 `LCA_BASELINE_INSTALLER` 为[正式版 1.1.0](releases/1.1.0.md) 的原始安装器，`LCA_UPGRADE_TEST_ROOT` 为另一个独立目录，运行 `node scripts/smoke-v12-upgrade.mjs`。脚本校验旧存档的 CRC、内容和 SHA-256，执行同路径升级、重启和旧存档恢复，卸载后检查旧页保留。重新安装 1.1.0 时只向空数据目录恢复原备份，禁止让旧程序直接使用升级后的数据。结果见 `test-results/p6-upgrade-*/report.json`。

Windows 上 `LCA_TEST_DATA_ROOT` 未设置时，合成 profile 默认放在盘根 `<盘符>\.lca-cache\data`（与测试缓存同处），不放在 checkout 的 `.local-data`：深层 worktree 叠加开发场景后，私人存档导出的 SQLite 暂存副本会超过 260 字符，导出报 `internal`（2026-11-05 在 `test:room`、`test:sleep`、`test:life-work`、`test:history` 出现）。安装矩阵仍可明确设置短的 `LCA_TEST_DATA_ROOT` 和 `LCA_TEST_CACHE_ROOT`（例如 `D:\.lca-cache\candidate-tests`）。场景在其下继续分配独立 UUID，调试端口由系统分配。深层 worktree 再叠加开发场景、房间 ID，可能让 DSH 子进程工作目录达到 260 字符；已复现该条件下 `spawn ENOENT` 与管道 `ENOTCONN`，不应把它误报成模型服务超时。使用短测试根不代表产品已通过任意长路径兼容验收。

所有支持 `LCA_TEST_EXECUTABLE` 的书页检查都必须启动指定的包内 EXE；共同初始化还会核对实际页面来自该 EXE 的 `resources/app.asar`。不能把源码 Electron 的结果记到候选包上。若完整检查中断，保留失败回执；只有固定同一个 app.asar 哈希、逐项记录脚本与辅助函数哈希，才能续跑未完成的矩阵。续跑集合通过不等于原来中断的整条命令退出码为 0。

包内和实装矩阵的扩展场景加 `--verify-node-build`。应用 PATH 仅保留 Windows 目录，确认 `node` / `pnpm` 无法解析，再经书页分别批准安装和 JavaScript 构建，核对实际构建产物与执行二进制属于同一 Electron。多次批准、构建、重启和回执核对串行执行，该场景的总超时为 15 分钟。其他应用场景仍为 5 分钟，各项内部等待和断言不变。可以用 `node scripts/smoke-extensions.mjs --verify-node-build` 单独复跑，此项仍是本机隔离证据，不代替第二机验收。

实装模式单独运行门牌 / 前台状态和模型能力书页，不计入 34 项矩阵。包内模式仍按下列命令单独执行。门牌测试验证状态协议、过时凭据拒绝和重启，门牌切到 work 后前台仍用 chat。完整矩阵已包含 `smoke-collaboration.mjs` 及 `smoke-v12-recovery.mjs`，应核对报告中的实际 EXE、工作选择及恢复检查和同一 app.asar 哈希。NSIS 卸载器返回后最多等 180 秒核对程序文件和卸载登记均已清除。先将 `LCA_RELEASE_DIR` 指向本轮候选的干净绝对输出目录。

```powershell
node scripts/smoke-package.mjs --unpacked-only
$env:LCA_TEST_EXECUTABLE = Join-Path $env:LCA_RELEASE_DIR 'win-unpacked/LoveCollegeAgent.exe'
node scripts/smoke-state-routing.mjs
node scripts/smoke-model-capabilities.mjs
Remove-Item Env:LCA_TEST_EXECUTABLE
# 核对固定 1.1.0 安装器并设置 LCA_BASELINE_INSTALLER 后，串行运行：
node scripts/smoke-v12-upgrade.mjs
```

每一步确认成功再继续；失败时保留原报告与日志，不用后一条命令的退出码覆盖前一条。团队素材另核对包内活跃图片哈希及旧坐姿未打包，预览截图仍属于源码合成视觉证据，不能替代包内协作流程。

DSH 运行时与 `resources/lca-bridge` 位于 asar 外；修改桥接时 app.asar 可以不变。候选身份和续跑还须固定安装器及这些目录的逐文件哈希，不能把相同 app.asar 当作整包相同。

`node scripts/smoke-v12-upgrade.mjs` 使用 `LCA_RELEASE_DIR` 的候选回执和 `LCA_BASELINE_INSTALLER` 指定的固定 1.1.0 安装器，在独立目录真实安装、覆盖升级、冷启和恢复旧版存档；聊天只连接本地合成接口。安装器会处理同名运行进程，安装检查必须与所有包内 EXE 测试串行；发现已有安装或运行中的同名应用时拒绝。临时目录须有至少 3 GiB 可用空间，退出码不替代包文件哈希和状态核对。

升级检查还会在旧运行时关闭后写入合成的既有 profile 配置，核对候选启动及新回合后，manifest 用户字段、既有依赖与 bundle 声明、Cordis patch 和 workspace 配置均保留。卸载后等待注册状态收敛；没有确定结果时保留 `needs-reconciliation`，不重复卸载。

`LCA_UPGRADE_TEST_ROOT` 可把升级测试的安装、临时文件和合成数据一起放到另一空闲卷；每次仍创建全新 UUID 目录，并只卸载该目录中已核对注册信息的测试程序。

`node scripts/smoke-real-collaboration.mjs` 为单独授权的三场景真实探针，需 `LCA_REAL_MODEL=1` 和获授权的 `LCA_PROVIDERS_FILE`。只由 Electron 主进程提取既有 chat/work 槽位，保留工作路由与两项思考强度；独立数据根，默认 48 万预留单位、零自主预算、12 分钟总时限。另获明确额度授权时可设置 `LCA_REAL_MODEL_BUDGET_UNITS`，该参数本身不构成授权，不自动扩额或重试。出现需要用户回答的问题或审批就停止，不自动批准。结果记录实际成员模式、完成状态、普通最终回复、续用身份、用量及包身份；触及预算不能换新数据根自动重跑，失败也不能以任务板完成替代最终交付。容量满额仍由合成回归证明。`--preflight` 仅核对启动与配置接入，不发送任务；它不是实际模型质量验收。

每次发布核对源码 revision、trackedDirty、构建回执、安装器哈希与该包结果。第二机、真实账号和长期日用另行记录。v0.1.10 的历史证据见 [版本记录](releases/0.1.10.md)，不自动代表当前 main 已重新验收。

确定性研究脚本及其局限见 [研究索引](research/README.md)。

SH04 新增 `pnpm test:campus-facade`：显式提供 `LCA_TEST_PYTHON` 和 `LCA_TEST_STUDENT_HUB_ROOT`，在全新临时数据中运行实际 Cordis、主进程、Python facade 与 loopback 模型替身，验证原文/提案/决定/规划/制品及后端失联。`scripts/fixtures/campus-facade-tests.py` 检查两个客户端、合成扫描 worker、私有授权、精确版本与冷恢复；`campus-contracts.py --check` 检查有限目录未漂移。它们不打开所选后端 checkout 的真实数据库、配置或浏览器，不等于真实学校或安装验收，详见[接入说明](campus-facade.md)。

SH05 扩展同一校园组合检查：决定终态后及时导入制品、显式 offer 幂等、完整只读记录与计划时段。Python 检查加入四类事项、仅日期/待澄清日期、取消/改期与过载陈旧计划全部缺口；`test:extension-ports-book` 实际显示完整标题、部分分页、来源失败和历史保留。`test:backup` 包含非空书本、有限扩展历史和精确 ICS 字节的空目录恢复、旧存档恢复退役后来的历史；独立后端标记/连接文件不变。标记文件不是实际后端数据库迁移验收。旧 IMAP 流程仍由 `test:campus` 验证。详情和失败记录见 [SH05 回执](research/world-goals/SH05-receipt.md)。

PK02 补充了可安装世界内容包测试：`tests/unit/content-packs.test.ts` 覆盖预检、WebP RIFF/VP8X 静帧校验、TOCTOU `stageId`/`archiveDigest` 绑定、依赖与候选降级拦截及已批准缓存版本切换、首次与已装并发忙守卫、异步选取异常捕获、停用/卸载先结算外出后留存墓碑与图片、启动损坏 `catalog.json` 隔离与 `failed` 包完好纪念物保留、多角色冷恢复与重装解除缺包，以及 `resolveRendererAnimationPlayback` 与共享播放解析的一致性。`pnpm test:world-pk02`（`scripts/smoke-world-pk02.mjs`）在隔离 Electron 窗口内完成候选安装审批、v1.0.0→v1.1.0 升级与已批准缓存切换、外部散步过场与纪念物渲染、卸载后 `retain-verified-media` 与 `text-only` 缺包恢复、`.lca-save` 导出/恢复，以及渲染器与 preload 产物的零 `zod` / `allowsEval` 与零 CSP 违规核验；`scripts/smoke-electron.mjs` 同步登记了扩展资源读取接口 `readExtensionAsset`。详情见 [PK02 回执](research/world-goals/PK02-receipt.md) 与 [世界包证据](research/evidence/world-pk02-20261114.json)。
