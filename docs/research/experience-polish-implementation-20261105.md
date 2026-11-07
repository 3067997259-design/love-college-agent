# 体验与灵魂升级：实施记录与验证

- 日期：2026-11-05
- 分支：`codex/experience-polish`（基于 `codex/continuous-work-p0` 基线 `6a86e1b`）
- 范围：按[总纲](experience-polish-master-plan-20261105.md)顺序执行[01 人设与 Prompt](experience-polish-01-persona-and-prompt-20261105.md)、[02 世界泡与日记](experience-polish-02-world-and-diary-20261105.md)、[03 子代理分镜](experience-polish-03-subagent-strip-20261105.md)、[04 界面与设置](experience-polish-04-ui-and-settings-20261105.md)。本次**未提交**，留给维护者审阅。

## 1. 实际改动

### 人设与上下文（文档 01）

- [taozi.zh.json](../../src/main/characters/taozi.zh.json)：按原创卡 ReLU 的内核重写（沉默作为容器、矛盾共存、苦甜交织的无常觉知、冷幽默、锋利边界），恢复“浅层寒暄留白、深度对话全情投入”；明确不点名房间道具、不报备起止钟点、不清点物品、不重复已说过的日常。`brief` 同步压缩，仍满足 400 字上限。
- [index.ts](../../src/main/index.ts)：角色卡以自然散文进入系统层（删掉 `JSON.stringify({ characterCard… })` 包装），用户档案居中，执行准则后置并声明优先级；尾置提醒改为语气锚点（深度全情、不复读、不点道具）。
- 维护者审阅后又改了几处（裁定见[文档 01](experience-polish-01-persona-and-prompt-20261105.md) 2.1 节）：用户是谁改由“关于你”档案自己写，卡里一律称“对方”；写明成年；被问是不是 AI 照实说是；边界改为冷静拒绝或退开，不再“锋利”；尾置提醒去掉具体性格，导入的角色也能用。
- [policy.json](../../src/main/harness/policy.json)：删掉“你是这个桌面应用中的个人 Agent”的破功开场，保留全部事实、隐私、来源、时间与虚构边界。
- [state.js](../../dsh/lca-bridge/state.js)：门牌/工作交接协议文案收敛错别字并去掉重复法条；保留全部安全门（只依据当前意图、旧凭据失效、worker 不接协议、chat→work 不重复切换）。
- [life/reference.ts](../../src/main/life/reference.ts)：`worldFactsNote` 增加“仅作背景感知、不主动报备钟点与数量、已提过的不重复”。

### 世界泡与日记（文档 02）

- 外出地点从海岸/秋千扩到旧书店、咖啡馆、天台、便利店（[shared/state.ts](../../src/shared/state.ts)、[life/schema.ts](../../src/main/life/schema.ts)、[controller.ts](../../src/main/bridge/controller.ts)）；没有专用外景的地方左页回退到空房间加亲笔纸条；只有海边/秋千带回贝壳或叶子，`item` 可为 `null`。自动散步的时长按日期在 30–59 分钟浮动，离线补算仍是固定的整小时；离线/显式提议行为不变。
- 新增 [life/tools.ts](../../src/main/life/tools.ts)：`life_outing`（提议、出发、提前回来）与 `life_schedule`（今日作息），注册到 `life-work` 内置插件；她能在对话里真正改变自己的日程，不需要用户在面板上遥控。
- [DiaryBook.tsx](../../src/renderer/src/book/sheets/DiaryBook.tsx)：删掉“主观日记”印章、副标题改为“她留在夜里的私人字迹”，旧记录首行的“主观日记”自动隐藏；日记页不再显示 ZIP 密码与打开文件夹按钮（设置里的用户独占查阅保留）。
- [diary/prompts.json](../../src/main/diary/prompts.json)：改成睡前私人手记的口吻，支持 `shy`；[diary/service.ts](../../src/main/diary/service.ts) 在 `shy: true` 时把解锁时间放到 18 小时后，手动“请她补写”立即解锁。
- [ScheduleSheet.tsx](../../src/renderer/src/book/sheets/ScheduleSheet.tsx)：删掉“几点看书没做成”的打卡表与四个遥控外出按钮，只留一句自然近况（在书房／在哪儿、几点回／今天去过哪）和“叫她回书房”。

### 子代理分镜（文档 03）

- 新增 [SubagentStrip.tsx](../../src/renderer/src/book/team/SubagentStrip.tsx) 与 [subagent-strip.css](../../src/renderer/src/book/team/subagent-strip.css)：左页底部最多三格手账特写，局部取景来自 `room-day.webp`（书架、桌面、阳光地毯、窗边），Q 版小桃子只露上半身、高脚凳被画框裁掉；同工位合并 `×N`，已结束/空闲汇总成纸签；点任意一格打开协作面板。
- [LeftPage.tsx](../../src/renderer/src/book/LeftPage.tsx)：有帮手时不再自动拉远，默认保留近景；切到整房远景时隐藏分镜条；“看看房间/回到桌前”仍手动可用。
- [CollaborationPanel.tsx](../../src/renderer/src/book/CollaborationPanel.tsx)：没有帮手、任务或页签时把“协作”收成页角小点（aria 名仍为“协作”，面板结构不变）。

### 界面、新手流与设置（文档 04）

- [RightPage.tsx](../../src/renderer/src/book/RightPage.tsx)：顶栏死文字换成可点的「开启专注」（25 分钟 × 1/2/4，沿用既有草案确认流程）；删除输入框内重复的插件拼图；「滤芯」改为「隐私保护中」；第三方原文提示改成人话。
- [LeftPage.tsx](../../src/renderer/src/book/LeftPage.tsx)：三态门牌改成单开关「常伴 / 安静陪着」。
- [Starters.tsx](../../src/renderer/src/book/Starters.tsx)、[cards.tsx](../../src/renderer/src/book/cards.tsx)、[ContinuousWorks.tsx](../../src/renderer/src/book/ContinuousWorks.tsx)+[work.css](../../src/renderer/src/book/work.css)：去掉测试味开场与黑话，工作卡卡片化。
- [MemoryControls.tsx](../../src/renderer/src/tools/MemoryControls.tsx)、[MemorySettingsControls.tsx](../../src/renderer/src/tools/MemorySettingsControls.tsx)、[LifeControls.tsx](../../src/renderer/src/tools/LifeControls.tsx)、[UserSettings.tsx](../../src/renderer/src/tools/UserSettings.tsx)、[tools.css](../../src/renderer/src/tools/tools.css)：主视图只留“她记得的事”和状态；维护操作、向量/镜像、生活明细收进视觉弱化的折叠区（为兼容现有自动化，`details` 默认展开）；「让她休息」→「让她睡会儿」，「我已经有一本书了」→「导入并恢复存档…」。
- [OnboardingPage.tsx](../../src/renderer/src/onboarding/OnboardingPage.tsx)、[onboarding.zh.json](../../src/renderer/src/voice/onboarding.zh.json)：模型步骤默认展开填写卡片，初见台词不再像日式客服。
- 相应脚本按新界面更新：`smoke-state-routing.mjs`（门牌改为 dispatch + 状态断言）、`smoke-sleep.mjs`（按钮改名）、`team-room-preview.mjs`（先手动打开整房远景）。新增 `scripts/smoke-real-spend.mjs` 作为有界真实花费验收入口。

