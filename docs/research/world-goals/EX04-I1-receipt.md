# EX04-I1：事件呈现与用户原文 IPC 接口

状态：接口完成，2026-11-10；提交 `SELF`。LCA / `codex/world-extensions`，worktree `D:\lca-workspace\worktrees\lca-world-extensions`，base / 前置 EX03 为 `b884a6210bfd320ddf1b0db9ac601825b2eb3d60`。执行模型工程自审，独立审阅留空。

EX04 接入前发现 EX02 的 `ExtensionPortsView` 不含事件，已有用户原文读取方法也缺少专用 IPC channel。按接口独立提交约定补入本批：事件投影包含确切版本、book / model 分别的投递状态与受限 token；`extension.event.presented` 只收 token，不接收调用者自报 client、时间或事件 ID；`lca:user-extension-original` 专用于既有 `readExtensionOriginal` 方法。

`tests/unit/extension-contract.test.ts` 增加伪造呈现事实、空 token 和投影类型检查。两个合同测试文件 15 项通过，变动代码 ESLint 通过；node / web typecheck 通过。输出在 `test-results/world-goals/EX04-I1/`。文档本地链接及 diff 空白检查通过。

本批仅接口，没有新增运行时读取或呈现证明。EX04 必须在真实 book client 上绑定 token，在实际显示后登记回执；普通 snapshot / 广播不得携带其他窗口可用的 token。用户查看不得生成模型来源租约。下一批实现事件持久化、节奏、原文 / 隐私路由与来源退役。未调用模型、外部服务、安装或发布；回退使用新 revert，并先处理后续消费者。

## 审阅
