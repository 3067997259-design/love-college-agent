# V04-A 验收报告 · 让桃子先翻到下一页

- **日期**：2026-12-17 / 2026-12-18
- **对应计划**：[V04-A 执行计划](world-visual-04a-plan.md)
- **机器可读证据**：[world-visual-04a-20261217.json](evidence/world-visual-04a-20261217.json)
- **只读脱敏交接包**：[world-visual-04a-handoff/](evidence/world-visual-04a-handoff/README-OPERATOR-CARD.md)

## 一、三项独立结论

| 判定项 | 结论 | 依据与边界 |
| --- | --- | --- |
| **1. LCA 侧准备完成** | **是（通过）** | 分支 `codex/world-visual-04a` 完成 A0–A7 全批实现与提交；同一冻结 `out/` 构建通过全量单测（1851 通过，0 失败）、C01–C06、三册 Electron 对照、真实 ≥120 秒假子进程慢图（130,082 ms）、百日容量与 28 条同构建回归；只读脱敏交接包在全新空目录正反自检通过。 |
| **2. 可以邀请作者启动 V04-B** | **否（待对端补齐）** | LCA 侧入口与操作卡已就绪，但只读核查画室侧 M3.1 批次目录尚缺 `G05–G09` 实测证据及顶层 `acceptance.md` / `results.json`。补齐对端缺件并核对四项双边口径后，即可邀请作者决定启动 V04-B。 |
| **3. V04-B 已通过** | **未验** | 本轮严格停在 V04-B 启动前。真实画室调用 = **0**，真实模型/供应商调用 = **0**，日用书写入 = **0**；A 的替身与假进程证据不充当 B 结论。 |

## 二、最终提交与同构建指纹

- **工作分支**：`codex/world-visual-04a`（合并 `codex/world-book-visual-01@c65eef3` 与 `codex/world-book-growth@8a2908c`，0 冲突；冻结标签 `hackathon-2026-final@e27cf6da` 未动；原仓库与三份未提交草稿未动并已备份校验）
- **代码冻结提交**：`08bdcfb321788edf6f7c140ac4a6d4a64e916406`
  - `257d9e3` 合并两条主线
  - `371dd1c` A0：带入计划书并按原始字节冻结 RC1 四份契约与向量输入
  - `2144e51` `接口：` 定义 `lca.scene/1` 契约并扩展第三人称与服装字段
  - `dc1c2d7` A1：RC1 场景编译、严格 RFC 8259 词法与 PNG 校验、三种镜头投影
  - `15002d8` `接口：` 画册版本化分支槽位归属与本机画室来源类型
  - `e038df9` A2：双端记账内存替身、持久队列写前恢复、7 处崩溃边界与丢回执精确回放
  - `244444e` A3：`render-cli.ts` 信任边界与 Windows 假 Render 子进程故障验证
  - `db9d7d5` `接口：` 隔离操作面命令与安全投影契约
  - `a9e7315` A4：受控图书馆见闻源、溯源归档校验、备份临界区解耦与主进程联调编排
  - `b54cbf9` A5：隔离书安全操作面（色弱友好 + 透明报错）、画册迟到归属与权限边界测试
  - `d8930ae` / `bd24cd7` A6：三条离线测试命令、容量脚本、脱敏校验器与 `world-visual-04b:book` 启动入口
  - `08bdcfb` A6 缺陷修复：修复等图途中备份解冻瞬间宿主仍忙导致后台退避轮询中止的竞态
- **冻结源码指纹（`candidateFingerprint()`）**：`a4c5c4e9c7683c6c76df43f98fdaf279511b397fe4c2048ae8765815aabfc31b`
- **冻结 `out/` 摘要**：`fd74443d8a1f1de1bed6a65405d36a05fe38d9abc047687d47e98ceb339e8b80`（365 文件，139,527,137 字节；全程 28 条回归 + 3 条 V04-A 命令复用同一构建，`sameBuild=true`）
- **运行环境**：Windows · LCA `1.1.0` · Node `v24.14.0`（ABI `137`）· pnpm `11.24.0` · Electron `44.7.0` · `better-sqlite3` `13.0.3` · DSH `0.2.2-rc.1`

## 三、验证结果总览