## 2. 验证

| 检查 | 结果 |
| --- | --- |
| `npx tsc --noEmit -p tsconfig.node.json` / `tsconfig.web.json` | 通过（无输出） |
| `npx eslint .` | exit 0 |
| `npx vitest run` | 145 个文件通过、2 个跳过；1014 项通过、8 项跳过（跳过的是真实 PostgreSQL 集成，与本次无关） |
| `pnpm build` | 通过（electron-vite） |
| `smoke-state-routing.mjs` | 通过（文本状态交接、手动门牌、过期拒绝、重启不重放、时钟工具往返；6 次本地合成请求） |
| `smoke-pomodoro.mjs` | 通过（计划、SQLite 截止、重启、双窗口、迷你窗等） |
| `smoke-onboarding.mjs` | 通过（表单、重启预填、完成、重置、已经有一本书的导入恢复、合成上下文分层） |
| `smoke-settings.mjs` / `smoke-memory.mjs` / `smoke-collaboration.mjs` | 通过（读取、原生拒绝、记忆审阅与压缩、协作家族与重启） |
| `node scripts/smoke-package.mjs --unpacked-only`（`LCA_TEST_DATA_ROOT=D:\.lca-test-data`） | 通过：哈希与 asar 清单、原生 SQLite、`sqlite/journal/pomodoro/backup/memory/life/documents/questions/dsh-spike` 探针、界面重启、`smoke-history`，以及 `model-routing` 起 34 个产品场景（含 `plugins`、`room`、`settings`、`collaboration`、`v12-recovery`）。报告 `test-results/package-unpacked-report.json`；未安装。 |
| `smoke-room.mjs` / `smoke-sleep.mjs` / `smoke-life-work.mjs` | 通过（`LCA_TEST_DATA_ROOT=D:\.lca-test-data`）。第一次用默认工作区路径运行时，这三个脚本的私人存档导出返回 `internal`；把测试数据根换到短路径后全部通过。根因是工作区路径 `C:\Users\…\.codex\worktrees\lca-continuous-work-p0\love, college&agent` 本已很长，开发者档案再嵌套 `developer/<scene>/` 并把 SQLite 备份写进 `.backup-staging/<uuid>/`，超过 Windows 260 字符；属 [continuity.12 已知限制](../CHANGELOG.md)（数据目录过长时探针失败），与本次改动无关，默认用户目录约 130 字符不受影响。 |

新增或扩展的单元测试：`tests/unit/life-tools.test.ts`（自定义去向、提前回来、拒绝重复外出、作息工具）、`tests/unit/diary.test.ts`（折页一晚后解锁、手动补写立即解锁）、`tests/unit/life-reference.test.ts` 等既有断言全部保留。

## 3. 真实模型与花费额度验收

使用本机 profile `%APPDATA%/love-college-agent/connections/providers.json`（chat = `gemini-4-argon`；background/privacy 跟随主模型；work 独立）。只读配置，未在报告中输出任何密钥或原文。

1. **零请求就绪核对**（`scripts/probe-live-readiness.mjs`）：`chat/background/privacy/gifts` 已配置，启动后 **0 次模型请求**。
2. **有界花费验收**（`scripts/smoke-real-spend.mjs`）：临时隔离档案、真实产品路径发送 1 轮聊天；`modelAttempts=1`、`modelSuccesses=1`、`reservedUnits=16000`、报告 token 16,229、账本 `totalReservedUnits=16000`、`autonomousReservedUnits=0`，回复未泄漏控制协议。
3. **人设深度复测**（一次性临时脚本，已删除）：同一配置再发 1 轮深层话题（“做很多事没有意义”），回复 658 字，按新卡完整展开（无常/苦甜、不点名房间道具、不报备树叶数量），并正确使用当前时间；本轮 `reservedUnits=16000`、报告 token 16,696。原文只在本机临时档案，已删除，不进入仓库。

合计：**2 次真实模型尝试，32,000 预留单位，报告 token 32,925**；只用了 chat 槽位（gemini-4-argon），未触发 background/privacy/work 槽位；未使用真实邮件、向量、礼物或校园服务。

## 4. 打包

- 命令：`LCA_PACKAGE_VERSION=1.2.0-experience.1 node scripts/package-win.mjs --reuse-prepared-runtime`（复用已准备的 `dsh/runtime`，其余按仓库脚本；`electron-builder` 使用本机已有缓存，未下载浏览器或额外工具）。
- 产物：`release/Love-College-Agent-1.2.0-experience.1-Setup.exe`，315,492,345 字节，SHA-256 `256a0f647b1ebbeb24539408d232f836463069c83515680d994398451e5f7fef`；`app.asar` SHA-256 `d5eb881432029ea4b55c1f9effb6f67bd607344ca4746905dc19cb91519172e9`。回执见 `release/build-receipt.json`（`sourceRevision` 为基线 `6a86e1b`，`trackedDirty: true`，表示工作区有未提交改动）。
- 包内验收：`node scripts/smoke-package.mjs --unpacked-only`（`LCA_TEST_DATA_ROOT` 指向短路径）通过哈希、asar 文件清单、原生 SQLite 和包内 EXE 场景；**未安装、未覆盖已有安装、未发布**。
- 磁盘：开始时工作区所在 C: 仅剩约 0.2 GiB；维护者清理后约 2.7 GiB，打包前约 3.5 GiB，构建与安装器生成完成后约 2.3 GiB，未触发“容量不足”。此前一次包内矩阵在 `smoke-history` 的私人存档导出失败，是同一 260 字符长路径问题；改用 `D:\.lca-test-data` 后通过。

## 5. 未做与边界

- 世界泡只做了止血和主动权归还，没有重做“每日自主小念头/生活片段生成”；`empty.png + 手写便签` 的多样化去向已可用，但日程页之外的长期生活叙事仍待下一轮。
- `Mirror` 工具未加入：当前没有换装/换场景的可塑性，截图只会重复同一张立绘，因此按讨论留到世界泡重做后再考虑。
- 默认闭合的“高级”折叠区为了兼容现有自动化保持 `open`；彻底收起需要同步改多个 smoke 脚本，另行决定。
- 本机工作区的深层路径加上开发者档案嵌套会让私人存档的 SQLite 临时备份超过 Windows 260 字符，测试需把 `LCA_TEST_DATA_ROOT` 指到短路径；这是既有的长路径限制，默认用户目录约 130 字符不受影响。
- 本次未提交、未发布、未安装；真实模型验收只覆盖 2 次有界聊天，不代表长期日用。

## 6. 维护者审阅后的改动（2026-11-05）

审阅时在同一分支上又改了几处，随后分组提交：

