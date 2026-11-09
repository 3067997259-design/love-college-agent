# EX04：事件节奏门与受限原文

状态：本批完成，2026-11-10，提交 `SELF`。仓库 LCA，分支 `codex/world-extensions`，worktree `D:\lca-workspace\worktrees\lca-world-extensions`。base 为 `f0fce326dbdc0ede19d8b12e9b862d5c600e9a84`；前置 EX03 `b884a6210bfd320ddf1b0db9ac601825b2eb3d60`、EX04-I1 `0dbbe9cbf193b0ab7db659fc0f4d7e23febb8a53`、EX04-I2 `e37eec67bb2588004010851e908b7cab2aa5c267`。工程 review 由执行模型自审，独立审阅留空；本批没有改 shared 合同。

## 实际交付

文件指纹和证据入口见 [EX04 evidence](../evidence/world-ex04-20261110.json)。

- `src/main/extensions/ledger.ts`、`ports.ts`：有界 append-only 账本、事件版本 / 去重 / TTL / 合批、待投递与未知结果、短期显示 token、有限原文 grant、当前隐私路由、成功输入资格、来源退役和重新继续撤销。账本写后 fsync，不保存正文或可执行租约；损坏 / 截断 / 外部修改关闭这些通道并保留文件。旧事件确认不能确认新版本；已结束但没有确认的批次保留 unknown，其他新事件仍可继续。
- `src/main/dsh/host.ts`、`execution.ts`、`extension-package.ts`、`src/main/index.ts`：实际能力授予、主进程绑定与私有请求、事件沿 DSH 进入现有回合和额度检查，成功模型响应后追加输入回执。第三方仅获 external-observation，不能自封 local-rule / work-receipt。来源退役、切换代次和重新继续会取消在途资格。
- `dsh/lca-bridge/input-gate.js`、`index.js`、`family.js`、`provenance.js`、`v2-service.js`：输入逐次收据，拦截无授权 Agent followup / steer / inject；会话家族回执的真实来源与当前可用资格分开检查。省略正文的完成通知只保留退役标记，不能借通知标题携入新内容。合法子代理、嵌套、冷恢复、来源退役继续走既有家族安全层。上游 DSH 运行包未修改。
- `src/main/extensions/tools.ts`、`src/main/model/task-ports.ts`：工具只列元数据或请求本回合的有限提取，既有无工具 JSON 任务端点处理原文；独立隐私失败停止。原文不作为普通工具值回传，返回有界摘要与事实；切换跟随后需要新的 grant。原文输入及派生输出不自动成为经历记忆。用户主动请求与自主事件的安静时段策略分开。
- bridge / preload、`ExtensionUpdates.tsx`、日程页：token 按实际 book 主 frame 个别投影，小窗 / 诊断不可读原文。卡片至少半幅进入可见页面才报告 presented；排队不等于呈现。已有快照标“已有记录”。用户点击后原文只返回当前书页，来源退役撤下当前显示及读取动作。
- 新增 `test:extension-ports`、`test:extension-ports-book`，双包 fixture 和单测；使用说明、隐私边界、测试索引同步。

## 验证

日志位于 `test-results/world-goals/EX04/`。下列最终命令 / 增量检查退出码均为 0：

| 检查 | 结果与文件 |
| --- | --- |
| `pnpm typecheck` | node / web 通过，`typecheck-source-final.txt` |
| `pnpm lint` 与最后变更文件 ESLint | 全仓通过 `lint-accepted.txt`；最终 queue / 可见状态 / fixture 增量通过 `final-delta-lint.txt` |
| 13 文件定向 Vitest | 140 项通过，`regression-final.txt`；最后队列修订的 16 项复验通过 `queue-accepted.txt` |
| `pnpm test:extension-ports` | 11 项生产 main / 实际 DSH / Cordis / 两个通用包检查，`runtime-queue-final.txt`；11 次本机脚本模型请求 |
| `pnpm test:extension-ports-book` | 完成构建及 5 项实际 Electron 书页检查，`book-visibility-final.txt` |
| `pnpm test:dsh-family` | 15 个场景全部通过，`family-final.txt`；285 次本机脚本模型请求 |
| `dsh-bridge-check.mjs reference allowance recontinue handoff state-foreground` | 5 场景全部通过，`core-final.txt`；11 次本机脚本模型请求，额度拒绝为 0 请求 |
| Markdown 本地链接、`git diff --check` | 提交前检查结果见 `links.json` / `diff-check.txt` |

