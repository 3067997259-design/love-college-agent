# IM02-I1：制品私有传输封套

状态：接口完成，2026-11-10，提交 `SELF`。LCA / `codex/world-artifacts`，worktree `D:\lca-workspace\worktrees\lca-world-artifacts`，base / 前置 IM01 `be23751b60dacfe181424038552ae89952080a48`。执行模型工程自审，独立审阅留空。

IM02 消费检查发现：IM01 已定义独立制品请求 / 结果，既有 `ExtensionRuntimeControl` / `ExtensionRuntimeReply` 还不能承载。按接口单独提交约定补入此批，避免在宿主实现提交里扩展公开封套。

`extension-runtime.ts` 新增严格的 `artifact-request` 控制及可缺省的 `artifactReply`。它们沿用 IM01 有限 schema，普通 `request` / `reply` 不接受制品家族；同一回包不能同时携带两个家族的结果。旧封套可缺省新字段。`DshExtensionRequest` 原有 bridge 类型自动引用该新增控制，不另造 renderer 或普通模型 RPC。

两文件 11 项合同测试通过，含新封套正例、错槽 / 混合槽拒绝、任意路径拒绝和旧封套兼容；日志 `test-results/world-goals/IM02-I1/contracts-final.txt`。变动 TS ESLint 通过，`lint.txt`；最终 node / web 类型检查见 `typecheck-final.txt`。Markdown 链接 / diff 检查见同目录 `links.json` / `diff-check.txt`。

本批未启用 handler、adapter、供应者能力、图片生产或书页命令。独立环境的固定 DSH 准备也已完成（安装脚本关闭，519 个许可条目、12,461 文件、UNKNOWN 为 0），日志在 `test-results/world-goals/IM02/runtime-setup.txt`；它是 IM02 环境准备，不是接口运行验收或真实服务证据。没有真实模型 / 生成 / 学校服务、安装或发布。

IM02 从本接口继续：两侧分别核验当前 scope / 实例 / binding / lease / 方法能力 / hash，再调用具体受限处理器。回退为新增 revert；消费方接入后按依赖倒序处理。执行路径已把本批插入 IM01 与 IM02 之间。

## 审阅