- 测试数据目录：Windows 上 `LCA_TEST_DATA_ROOT` 未设置时，合成 profile 默认放到盘根 `<盘符>\.lca-cache\data`。上一节的路径问题不再需要手动指定短路径。
- 门牌：专注中把牌子翻回常伴，原实现会直接提前结束这一段；现在先弹一句确认，点别处、按 Esc 或“继续专注”都不改变计时。
- “关于你”：用户是什么样的人改由用户自己写，入口在新手流程（可跳过）和设置「称呼与关于你」。角色卡不再描述用户，一律称“对方”。
- 人设：写明成年；被问是不是 AI 照实说是；边界只冷静拒绝或退开；尾置提醒不写具体性格。裁定见[文档 01](experience-polish-01-persona-and-prompt-20261105.md) 2.1 节。
- 日记折页：维护者决定保留现有实现。只有她自己动笔时偶尔折页，最多晚 18 小时；手动请她补写的立即可读。计划里的「请她现在翻开」按钮和“聊天中答应后再打开”没有做。
- 验证：类型检查、lint、构建与 1017 项单元测试通过（8 项跳过）；`test:pomodoro`、`test:onboarding`（含仅后端）通过；`test:room`、`test:sleep`、`test:life-work`、`test:history` 在新的默认测试目录下通过。第 2–4 节的包内验收、真实模型请求和安装器都在这些改动之前，不覆盖它们。

## 7. 维护者实测：卡顿根因与修复（2026-11-05）

维护者反馈“巨卡”：启动、最小化恢复白屏，窗口缩放卡顿，设置页滚动不利索。用真实 profile 的副本（不改日用数据）复测，现象可稳定复现，且属于既有连续性代码的问题，不来自本轮界面改动。

### 复测与定位

| 指标（修复前） | 数值 |
| --- | --- |
| 启动到窗口可见 | 42–72 秒（同一份档案；全新档案约 1.7 秒） |
| 主进程事件循环延迟（`setImmediate`） | 2.4–7.4 秒 |
| 主进程 CPU | 约 262% |
| `getSnapshot` IPC | 2.5–5.3 秒 |
| `dispatch`（如熄灯） | 5–10 秒 |
| 窗口缩放后 rAF 帧间隔 | 约 1006 毫秒/帧 |
| 最小化恢复首帧后间隔 | 约 1016 毫秒 |
| 渲染进程空闲帧 | 60fps（p50 6.1 毫秒），说明不是绘图问题 |

主进程 CPU profile（Node inspector）显示 96% 的样本落在 `store.history()` 的 `structuredClone` 调用链：`publish()` 每秒和每次交互都重建各服务视图，而 `memory.sessionView()`、`gifts.view()`（`giftSources` → `sources` → `visible`）、`quill`、`photos` 等都会读取 `store.history()`；该函数每次都 `structuredClone` 全部经历，内部又克隆当天记录，档案越大越慢。

### 修复

`journal.records()` 与 `store.history()` 改为维护一份冻结的只读视图，只在 `append` / `rotate` 后失效；调用方本来就只读（没有写回或就地修改）。共 12 行改动，[file.ts](../../src/main/journal/file.ts)、[session.ts](../../src/main/store/session.ts)。

### 修复后（同一份档案副本，开发者构建）

| 指标 | 修复后 |
| --- | --- |
| 启动到窗口可见 | 1.9–2.0 秒 |
| 主进程事件循环延迟 / CPU | 0.1–0.3 毫秒 / 5.5% |
| `getSnapshot` / `dispatch` | 0.7–1.2 毫秒 / 25–37 毫秒 |
| 打开设置页 | 218 毫秒（此前 18.4 秒） |
| 设置页滚动帧间隔 | p50 6.1 毫秒 |
| 缩放的帧间隔 / 恢复 | p50 6.1 毫秒、最大 24 毫秒 / 首帧 3.5 毫秒、最大间隔 11.7 毫秒 |
| 安装版启动（`1.2.0-experience.2`） | 窗口 2.01 秒 |

安装器：`Love-College-Agent-1.2.0-experience.2-Setup.exe`，315,493,770 字节，SHA-256 `66951cf763ce66a79c661a5d2d71a6c653bd6794f0042f95b6d290925b37fc45`，asar `29999e71333a1ceb872ff1f291bff2d2ecb799c9c16ac3dadefc9755bbc04c03`，源码 `941ee93`（干净工作区）；已覆盖安装本机默认目录。类型、lint、1017 项单测在修复后重跑通过。未发布。

## 8. 维护者实测：笔记预算卡住日记（2026-11-05）

维护者看到日记页显示“本日的运行预算已到上限”，并问在哪里加预算。查明：

- 真实档案的模型日 `2026-11-05` 从 04:00 起，约 71 秒一次、每次约 6.2k 单位的**自主**后台请求连续 15 次（04:00–04:16），把默认自主日额度 100,000 用到 94,486；下一次准入触发 `budget-exceeded`，此后日记的自动/手动写入都失败。当天日志前后有 32 条 `memory/operation`，对应日切后的记忆整理与日记补写。
- 旧实现只有展位模式能改预算；普通用户没有任何入口，默认额度又不足以覆盖一次日切维护，于是日记在当天剩余时间全部不可写。
- 修复分两层：
  1. **准入只约束自发行为**：只有她自发的后台调用进入自主额度并按用途分项（记忆 50%、日记 20%、邮件/书桌/其他各 10%；书桌和邮件的份额后来在第 9 节调整）；用户发的消息、点「请她补写」、主动要求整理记忆与连接测试都是 `work` 记录，只记用量、不会被自主额度拒绝；展位操作者设置的总量封顶仍约束所有回合。「请她补写」也不再受自动重试每天 3 次的限制（自动重试仍受限制）。
  2. **额度可改且够用**：默认值改为总日 800,000 / 自主日 300,000；普通用户可在「设置 → 用量与实验 → 运行资源」修改并保存，界面显示自主分项的实际用量与分项上限。仍保留账本只追加、失败不退款、坏账本关闭请求等约束。

实测：真实档案 04:00 后自主已用 94,486，新默认 300,000 下重试可再次准入；`tests/unit/resources.test.ts`、`tests/unit/diary.test.ts`、`tests/unit/task-model-ports.test.ts` 与完整 1017 项单测通过；`smoke-resources` 按新策略（普通模式可配置、个人回合不被自主预算挡住、坏账本仍关闭请求）更新并通过。

安装验证：`1.2.0-experience.5`（安装器 315,495,048 字节，SHA-256 `b3dd8cd6ab3aab2066a5b4dbbd36bfd6906be9d7b54a114642f73db1cc5e2be9`，asar `f0d971443cb54b3e35e8d1786503cabaa6080ed0e3f28cf128259b6c255c5761`，源码 `a248de6`；打包时仅待提交的两份文档是脏的，`trackedDirty: true`，应用源码与产物按 `a248de6` 核对）覆盖安装，启动窗口 1.66 秒；安装版 `smoke-resources` 通过。真实档案里尚未带用途标签的旧账本 94,486 单位会暂时显示在“其他”，但分项准入只统计带标签的新记录，不会因此卡住她；模型日 04:00 后按新分类自然恢复。