最终运行时目录：`D:\.lca-cache\tmp\lca-extension-ports-runtime-DwQPos`。证据包括安静模式 urgent 不唤醒、退出安静但仍熄灯时继续暂缓、两个包均通过生产 DSH 投递与成功输入确认、用户读原文不触发模型、安静模式下主动请求仍走独立隐私、隐私 401 不回退、新路由需新读取、三个直接注入路径被拒绝、来源退役与重启旧代次失效。没有按两个合成包 ID 写核心特例。

最终书页证据：`test-results/extension-ports-ui-61fb1acc-a678-47f1-996b-41bf147ef68c/`，执行模型查看了 `presented.png`；前一轮同布局的 `original.png` 也已实际查看。两个包经真实书页安装 / 启用，未打开日程时 bookStatus 保持 queued；打开后才 presented。用户原文可见而快照 / 账本无正文，退休来源后显示撤下。这里的安装是 DSH 扩展包安装，**不是 Windows 应用安装或升级**。

家族回归证据：`D:\.lca-cache\tmp\lca-family-probe-LFkqSd`，涵盖 spawn / fork / team、信任撤销 / 拒绝、父回合空闲、迟到、摘要、跨项目、嵌套、损坏恢复与核心插件管理保护。

## 失败保留与自审修订

1. 最初类型检查发现工具返回值的 JSON 类型、input-gate 声明和 UUID 默认参数推导问题。EX04-I2 回执曾误记该次工作树检查为通过，已经在独立提交 `f0fce32` 明确更正；失败文件均保留。EX04 最终 node / web 检查通过，不把接口提交当运行时证据。
2. 双包首次 runner 缺少临时输出中的 jszip 定位；第二轮断言误把所有核心 bundle 也要求为本次 v2 激活状态。保留 `runtime-initial.txt`、`runtime-deps-fix.txt` 及对应失败目录，修正为精确依赖定位和两个目标包。最终使用真实主进程 / DSH 消费路径。
3. 输入 gate 首次拒绝 DSH 的“已转述，省略结尾正文”通知，15 场景中的多数家族场景失败。保留 `family-input-gate.txt`、`family-retired-receipt-fix.txt`、`family-input-diagnostic.txt`。增加已记录终止事实的通知收据，并区分真实 transport 来源与原文资格；空正文通知仍退役。针对性 3 场景及最终 15 场景均通过，没有放宽无授权直接注入。
4. 全仓 lint 首轮发现 fixture 的 prefer-const 与未用参数，保留 `lint-final.txt`。最后队列负例一度放在已经重开同一日志的测试段，触发了实际的文件改动保护，保留 `queue-final.txt`；改到重启之前核验旧 unknown 不重放 / 新事件可投递，`queue-accepted.txt` 通过。
5. 自审补上原文 / 事件版本竞争、源 ID / version 哈希冲突、路由相同但模型已更换的迟到结果拒绝、损坏日志局部关闭、IPC client 绑定与窗口可见状态。书页按钮和分隔线沿用现有日程样式。

## 决定、限制与回退

本批以受限提取作为模型消费原文的最小路径；每次最多前 24,000 UTF-16 单元，显示截断，不自动读取剩余片段。输入回执 SHA-256 指源片段，不能冒充脱敏后完整模型请求摘要。外部来源与提取输出固定不自动入经历记忆；用户查看、模型成功输入和记忆资格分开。

持久账本上限 32 MiB，容量耗尽停止写入，不自动清理历史；损坏时通道 unavailable，旧文件保留待人工诊断。当前重启证据只覆盖同一数据根，配置 / 代码 / 独立账本尚未加入 `.lca-save` allowlist；扩展私人存档的非空恢复仍需后续实现 / 组合验收，不能以本批替代。新的决定、日程与服务写入尚未启用，交给 EX05。

共享 DSH / Cordis 仍是批准运行的可信代码，不是任意 JavaScript 的进程沙箱。没有运行真实模型、邮箱、学校扫描、付费生成或真实外部服务；没有 Windows 应用安装 / 发布、第二机或长期日用证据。285 / 11 / 11 等请求数仅统计各最终合成检查，不冒充包含全部诊断复跑的总成本。

回退先停用 v2 包并重启，保留事实账本，然后新增 revert；不重放旧批准、原文 grant 或 outcome_unknown 的输入。若回退至没有 v2 预检的桥，沿用 EX03 的 profile 预处理要求。下一批 EX05 从本提交继续：版本化决定、日程与番茄关联，随后完成通用桥阶段组合 review。

## 审阅
