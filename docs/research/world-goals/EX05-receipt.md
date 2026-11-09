# EX05：版本化决定、日程与本地专注

状态：本批完成，2026-11-10，提交 `SELF`。LCA / `codex/world-extensions`，worktree `D:\lca-workspace\worktrees\lca-world-extensions`；base / 前置 EX05-I1 为 `65525e933d99e9445158a65c59b7862a57f89607`。工程 review 由执行模型自审；独立审阅留空。未改 shared 接口。

## 实际交付

源码和证据摘要见 [EX05 evidence](../evidence/world-ex05-20261110.json)。

- `extensions/interactions.ts` / `ports.ts` / `ledger.ts`：决定版本、完整选项摘要、期限、来源退役、实际 book client 呈现、一次选择、持久操作记录及只读核对；同一 case 的未知旧操作不会因为新版本出现而获得再次写入资格。选择先落盘再发送，账本失败不会发送。迟到结果不恢复失效授权；query 只读原 operationId / requestHash。
- `extension-catalog.ts`：相同配置 / 普通重启保留 binding；配置或代码指纹变化轮换随机 binding。旧格式用 instanceId 兼容，摘要不公开私有配置。新连接不能消费旧卡片或核对旧连接操作，旧事实保留。
- bridge / DSH host / 能力清单：启用 `decisions.publish` / `decisions.resolve` / `schedules.publish`，私有 resolve 和 reconcile 请求核验当前租约、精确语义摘要及合同关系。后端仍负责 expectedVersions 与事务幂等，宿主不虚构远端效果。
- 日程：有界完整窗口 / 精确衔接的增量、单调游标与条目版本、tombstone、完整标题、未定时间 / 截止 / 时间段、状态和时区。proposed 变更使用独立 ID，不能覆盖曾确认条目。失败同步保留上次数据 / 窗口 / 时刻，恢复后先获取完整快照。
- 番茄：主进程从当前已确认 block 签发来源关联；空闲且无待定草案时创建标准专注草案，确认时复核版本，随后沿用原有启动流程。保留完整标题和当天已完成计数，替换计划沿用已有明确提示。停用后已确认本地计时继续；重新继续撤下未确认外部草案。计时结束不调用远端完成接口。
- `ExtensionInteractions.tsx`：LCA 自己渲染结构化选项 / 影响 / 状态、日程完整标题和查询范围。选项说明尾部实际进入可见书页才报告 presented；该事实不声称用户读懂内容。结果未知只提供“核对原操作”。renderer 不接收 capability lease、选择 proof、配置或任意 RPC。

## 验证

日志位于 `test-results/world-goals/EX05/`，下表通过项已检查退出码 0：

| 检查 | 结果 |
| --- | --- |
| `pnpm typecheck` | 最终 node / web 通过，`typecheck-final.txt` |
| `pnpm lint` + 最后变更增量 ESLint | `lint-final.txt`、`lint-delta-final.txt` 通过 |
| `pnpm test` | 161 文件通过、2 文件按原配置跳过；1,198 项通过、8 项跳过，`full-unit-initial.txt` |
| 最后日程窗口修订 | 9 项重新通过，`schedule-window.txt`；未无意义重复全仓单测 |
| `pnpm test:extension-ports` | 真实 main / DSH 0.2.2-rc.1 / 两个合成 Cordis 包 14 项通过，11 次本机脚本模型请求；`runtime-fixture-fixed.txt` |
| `pnpm test:extension-ports-book` | 构建和实际 Electron 书页 8 项通过，`book-approval-fixed.txt`；含最终窗口 / 日期显示修订 |
| `pnpm test:extension-runtime` | EX03 生命周期 12 项通过，保护 13,345 个程序文件，0 模型请求，`lifecycle-runtime.txt` |
| `node scripts/smoke-extension-v2.mjs` | 使用当前构建，原生配置 / 激活 / 停用 4 项通过，`lifecycle-book.txt` |
| 本地 Markdown 链接、`git diff --check` | 提交前结果保存在 `links.json` / `diff-check.txt` |

决定 / 日程单测覆盖：未呈现选择、跨 client token、两个客户端竞争、重复点击、optionsHash 篡改、新版本 / withdraw / TTL / 停用 / 重新继续、丢回执重启后原操作查询、禁止跨 binding 查询、迟到回执、错误请求摘要、账本外部修改、游标回退、错误 delta、失败后的完整恢复、跨窗口删除版本、提案覆盖拒绝、完整标题与不可确认状态。番茄单测另外验证旧输入不能伪造 external、待定来源复核、确认后断开仍计时、journal 重开保留来源，且只产生核心 focus / break 事件。