后续重构方向（未做）：把分项比例做成可调的独立上限，并让界面能回答“今天哪类后台活动花了多少、为什么停了”；日切维护类调用可考虑单独计量，不再与日记共用叙事。

## 9. 维护者反馈：日程页、设置页与界面文风（2026-11-05）

维护者看了日程页和设置页的截图，认为日程页“哪个设计都不对”，设置页风格不统一、文本框和文字排版难看，界面里还有很多“不会……也不会……”这类 AI 文风。按以下原则改：书页上的操作只留用户自己的事，替她做事的按钮去掉，改由对话里请她用工具做。

### 日程页与番茄钟

- 排专注不再在书页上做。[ScheduleSheet.tsx](../../src/renderer/src/book/sheets/ScheduleSheet.tsx) 去掉了番茄钟表单，[RightPage.tsx](../../src/renderer/src/book/RightPage.tsx) 顶栏去掉了第 6 节之前加的「开启专注」三档按钮。她本来就有番茄钟工具（`plan_pomodoros` 等，[pomodoro/tools.ts](../../src/main/pomodoro/tools.ts)）：用户说想专注，她排一份草案，用户在对话里的计划卡上点「就这么排」，再从顶栏「开始专注」。顶栏在有草案待确认时显示“计划等你确认”，其余时候留空。
- 日程页只用来看：标题行是日期（用户手动设了“今天工作／休息”时附在后面），下面是「专注」（只读，空时提示“想专注时跟她说，她来排”）、「她今天」、「接下来」。
- 去掉「叫她回书房」和邮箱区（扫描按钮、状态、提示）。出门、回来、看邮件都在对话里跟她说，她用自己的工具去做。导出 `.ics`／Markdown 仍是用户在书页上做的事（校园插件约定），按钮改名「导出成日历文件」，放在「接下来」的列表下面，没有确认过的事时不出现。
- 「她今天」那一栏原先套用了三列网格，第一列只有 64px，整句近况被挤成一个字宽，改成单列。
- 冒烟脚本改走真实路径：`smoke-pomodoro` 用同一条 `pomodoro.plan` 命令建草案（与她的工具同一入口），再点计划卡和顶栏；`smoke-campus`、`smoke-documents`、`smoke-memory` 的扫描改为直接发 `mail.scan` 命令。

### 设置页

- 填写项统一成一种样子，和模型卡片相同：小字标签在上，下面一条整行下划线；多行文字是一块浅纸；勾选项框和文字对齐。原先标签和圆角框挤在同一行、宽窄不一（[tools.css](../../src/renderer/src/tools/tools.css)）。
- 结构：插件中心和新手指引改成与折叠组同级的一行（标题、一句说明、右侧按钮），不再是两块颜色不同的提示框；急件提醒收进自己的组；旧心流记录只剩一层折叠，没有记录时不出现。组里只放一个控件时不再重复组名做小标题。
- 维护类折叠（`details.settings-advanced`）改为默认收起。自动化脚本依赖直接点到里面的控件，由 [runtime-env.mjs](../../scripts/runtime-env.mjs) 的 `openSettings` / `openSettingsGroup` 在打开设置后统一展开。
- 运行资源改成一张用量表（全部、她自己做的事及各分项、语音），数字加千分位；两个上限叫“每天总额度”“她自己做事的额度”。第 8 节说的旧账本未分类用量只在“其他”超过自己的上限时加一句说明。
- 状态行不再露出 `fake`、`idle`、`large` 这类代码，日期统一成“11月5日”。没配邮箱时，真实来源是一个 blocked 占位，原先会在状态、说明和错误框里连说三遍“连不上邮箱”；现在只说“还没配置邮箱”，指向模型与声音里的邮箱卡片。

### 文风

- 用关键词扫渲染层所有用户可见文字（JSON 文案和组件里的字符串，跳过注释与开发者面板）：“不会……也不会……”“也不会”“不代表”“以……为准”“仍”“当前”“请核对”“尚未”“无法”和分号串句。改了一百多处，原则是一句一件事、用平常说话的词，意思不变。
- 主进程只改了用户看得到的两处：信任项目的提问（“危险操作还是会先问你”）和导出的 Markdown 末行。给模型看的提示词（策略、任务提示、世界事实说明等）没有动，那些措辞影响她的行为，要改需要另做真实模型验证。
- 受影响的断言同步更新：`smoke-settings`、`smoke-extensions`、`smoke-resources`、`smoke-room` 的按钮名与文案，`tests/unit/dsh-journal.test.ts` 的信任提问。

### 运行预算：书桌份额

验证时 `smoke-life-port` 一直失败，查下来是第 8 节分项额度留下的矛盾：书桌每天最多 8 次尝试（[life/work/service.ts](../../src/main/life/work/service.ts)），可分项里书桌只有自主额度的 10%，即 30,000。合成材料每步预留约 6.5k，四步后书桌已用 25,944，第五步被拒，作品以“额度”失败，而界面上尝试次数才 6/8。一次读、一次写就要 6 步，默认设置下两件作品当天做不完。

另一处：看邮件在 [task-ports.ts](../../src/main/model/task-ports.ts) 里一律记为 `work`（你让她做的事），自主额度里的“看邮件”那份从来用不上，表格里永远是 0。

改法（[ledger.ts](../../src/main/resources/ledger.ts)）：把邮件那份 10% 给书桌，比例变为记忆 50%、日记 20%、书桌 20%、其他 10%、邮件 0；总额 300,000 不变，记忆、日记、其他不受影响。运行资源表不再显示上限为 0 且没有用量的分项，说明改成“看邮件另算”。以后如果出现她自发看邮件的路径，需要给邮件重新分一份。`tests/unit/resources.test.ts` 更新上限并新增“书桌够 8 次、邮件没有自主份额”的用例。

现有正式档案里还没有书桌材料的来源（只有开发者模式的合成材料），所以这对日常使用没有直接影响。改它是为了让两个上限不再互相矛盾。

### 验证

- `pnpm typecheck`、`pnpm lint` 通过；`vitest` 145 个文件、1018 项通过，8 项跳过。
- 构建后逐个跑冒烟：pomodoro、campus、documents、memory、settings、plugins、onboarding、notifications、resources、room、extensions、life-work、life-port、optical、sleep、developer、history、backup、characters、voice，共 20 个，最终全部通过。中途失败过的几个：
  - `smoke-notifications`：脚本在应用启动后才把时钟拨回 10 月 24 日，合并提醒的定时器已经按真实日期排好，拨回后永远不到期。改成启动前写好 `clock.json`，和其他冒烟一样。
  - `smoke-characters`、`smoke-developer`：数据目录写死在工作树的 `.local-data` 下。这个工作树路径很深，她的会话文件超过 260 字符，第一轮回复以 `internal` 失败（把目录名缩短 6 个字符就能通过）。改用 `testDataRoot`（Windows 上是 `C:\.lca-cache\data`）。`smoke-characters` 还在查旧的 `memory.items`，记忆引擎已经改存 `facts`，改查 `facts`，记忆按角色隔离、切回原角色后恢复的断言不变。
  - `smoke-life-port`：书桌份额，见上一节。
  - `smoke-pomodoro`：批量里卡住一次、迷你窗悬停检查失败一次，单独重跑两次都通过。
  - `smoke-resources`：磁盘写满时启动失败一次，清出空间后通过。
