# EX05-I1：番茄关联的完整日程来源

状态：接口完成，2026-11-10，提交 `SELF`。LCA / `codex/world-extensions`，worktree `D:\lca-workspace\worktrees\lca-world-extensions`，base / 前置 EX04 为 `e2cce6bf52a4788d4b872f892401daad2d0a542d`。执行模型工程自审，独立审阅留空。

EX05 接入准备发现：日程标题允许 2,000 字符，但 `ExtensionFocusLink` 只允许 160 字符，`PomodoroPlanView` 也没有来源投影。此批把来源标题上限与日程一致，并加入可选 `external` 快照，保存 binding / item / version / plan / block 与完整标题。核心短 label 独立；不能通过裁切源标题满足短 label 限制。

`external` 不加入 `PomodoroPlanInput`。renderer / 模型仍只能通过现有 `extension.schedule.focus` 的宿主 token 请求关联，不能自报来源或自动完成动作。旧番茄投影缺省该字段，保持兼容。字段不是租约，不允许写回外部任务。

两个合同单测文件共 16 项通过，变动代码 ESLint、node / web typecheck 均退出 0；记录在 `test-results/world-goals/EX05-I1/`。覆盖长标题保真、超限 / 控制字符 / 自动完成字段拒绝，以及普通计划输入没有来源字段。Markdown 链接与 diff 检查见同目录 `links.json`。

本提交只改 shared 接口、合同测试、执行路径和说明，没有启用决定 / 日程 / 番茄消费方，不宣称运行时或私人存档验收。EX05 继续主进程绑定、journal 校验 / 持久化、完整来源显示，并沿用现有确认与开始流程；计时结束不自动完成外部任务。没有模型、外部服务、安装或发布。回退采用新增 revert，先处理后续消费者。

## 审阅