最终运行目录：`D:\.lca-cache\tmp\lca-extension-ports-runtime-nUcoST`。两个适配器通过正常能力握手接入；第一个决定双客户端最多产生一行后端写回执，第二个模拟先提交成功再丢回执，经私有只读核对找回同一操作，后端仍只有一行。两个日程来源完整显示长标题，失败源保留旧数据。既有事件节奏 / 私有原文 / DSH 输入限制仍通过。

最终书页目录：`test-results/extension-ports-ui-9eed7209-dd2e-43db-883f-a8d252d558f1/`。执行模型实际查看了 `unknown-decision.png` 与 `linked-focus.png`：完整选项影响、未知状态与只读核对按钮清晰，长标题完整显示，确认按钮可见。实际书页核验未打开卡片时 choose 被拒、两包各一次写入、来源退役撤下原文、从日程生成待确认草案、确认后停用来源仍可开始本地计时，25 分钟结束未改变来源状态或增加后端写入。这里的扩展安装不等于 Windows 应用安装。

生命周期目录：`D:\.lca-cache\tmp\lca-v2-runtime-I8TahQ`；原生配置目录：`test-results/extension-v2-9b54e2a8-9452-4feb-b552-1d4498112c83/`。配置不进入书页、启用意图与真实激活区分、依赖倒序停用、部分激活回滚、启动隔离不自重试、冷恢复旧代次拒绝、未知清理后共享 DSH 重启、停用升级与卸载保留程序均再次通过。

## 失败保留与自审

1. `runtime-initial.txt`：合成包新增 `service.read` 却未声明 service / 配置字段，清单校验拒绝安装；未放宽生产校验，补齐本机模拟后端清单后通过。原失败目录保留在 `C:\Users\86130\AppData\Local\Temp\lca-extension-ports-runtime-yQG8Rv`。
2. `book-initial.txt`：脚本再次点击“日程”误以为会返回对话，待确认卡存在但被页签隐藏。按真实导航点“对话”修正。失败目录 `extension-ports-ui-d4a3525e-2865-4c5d-8d33-8d428bd591e4` 保留。
3. `book-navigation-fixed.txt`：脚本未确认既有停用审批，操作正确停在 awaiting-approval。按安装 / 启用相同方式完成该合成包具体审批后通过；没有绕过产品审批。失败目录 `extension-ports-ui-4231df34-7682-44aa-95c2-a2d37d67b222` 保留。
4. 自审补上：跨窗口的曾确认 / tombstone 版本保留、相同旧 cursor 防回退、失败同步不能把旧数据标作新窗口 / 新时刻、失败后禁止直接 delta、未知写回先持久化、私有回执字段的密钥遮蔽检查、配置 / 代码变更换绑定。没有把早期通过结果套用于最后修改；最后窗口改动已通过定向测试、typecheck、lint 和书页构建验收。

## 阶段 review 与后续

EX02–EX05 的合同、生命周期、事件、原文、决定、日程和双包组合已完成本轮工程自审；静态检查、全仓单测与合成运行证据分列。未调用真实模型、邮箱、学校扫描、付费生成或真实外部服务；11 次只统计最终生产桥探针的本机脚本模型请求，不冒充所有诊断重跑总数。没有发布、实际 Windows 安装升级、第二机或长期日用证据。

独立扩展账本仍有 32 MiB 上限，写满 / 损坏局部关闭并保留文件。配置、代码、独立账本尚未进入 `.lca-save`；番茄 journal 重开不是扩展整体私人存档恢复证据。共享 DSH / Cordis 不是恶意 JavaScript 的 OS 沙箱。改变配置 / 代码后旧 unknown 操作只能保留待原连接独立核对，未提供将它重新绑定到新连接的 UI。

回退先停用 v2 包并重启，保留独立账本及核心 journal，再新增 revert；不清空、改写或重放原操作。下一批依串行顺序进入 IM01（产物 / 供应者接口），再 IM02 实现和合成验收。私人存档缺口继续记录，后续受控制品 / 校园备份与 QA01 组合验收不能漏掉它。

## 审阅