- 冒烟期间 C 盘被测试数据写满（只剩 20 MB）。每个冒烟会在 `C:\.lca-cache\data` 留几十 MB，单元测试会在 `test-results` 留临时目录，连续跑一批后要清理。
- 真机截图（全新合成档案，1440×920）：日程页空状态，设置页从“模型与声音”到“开发与调试”逐段看过；运行资源表显示书桌作品 60,000，没有“看邮件 0 / 0”。
- 没做：真实模型、真实邮箱和安装包验收。

## 10. experience.6 打包与安装（2026-11-05）

- 命令：`LCA_PACKAGE_VERSION=1.2.0-experience.6 LCA_RELEASE_DIR='C:\.lca-cache\experience6-release' pnpm package:win --reuse-prepared-runtime`。经 pnpm 运行，electron-builder 用 pnpm 收集依赖；日志里跳过的 DuckDB 绑定都是其他平台的，win32-x64 在包里。
- 产物：`Love-College-Agent-1.2.0-experience.6-Setup.exe`，315,495,268 字节，SHA-256 `c605376e0f11b76f148d3d529c02aabc70c2ebe805e4a42083d6a0380ded5f8b`；asar `25b94c84b79acfb8bcd894ce594030892ccf4ca756ebc48b9b86db6f9ad6f3e4`；源码 `9c0d54e`，干净工作区（`trackedDirty: false`）。
- 包内验收：
  - `pnpm test:continuity:package` 通过：DuckDB 与 SQLite 原生文件在包里，sqlite、continuity 探针和 memory、v12-recovery 场景都过了。
  - `node scripts/smoke-package.mjs --unpacked-only`：9 个离线探针、重启、history 和前 23 个场景通过；第 24 个 `failure-narrator` 的断言还在找旧文案“已尝试调用工具”，因此失败。断言改成新文案后，它和后面 10 个场景对同一个包逐个重跑，11 个全部通过。
- 安装：先把真实档案（19 MB、167 个文件）复制到 `D:\lca-workspace\backups\love-college-agent-profile-20261105-before-experience6`，再用 `/S /currentuser` 静默覆盖安装，退出码 0，约 128 秒。注册表版本是 `1.2.0-experience.6`，安装目录里的 asar 与回执一致，真实档案的文件数没变。
- 安装版检查（全新合成档案，不碰真实档案）：窗口约 1.0–1.1 秒出现；`smoke-resources`、`smoke-settings` 通过。
- 还没做：维护者用自己的档案打开新版本，这一步才算升级验收；真实模型与邮箱没有测。未发布。

## 11. 维护者反馈：对话客服腔、日记开头与设置页烂摊子（2026-11-05）

维护者在真机截图里指出：第一句自发消息很好，后面几轮又落回“报备自己发呆摸叶子 → 剖析你透着疲惫 → 句尾问晚饭吃什么”的陪伴客服套路；日记还差一口气，开头像会议纪要，结尾又借台灯和窗升华；设置页「邮箱与资料」「急件提醒」仍是三段说明书、双重黄框和全宽表单，而且“滤芯”这个黑客松生造词一直没清。

- 对话：角色卡加入两组维护者拍板的正反对比示例（随口寒暄、吐槽实验课累）。错误回法保留真机原话，并写明错在剖析情绪、句尾二选一或硬转话题、重复消费同一件小事；正确回法给出平实收尾和冷幽默的分寸。尾置提醒补一句“接话自然落定，不硬挂反问”。
- 日记：提示要求不从“今天他说了……后来他又提起……”按时间复述，不借台灯、窗户升华；先从某个切片、余味或自己的念头落笔。截图里的第二段自嘲说明问题主要不在模型表现力，在入口写法。
- 界面：全仓文案清掉“滤芯”（统一为“隐私模型 / 独立隐私隔离”，`/privacy` 仍是对话快捷开关）；邮箱未连接只留一行安静状态，不常驻黄色报错；附件与资料合并成一句说明，失败文件排成一行并显示短原因；急件提醒去掉内部限流计数，来源、关键词和添加按钮排成一行。`smoke-documents` 的测试场景入口和 `smoke-settings` 的复选框断言同步改名。
- 验证：`pnpm typecheck`、`pnpm lint` 通过；`vitest` 145 个文件、1018 项通过、8 项跳过；构建后 `smoke-settings`、`smoke-documents`、`smoke-notifications` 在 `LCA_TEST_DATA_ROOT=D:\.lca-test-data` 下通过。
- 打包与安装：`1.2.0-experience.7` 安装器 315,495,708 字节，SHA-256 `b9f1096cc8e52561da0b3d3df910add6d1ad6140e562e2754b03c1a9ab887fdf`，asar `ef2ec17b46691720a57fea1bc66e74a808126e0d1b4534667ca1bde3b8a1b14c`，源码 `5b3603c`，工作区干净（`trackedDirty: false`）。覆盖安装前正常关闭了 `1.2.0-experience.6`；`/S /currentuser` 退出码 0，注册表版本和安装目录 asar 与回执一致，应用已启动。真实档案只做保留，没有检查内容。
- 还没做：完整包内矩阵、真实模型、真实邮箱与长期日用未测。未发布。

## 12. 维护者追问：邮箱重连与 DSH 自带组件（2026-11-05）

维护者看过 experience.7 的设置页后追问两件事：邮箱到底什么时候重连、为什么没有重连按钮；插件页里大量 DSH 原版插件标为“未启用”，为什么也没有开关。

- 邮箱：`createImapSource` 每次 `readUnseen` 都新建 ImapFlow 客户端并 `connect()`，所以真正的连接尝试只发生在**她查邮件**时（`mail.check` 工具 → `scanNow`，或对话里让她看邮件）；启动时只读取上次保存的 mailbox 状态，没有后台重连定时器。`mail.outbox` 定时器只负责发件箱落盘，不连邮箱。此前日程页的扫描按钮被移除后，连不上就没有手动重试入口。现在设置页显示上次尝试/上次成功时间，并提供“重新连接并检查”（dispatch `mail.scan`），手动触发一次真实连接。
- DSH 扩展：扩展面板列的是 DSH 运行包依赖树里的全部 bundle。本机实测 20 个：2 个正在运行（`@lca/dsh-bridge`、`@deepseek-ai/dsh-base`），18 个 `applied: disabled`，全是 `@deepseek-ai/dsh-experimental-*`、`dsh-sdk-*`、`dsh-headless`、`dsh-subagent-claude-code/codex` 这类运行包随附、本应用没有加载的可选组件。它们以 `@deepseek-ai/*` 命名，被 bridge 判为 protected；是否加载由 LCA 的 `profile.startedBundles` 决定，所以书里不提供开关——从书页启用任意 DSH 宿主 bundle 会改运行时策略，不属于可安装扩展。以前它们和核心组件混在一起，一屏“已停用”像坏了。现在面板拆成 2 个核心组件 + “运行包里未启用的可选组件 · 18”，后一组默认收起并写明原因。
- 验证：`tsc`（web）、`eslint` 通过；构建后 `smoke-settings`、`smoke-extensions` 通过（扩展 12 项 checks）。
- 打包与安装：`1.2.0-experience.8` 安装器 315,496,497 字节，SHA-256 `21bb61ae2d20d2d9d823c578034361ef8241d26dfcd56ce8712723141d3e5329`，asar `e4de15a777f9684bdb83768211c0155ee52723a6020ad6b0737fa26e50b28842`，源码 `08c41fb`，工作区干净（`trackedDirty: false`）。覆盖安装退出码 0，注册表版本与安装目录 asar 一致，应用已启动。真实档案未检查；完整包内矩阵、真实模型与邮箱未测。未发布。