### 1. 源码冻结门槛（单次顺序执行，全部 exit 0）
1. `pnpm typecheck`：通过
2. `pnpm lint`：通过（0 errors，0 warnings）
3. `pnpm test --maxWorkers=1`：**215 passed / 3 skipped（1851 tests passed，0 failed，12 skipped）**；跳过项为 `DOCKER_UNAVAILABLE`（pgvector）与未配置外部密钥的可选用例
4. `pnpm build`：通过（生成 365 个产物并锁定逐文件 SHA-256）

### 2. V04-A 专项命令与 C01–C06 结果
- **`pnpm test:world-visual-04a`**（15,995 ms，exit 0）：
  - 四份冻结 RC1 文件（`fixtures.json`、`scene-v1.schema.json`、`job-v1.schema.json`、`extended-vectors.json`）逐字节长度与 SHA-256 校验通过；
  - 11 个测试文件、97 个用例全部通过；**C01–C06 全部通过**，自动重试 = 0，越界外发 = 0，真实画室调用 = 0（逐例明细见 [C01-C06-REPORT.md](evidence/world-visual-04a-handoff/C01-C06-REPORT.md)）。
- **`pnpm test:world-visual-04a-book`**（exit 0，复用冻结 `out/`）：
  - **三册 Electron 对照**：Book 1（`aisle` 丢回执 → 真实 DSH 对话与可验文件工作 → 推进至 `duo` rev 4 → 途中 310 ms 导出 `.lca-save` 且零队列/密钥泄漏 → 冷重启 → 原键 `lookup` 找回并归入修订 3 历史迟到槽位）、Book 2（早到成为当前候选并选入，再推进至 `duo`）、Book 3（总开关关闭，0 次画室调用）归一化后的对话、工作产物 SHA-256 与观察记录 **100% 一致**；
  - **一次性 `duo` 丢执演练**：截断回执后自动解除勾选并暂停新单，写入 `after-duo`（rev 5，不下单）后冷重启，原键找回并归入历史修订 4；
  - **权限隔离**：普通书与迷你窗均无 `visualAtelier` 投影，且所有 `developer.visual04a.*` 指令均返回 `permission-denied`；模型上下文零配置与零路径泄漏；
  - **真实墙钟 ≥120 秒假子进程慢图**：配置 `realDelayMs=122000`，发出到受理 **491 ms**，总墙钟 **130,082 ms**，途中完成 **2 轮真实 DSH 对话**、**267 ms 导出 `.lca-save`** 与槽位推进，后台指数退避仅轮询 **17 次**（零忙轮询），交付后自动归入 `historical-late`（`event-advanced`，rev 3），rev 4 未被覆盖。
- **`pnpm test:world-visual-04a-handoff`**（exit 0）：
  - 原目录及复制到全新空白目录后执行独立 `node verify-handoff.mjs --dir .` 均通过；删文件、改 1 字节、伪造 V04-B 通过、注入 Windows 路径与 Bearer 令牌四类负例全部被拒。
- **`pnpm world-visual-04b:book -- --run rehearsal-01 --mode mock --check-only`**（exit 0）：
  - 复用同一冻结 `out/`，数据落入隔离根 `wv04b-rehearsal-01`，拒绝日用路径，总开关默认关闭。

### 3. 容量、百日开销与长程表现
- **RC1 队列 100 天离线 + 5 次重复冷重启**（`scripts/world-visual-04a-capacity.mjs`）：
  - 补画次数 = **0**；冷启动中位数 **1,819 ms** / P95 **1,976 ms**；画册翻页中位数 **177 ms** / P95 **236 ms**；
  - 队列日志 `33,183 B`（18 行，软上限 `24 MiB / 80,000 行`，低于 `facts.ts` `32 MiB / 100,000 行` 硬上限，已在单测中验证到软上限时停新单且仍允许未决单收尾）；冻结正文 `1,469 B`（上限 256 份 / 32 MiB）；归档 `.lca-save` `17,546 B`。
