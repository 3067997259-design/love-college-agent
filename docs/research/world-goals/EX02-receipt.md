# EX02：通用扩展桥接口

状态：本批完成，2026-11-10；提交 `SELF`。仓库 LCA，分支 `codex/world-extensions`，worktree `D:\lca-workspace\worktrees\lca-world-extensions`；base / 前置 EX01 为 `b965b0d19c8ed16b55777c269b7dc43c939bd041`。执行模型完成工程自审，独立审阅栏留空。协调检出和冻结分支未移动。

## 交付与范围

- `src/shared/extension-contract.ts`：v2 代码清单、完整制品描述、有限配置表单、scope / instance / generation / conversation、租约、外部绑定、操作回执、固定错误、握手和生命周期状态。
- `src/shared/extension-ports.ts`：事件与投递回执、元数据原文和独立私有读取、精确选项 / 呈现 / 选择凭据、日程窗口 / 增量 / tombstone、番茄关联、双向有限消息和安全投影。
- `commands.ts`、`state.ts`、`extensions.ts`、`bridge.ts`、`index.ts` 只增加公开类型和可选字段 / 方法。没有注册 IPC handler、启用渲染入口或调用插件；旧夹具不必提供新字段。
- `tests/unit/extension-contract.test.ts`：12 项合同测试，含多组负例；既有 v1 / 世界 / DSH 扩展测试保持不变。
- [扩展桥 v1 合同](../../extension-bridge.md)定义摘要算法、准入检查点、幂等 / 未知结果、来源资格和各批运行时责任；文档导航与台账同步。

这是一笔接口提交。schema 接受声明不能证明授权，语法正确的假 binding 仍需宿主与真实传输连接核对。没有将接口测试当成插件停止、隐私隔离、真实呈现或外部业务完成证据。

## 退出条件核对

| 要求 | 本批结果 |
| --- | --- |
| 宿主绑定范围，调用者不能自报提权 | 信封拒绝 scope / owner / 任意 RPC；私有 lease 明确绑定 owner、实例与能力；三次实际校验留 EX03–EX05 |
| conversation revision 与 generation 独立 | 独立类型字段与反例；宿主决定请求必须与显示凭据的 revision / turn 一致 |
| prepare / handshake 无业务副作用 | prepare / reconcile 租约仅 read / describe 且无 authority；握手不接受 scan 字段；代码执行前的预检顺序写入合同 |
| 迟到、去重、撤销可判定 | 固定操作 ID / 内容摘要、逐阶段校验、disposed 状态约束；未知结果不得转为已取消，恢复不重放 |
| 原文与普通回执分离 | 元数据 / chunk / grant / 用户专用视图分开；有限范围、截断、哈希、用途和模型路由显式，用户查看不产生模型授权 |
| 决定与日程 | exact version / optionsHash / presentation / proof；结构化 unknown 时间、accepted / proposed 与 tombstone；不定义计时结束自动完成动作 |
| v1 与纯内容兼容 | 旧 manifest parser 未改；纯内容仍接受原 WB01 精确格式并拒绝代码；混合包必须有完整 DSH 声明 |
| 世界与领域独立 | 复用 WB01 的 world / 四种 authority，通用 binding 不含校园专用业务类型 |

## 验证

从当前 worktree 执行，输出在 `test-results/world-goals/EX02/`：

| 命令 | 结果 |
| --- | --- |
| `pnpm typecheck` | node / web 均通过，退出 0；`typecheck.txt` |
| `pnpm lint` | 全仓通过，退出 0；`lint.txt` |
| `pnpm exec vitest run tests/unit/extension-contract.test.ts tests/unit/world-contract.test.ts tests/unit/world-visits-contract.test.ts tests/unit/plugins.test.ts tests/unit/dsh-extensions.test.ts` | 5 文件、60 测试通过，退出 0；`contracts.txt` |
| 最终变动文件 lint / 定向合同复验 | 通过，退出 0；`final.txt` |
| Markdown 本地链接、`git diff --check` | 通过；`links.json` |

首轮 3 文件 42 项通过，保留 `contracts-initial.txt`；新增宿主决定一致性 / 时区 / 生命周期反例后的最终范围为上表，不重复包内或真实服务检查。没有测试失败需要隐藏或放宽验收。

## 自审、兼容与回退

最小决定：桥协议 1，v2 代码包只固定当前 DSH 0.2.2-rc.1；依赖固定精确版本；配置为四类有限字段。原生 v1 入口没有升级保证；world 纯内容解析器没有被宽泛 union 替换。产物 / 供应者仅保留能力名称，具体方法待 IM01，不能在 EX03 误宣称已支持。

审查时补上 active 不能同时 restart-required、inactive 不能残留登记资源的矛盾状态拒绝；选择请求同时比对语义版本和宿主呈现凭据。哈希规范排除自身摘要和易变传输字段，避免自引用；身份与权限凭据不进入存档恢复的可执行状态。

本批没有读取日用原文、凭据、调用真实模型 / 学校 / 邮箱 / 付费服务或采用素材，没有修改持久化格式。可用新 revert 回退合同和文档；若后续已有消费者，须先处理相应依赖，不能直接回退接口使其悬空。下一批 EX03 在该合同上实现实际 Cordis 生命周期、包指纹和配置，不另建 LCA 代码运行时。

## 审阅