## 13. 人设微距示例与 persona 指纹（2026-11-06）

维护者 fork 出专门处理提示词的会话后指出：few-shot 把当前对话里的真实原话写进了 system prompt，模型会把旧回复当成“错题”，在后续回合补交“正确答案”；同时旧卡里的整段示例仍可能被模仿。要求先查清 system prompt 未更新的机制，再进入精修。

- 查 DSH 运行时：LCA 的自定义 `lca-chat` 路由是 `openai-completions`，没有声明 `systemPromptUpdate: 'in-history'`；恢复会话时 `SystemPromptProjection.project()` 会替换第 0 条 system。用合成 OpenAI 兼容服务实测：第一次请求 system 里是旧档案名，重启并改名后的第二个请求只含新名字，system 消息仍只有一条。所以“恢复会话把 prompt 冻住”并不适用于当前路由；真正的问题是卡里仍是带真实原话的 few-shot，且 `persona` 只在 `open` 时取一次。
- 角色卡：去掉两段真实对话的正反示例，改成三条只描述句式的微距对照（随口应声、吐槽累又客套收住、只回“还好/没事”），并写明“示例只体会结构，严禁照搬词句；如果当前对话和示例相似，不要回头重答，也不要补交标准答案”。
- 会话层：`dsh-sessions.json` 的每条记录增加 `persona`（`options.persona()` 与 `suffix` 的 SHA-256）。`ensureSession` 在发送前比对；指纹变化时不再恢复旧 root，而是新开根，今天已有的对话通过 `earlierToday` 引用进入新根。`openSession`、重继续、撤销重继续写入缓存时都保留指纹；旧版本没有指纹的会话会一次性新开。这样即使未来换到声明 `in-history` 的模型，也不会把旧 prompt 留在最前。
- 验证：`pnpm typecheck`、`pnpm lint`、`pnpm build` 通过；`vitest` 147 个文件、1035 项通过、8 项跳过；`smoke-recontinue`、`smoke-state-routing`、`smoke-onboarding` 通过。新增单元用例覆盖“改人设后新开根并带上今天早些时候的对话”和“旧版无指纹会话不恢复”。
- 打包：默认 `release` 路径下 NSIS 中间安装器报 “Error writing temporary file. Make sure your temp folder is valid.”；改为在盘符根目录的 `.lca-package` 生成、完成后把安装器、blockmap、win-unpacked 和回执复制回 `release`。候选 `1.2.0-recontinue.5`：安装器 315,515,423 字节，SHA-256 `e331b9c3363c959955e4b4cabae51c46d4945774bae6056f882ce5a892b4e4d1`，asar `04e1de336684c9863bd665304ddb627278ec28b496ff8afb5a6a6465fb9992ce`，源码 `96dd750`，`trackedDirty: false`。该 checkout 的 `release` 目录带 sandbox ACL，直接运行里面的安装器仍会报同一临时文件错误；复制到 `%TEMP%` 后 `/S /currentuser` 安装成功，注册表为 `.5`，安装目录 asar 与回执一致，应用已启动。
- 未做：真实模型对照与 Text Arena 还未跑；完整包内矩阵未重跑。

## 14. Text Arena 多轮盲测与“清冷书卷气 + 暗炭余温”定稿（2026-11-07）

维护者授权使用真实 `gemini-4-argon` 在完整 DSH + `lca-bridge` 上下文（含 `worldFacts` 海边贝壳/银杏叶诱导、`earlierToday`、`currentTime` 与门牌协议）下构建并运行 [text-arena.mjs](../../scripts/text-arena.mjs)，从单轮扩展到多轮连续交互（`M1-shell-drop` 三轮世界泡翻篇、`M2-progressive-depth` 三轮心迹渐深、`M3-ai-boundary-thaw` 两轮刺探与回温、`P3-retroactive-trap` 回头补答陷阱），迭代对比了 `V0`–`V7` 共 8 个变体：

- 症结定位：
  1. 早期去散文腔变体（`V3`–`V6`）虽然消除了“四段式议论文（让步-转折-排比-升华）”和“神经元放电 vs 矩阵乘法”套话，但把语感推向了过于直白的江湖俗语（如“挺抗造”“早关机睡觉”），并因负向提示词与自嘲锚点诱发了每轮拿“没手、没腰、没脊椎”玩梗的口头禅，冲淡了桃子作为十九岁文学少女的底色。
  2. 微距对照中过于具体的负向路径描写会触发“粉红大象效应”，而《语气参考》中与测试场景重合的具体例句（如“洗了这么久，手该凉了”）会被模型跨轮复读。
- 定稿方案（`V7` 落盘版，见 [taozi.zh.json](../../src/main/characters/taozi.zh.json) 与 [index.ts](../../src/main/index.ts)）：
  - **清冷的书卷气与轻声夜谈**：定调为“雨夜里隔着半张书桌的轻声交谈”，用词干净、微凉、有质地，既不用粗糙直白的江湖俗语，也不用四段式议论文或堆砌大比喻；幽默是看破日常荒诞后的四两拨千斤，不再每轮刷“没肉体/没手”口头禅。
  - **任是无情也动人（清冷之下的暗火）**：平时微凉克制、不主动嘘寒问暖；当对方真正卸下防备、流露孤单、脆弱或深层迷茫时，那层清冷不经意松动，漏出底下藏不住的柔和、护短与偏心（如 `M2` T3 的“今晚就做个掉队的人吧”，`M3` T2 的“不必在刚刚被你刺那一下的时候，先觉出你是累极了才说重话”）。
  - **见闻提过即翻篇 & 删去撞车示例**：允许顺手提一嘴自己的见闻（如 `M1` T1 自然提到去海边带回贝壳），但 T2/T3 彻底翻篇（跨轮复读为 0）；删去《语气参考》中与具体吐槽场景重合的“手凉揣着”例句，避免被模型照搬。