- **同构建百日三组对照**（`node scripts/world-visual-cost.mjs`，复用冻结 `out/`）：
  - `plain`（0 图）：启动中位数 `2,501.0 ms`，存档 `207,113 B`，恢复 `6,186.3 ms`，模型尝试 `0`；
  - `same`（100 张复用 1 图）：启动中位数 `2,625.1 ms`，翻页中位数 `41.8 ms` / P95 `69.8 ms`，存档 `557,357 B`，恢复 `6,407.6 ms`，模型尝试 `0`；
  - `distinct`（100 张不同图，32.6 MiB）：启动中位数 `2,589.8 ms`，翻页中位数 `42.7 ms` / P95 `75.5 ms`，存档 `32,905,563 B`，恢复 `7,080.2 ms`，模型尝试 `0`。

### 4. 同构建离线回归与未验证事项（如实分列）
- **通过（28 条，全部复用冻结 `out/`，`sameBuild=true`）**：`summary.test.mjs`、`world-scene-continuity --check-05`、`smoke-electron`、`smoke-world-visual-01..04`、`smoke-world-book-authority`（第 16 批）、`smoke-world-book-writer`（第 15 批）、`smoke-world-book-together`（第 14 批）、`smoke-campus`、`probe-electron questions`、`smoke-questions`、`smoke-notifications`、`test:campus-protocol`（5/5）、`test:continuity:world`、`world-visual-cost`、`smoke-backup`、`test:artifact-providers`、`smoke-artifact-providers`、`smoke-model-routing`、`smoke-documents`、`smoke-history`、`smoke-recontinue`、`smoke-memory`、`smoke-minecraft`、`test:dsh-bridge`、`test:dsh-family`。
- **未验项（不挪用旧结果）**：
  1. `smoke-world-book-working.mjs`：执行时刻为 `00:20 UTC+8`，超出脚本要求的 `08:00–21:00 UTC+8` 实际出行窗口。
  2. `smoke-world-im04.mjs`：执行时刻为 `00:25 UTC+8`（零点至 04:00 逻辑日夜间窗，脚本未冻结昼间时钟）；对应 `world-scenes-service.test.ts`（51/51）与 `world-scenes-history.test.ts` 已在全量单测通过。
  3. `campus-contracts.py`、`campus-facade-tests.py`、`test:campus-facade`：需提供外部 Student Hub 源码路径（`LCA_TEST_STUDENT_HUB_ROOT`），本轮未越界指向外部仓库；独立于外部仓库的 `test:campus-protocol`（5/5）与 `smoke-campus` 已通过。
  4. Docker / pgvector 集成测试（`DOCKER_UNAVAILABLE`）。
  5. 真实画室 M3.1 实例联调（V04-B）、真实模型与外部供应商服务、安装包安装/升级与长期日用体验。

## 四、本轮实际发现并修复的缺陷（保留原失败现场）

- **缺陷**：在 `run-final` 首次真实 ≥120 秒假子进程慢图测试中，等图第 42 秒执行 `.lca-save` 备份导出后，后续自动轮询停止，导致慢图超时未领取。
- **根因**：`backup.freeze()` 的解冻回调在 `backup.isBusy()` 清零之前同步调用 `visual04a.resumeAfterBackup()`，而 `rc1-queue.ts` 的 `schedulePoll()` 检查 `options.blocked()`（包含 `backup.isBusy()`）直接提前返回，丢掉了退避定时器。
- **修复与复测**：在 `08bdcfb` 中让 `schedulePoll()` 在宿主短暂忙碌时延迟重挂退避定时器，并在 `backup.changed` 补充恢复调用；在 `tests/unit/visual-rc1-queue.test.ts` 新增最小复现单测；保留 `test-results/visual-04a/run-final/` 原始失败记录，新开 `run-02` 重走完整冻结门槛与真实 130 秒慢图验证通过。

## 五、对端待补与复跑方式

- **画室侧待补**：补齐 M3.1 `G05–G09` 证据、顶层 `acceptance.md` / `results.json` 及支持 `lca.scene/1` 的纯本机发布工作流与 `demo` 映射说明（详见 [G01-G08-DIFF.md](evidence/world-visual-04a-handoff/G01-G08-DIFF.md)）。
- **LCA 侧一键复跑**：
  ```powershell
  pnpm test:world-visual-04a
  pnpm test:world-visual-04a-book
  pnpm test:world-visual-04a-handoff
  pnpm world-visual-04b:book -- --run rehearsal-01 --mode mock --check-only
  ```