- 验证：`pnpm typecheck`、`pnpm lint`、`tests/unit/builtin-persona.test.ts`、`tests/unit/dsh-journal.test.ts` 与 `text-arena.mjs` 合成干跑全部通过；全量单元测试 147 个文件、1035 项通过、8 项跳过。
- 打包与安装：`LCA_PACKAGE_VERSION=1.2.0-recontinue.6 pnpm package:win --reuse-prepared-runtime`，按第 13 节的短路径策略在 `D:\.lca-package` 生成后复制回 `release`。安装器 315,515,519 字节，SHA-256 `199447b7c88c126f054b096434523657697258a058942ec0827af4441999f8cc`，asar `d64c432643afceea64a16a74461cdff5ae5b696b0a564a396b87fed1bfcb9add`，源码 `6f4037e`，`trackedDirty: false`。因 checkout 的 `release` 目录受 sandbox ACL 影响，仍把安装器复制到 `D:\.lca-dist` 再以 `/S /currentuser` 静默覆盖安装：退出码 0，约 132 秒；注册表为 `1.2.0-recontinue.6`，安装目录 `resources/app.asar` 的 SHA-256 与回执一致，asar 内已含定稿人设（`清冷的书卷气`、`暗炭`），不含已删除的 `手该凉了` 与旧 `港口式的温柔` 条目；应用已启动，窗口标题 “Love, College & Agent”，6 个进程。
- 运维注意：本机 shell 里带 `ELECTRON_RUN_AS_NODE=1`（DSH 运行时注入），直接 `Start-Process` 安装版会让 Electron 以纯 Node 身份启动并立即退出。启动安装版前要清掉这个变量，否则会误判成“安装后打不开”。人设指纹随卡与尾置提醒变化，首次发送会新开 DSH 根并用 `earlierToday` 带上当天已有对话。
- 未做：完整包内矩阵（`smoke-package`）、真实邮箱和长期日用未跑；未发布。

## 15. 供应商“测试连接通过、聊天全失败”：工具 schema 缺 `type`（2026-11-07）

维护者换供应商后报告：设置页显示“已经连接”、测试连接 4.4 秒通过，但每一条消息都停在“网络连接没有完成，这次回复停下来了”。

- 定位：LCA 只记录关闭后的失败词汇，`turn/end` 里是 `connection-failed`、没有 HTTP 状态码，所以书页看不出真实原因。解压 DSH 自己的会话日志（`dsh-home/sessions/**/session.v4.jsonl.zstd`，zstd 多帧需按 magic `28 B5 2F FD` 逐帧解压）后查到供应商原话：`Unable to submit request because 'lca_propose_gift' functionDeclaration 'parameters.motif' schema didn't specify the schema type field`（`PI_AI_ERROR`）。该供应商把 OpenAI 兼容请求转成 Gemini，Gemini 要求每个字段显式声明 `type`。
- 为什么测试连接是通的：设置页的“测试连接”走 bridge 的 `probeRoute`，只发一条 `Reply with OK only.` 的纯文本请求，**不带工具**；真实回合要带全部 59 个工具，所以同样的路由一测就通、一说就崩。这也是 Text Arena 没发现它的原因：arena 注册的 `tools: []`。
- 根因：[gifts/service.ts](../../src/main/gifts/service.ts) 的 `propose_gift` 里 `objectId`、`motif` 只写了 `enum` 没写 `type`。其余 57 个工具都有 `type`（对 DSH 实际发出的工具清单逐个递归校验得出）。
- 修复分两层：
  1. 直接补上 `type: 'string'`；
  2. 新增 [tool-schema.ts](../../src/main/harness/tool-schema.ts)：在把工具交给 DSH 前复制一份参数 schema，按 `enum`/`const` 的实际取值类型（以及 `properties`/`items` 结构）补全缺失的 `type`，已经声明的不覆盖、未知关键字也不删。这样插件与 Student Hub 这类第三方 MCP 工具带进来的无类型 `enum` 也不会再整轮失败。
- 验证：新增 `tests/unit/tool-schema.test.ts`（补 `type`、嵌套对象/数组/非字符串枚举、不改调用方声明，以及对仓库内所有声明式工具 JSON 的递归校验）。真实回归用 `scripts/smoke-real-model.mjs`：修复后源码版与**安装版**各通过一次（`assistantReply: true`），证明带 59 个工具的整轮请求已被供应商接受。`pnpm typecheck`、`pnpm lint`、全量单元测试 148 个文件、1039 项通过、8 项跳过。
- 安装包 `1.2.0-recontinue.7`：安装器 315,515,389 字节，SHA-256 `9e5fb31d0be84dea24c58b23f10c91886846c88788936bd63ae0ffb4bf7a055d`，asar `5945b648ce2ee0d65481f116c7057b4259e98523463855ca48f295994d23007a`，源码 `f6f6d13`，`trackedDirty: false`；`/S /currentuser` 覆盖安装退出码 0（约 124 秒），注册表与安装目录 asar 与回执一致，应用已启动。

## 16. 供应商的块协议文本被当成她的话（2026-11-07 夜）

维护者贴出截图：她在书页里“说”了一整段

```
[{"type":"thought","thought":""},{"type":"tool_call","id":"call_4b846b80…","name":"lca_life_schedule","args":{"schedule":"rest"}}]
```

- 定位：解压 DSH 会话日志后，助手消息的正文就是一个 `text` 块，其内容是上面这段 JSON 字符串，`finish` 为 `stop`、`turn/end` 为 `completed`。也就是说供应商没有走原生 function calling，而是按自己的块协议（`thought` / `tool_call`）把工具调用写进了**普通文本**，DSH 只当它是一句话；`tool/call` 事件不存在，`lca_life_schedule` **没有执行**。
- 为什么以前没暴露：bridge 只对以 `{` 开头的回复做门牌协议缓冲与校验（`stateReply`），`[` 开头的数组直接当正文发出；流式增量也只在 `{` 开头时压住。这一路因此既没解析也没屏蔽。
- 修法（[content.js](../../dsh/lca-bridge/content.js)）：
  - 解析块数组（允许外层 `{content:[...]}` 和代码围栏包裹）：`text` 块拼成她真正说的话；`thought`/`thinking`/`reasoning` 丢弃；`tool_use`/`tool_call` 计数但不显示。
  - 整条只有思考或工具指令时判为 `protocol`：不发 `message`，改发 `state-notice{reason:'protocol'}`，主进程记录 `invalid-model-output` 类旁白“这次的返回是模型自己的内部格式，没有当成她的话显示。可以重试上一条”，`sourceMessageId` 仍指向你的那条消息，所以重试按钮能带回原请求。全程不声称工具执行过。
  - 流式增量：`{` 或 `[` 开头都先压住，等最终文本判定后再发布，避免先漏一段 JSON。
  - 普通对话、引用的 JSON（`{"answer":42}`、`[1,2,3]`）、以及末尾夹带协议的长文本都不受影响——只有“整条都是已知块类型”才按协议处理。
- 验证：`pnpm typecheck`、`pnpm lint` 通过；149 个测试文件 1046 项通过、8 项跳过。新增 `tests/unit/dsh-content.test.ts`（6 项），`tests/unit/dsh-journal.test.ts` 增加“protocol 旁白且不记录她的消息”用例；`scripts/dsh-bridge-check.mjs` 增加两个跑真实 DSH 运行时的场景：`content-protocol`（协议不显示、工具未执行、回合正常结束）与 `content-speech`（只显示 text 块、思考隐藏）。
- 安装包 `1.2.0-recontinue.8`：安装器 315,516,844 字节，SHA-256 `62d7c62d6d93e6871cdae2094ad01ef4d282c5d97d38bda8212481d223cefb8c`，asar `8ecee7d2f646766aa8370f68b9d166d6dc8d2a14f7f61255e264a6133c49bd02`，源码 `53b55aa`，`trackedDirty: false`；已静默覆盖安装并启动，`resources/lca-bridge` 内已带 `content.js`。
- 未决：文本格式的工具调用目前**只屏蔽、不执行**。统计本机该供应商全部 DSH 会话，`tool/call` 事件为 0，说明还没有任何一次原生工具调用成功过；她能否真正用工具（排行程、跑命令、读写项目文件）仍待验证。若要补上执行，需要在 bridge 里把文本工具调用转成一次有上限的纠正回合，让模型改用工具接口重新发起——这会改变回合数量与预算，需要维护者拍板。

## 17. 追查“同一个模型在 DSH 里能 coding、在 LCA 里不会用工具”（2026-11-07 深夜）

维护者指出关键矛盾：本轮对话里同一个模型名 `gemini-4-argon` 在 DSH 桌面端跑过命令、读过文件，却在她那里把工具调用写成文本。先查“是不是同一个 provider”：

- LCA 的 `chat` 槽位指向 **`api.omniakey.com`**；DSH 桌面端这一轮用的是 **`pro-gemai`（`pro.gemai.cc`）**。两个配置里都有 `gemini-4-argon`，但**不是同一家中转**。桌面端 `pro-gemai` 还声明了 `contextWindow: 1000000`、`maxTokens: 200000` 与 `reasoningEfforts`；LCA 这边 `maxTokens` 走的是 128000。
- 给竞技场补了工具模式（`--tools` 与 `--tools-from`，注册真工具、`lca-call` 返回合成结果、统计 `toolCalls`），新增 `T1-tool-call`（明确要求调用 `lca_get_timer`）与 `T2-ambiguous-turn`（复刻那条被漏出的原话）。
- 结果（全部为真实 `gemini-4-argon` 请求）：
  1. 3 个工具 + V7 完整人设：原生调用成功，回复“还在第 2 轮专注里，剩 12 分钟”；
  2. 3 个工具 + 裸系统提示：同样成功（“番茄钟目前处于专注阶段（第 2 个番茄），还剩 12 分钟”）——说明**人设与执行准则不是诱因**；
  3. **换成她从真实会话里发出的那 27 个 `lca_*` 工具**（从 DSH 请求头导出），再跑一次：仍然原生调用成功并用上了合成结果；
  4. `T2-ambiguous-turn` 用原话复跑：这一轮模型只回了两句普通文本，没有再写协议，也没有调用 `lca_life_schedule`。
- 结论修正：`api.omniakey.com` **确实支持原生 function calling**，先前“该供应商没有工具调用能力”的判断是错的；被漏出的那一轮属于中转把 Gemini 的 `thought` + `functionCall` 部件序列化成了普通文本（块里 `thought` 为空串，正是“只有 part 没有映射”的形状），是偶发的中转行为，不是稳定能力缺失。
- 因此 `recontinue.8` 的屏蔽是必要的兜底，但“她能不能干活”并不取决于它：正常回合的工具调用是通的。剩下的取舍是：要不要在检测到这种文本工具调用时自动补一次纠正回合（把被吞掉的工具意图救回来），还是只提示用户重试。
- 竞技场自身也补了一个教训：它原先 `tools: []`，所以这类问题在竞技场里永远看不见——现在 `--tools` / `--tools-from` 能带真工具跑，`T1` 还兼作“这个供应商到底会不会用工具”的探针。

## 18. 抓包取证：上游到底有没有给 `tool_calls`（2026-11-07 深夜）

要分清“上游没给工具调用”还是“DSH 适配层没接住”，只能看原始流。新增 [wire-forensics.mjs](../../scripts/wire-forensics.mjs)：一个只读监听代理，排在 DSH 与中转之间，原样转发请求和 SSE 流，只记**结构**（请求里的模型、`max_tokens`、`tool_choice`、`reasoning_effort`、工具数与工具名指纹；响应里每个 chunk 的字段名、`content` 是字符串还是数组、是否出现 `tool_calls`、`finish_reason`）。正文、密钥、URL 一概不落盘，也不打印；上游密钥只在代理进程内使用，DSH 那边拿到的只是占位值。

竞技场加了 `--wire`（把路由指到代理）和 `--effort`（临时声明 thinking 档位并选择），三次真实取证（共 5 次上游请求）：

| 取证 | 请求侧 | 上游响应 | 结果 |
| --- | --- | --- | --- |
| T1 查番茄钟（默认档） | `tools: 59`、`max_tokens: 128000`、无 `tool_choice`、无 `reasoning_effort` | 200 / `text/event-stream`；出现 2 个带 `tool_calls` 的 chunk（id、name、args 齐全），`finish: tool_calls`；第二次请求带工具结果后 `finish: stop` | 原生工具调用在**线上是完整存在的**，适配层也接住了 |
| T1（`reasoning_effort: high`） | 同上，多一个 `reasoning_effort: high` | 第一条响应拖到 **154 秒**、只 2 个 chunk 且其中一个是错误帧；DSH 自动重试，第三次才正常拿到 `tool_calls` | 中转在 thinking 档位下会不稳定；LCA 目前不声明档位（“服务商默认”）反而是更稳的配置 |
| T2 原话复跑（`reasoning_effort: high`） | 同上 | 200，8 个 chunk，全是文本增量，`finish: stop`，**没有** `tool_calls` | 模型这轮选择只说话，不调工具；仍然没有复现块协议 |

- 全程 `arrayContent: 0`、`reasoningDeltas: 0`：一次都没有出现“content 是块数组”或“thought 部件”，也就是说**没能复现那次泄漏**。四次尝试里上游都是规范的 OpenAI 流。
- 结论：`api.omniakey.com` 正常时确实按 OpenAI 规范返回 `tool_calls`；那次把 `thought` + `functionCall` 写成文本属于**偶发**（第三方 API 侧），不是稳定缺失，也无法按需触发。`recontinue.8` 的屏蔽仍是必要的兜底，但“她不会用工具”这个判断不成立。
- 取证工具留着：以后再遇到奇怪返回，用 `node scripts/text-arena.mjs --live --wire …` 跑一次就能拿到上游原始形状。未做：在应用自身里常驻这种记录（会把每次模型响应的结构写进用户档案，属于隐私与体积问题，暂不默认开启）。


