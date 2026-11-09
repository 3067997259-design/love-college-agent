# EX03-I1：Cordis 注册与内部生命周期传输

状态：本批完成，2026-11-10；提交 `SELF`。LCA / `codex/world-extensions`，worktree `D:\lca-workspace\worktrees\lca-world-extensions`；base / 前置 EX02 为 `29113d0b5ec6fadb0ba86f8182488b3b558951cf`。执行模型工程自审，独立审阅留空。

## 缺口与改动

EX03 读取固定 DSH 0.2.2-rc.1 / Cordis 4.1.0 的本地公开源码时确认：原 `DshExtensionRequest` 仅有包管理和 skills，不能传递主进程绑定的租约、配置和撤销。EX02 已定义领域消息，但尚未定义 `ctx.lca.register(adapter)` 的进程内签名。按接口独立提交约定插入本批，不在生命周期实现中混入协议变更。

- `src/shared/extension-runtime.ts`：private binding / finite config、prepare / activate / revoke / inspect / request、固定回复与相关 ID；`ExtensionAdapter` / `ExtensionActivation` / `ExtensionCordisService` 的进程内类型。
- `src/shared/dsh-extensions.ts`：可选 v2 安装制品描述、bridge 管理动作、可选实际状态 / 配置 schema / bridge 回复。保留原请求和字段含义。
- `src/shared/index.ts` 仅 type 导出；`tests/unit/extension-runtime-contract.test.ts` 两项多反例合同测试。
- [桥合同](../../extension-bridge.md)、执行路径和批次台账记录新增 I1。

租约的所有者从主进程 / 实际 Cordis fiber 绑定，注册 API 不接受调用者自报身份；active 必须有全部 required 能力且不超声明。准备阶段不能带业务租约。未知字段、错类型 / 越界 / 缺必填配置、跨实例或代次绑定拒绝。函数、清理回调和 AbortSignal 不能进入 JSON 消息；原文仍走 EX02 私有路径。

## 验证与限制

输出在 `test-results/world-goals/EX03-I1/`。`pnpm typecheck` node / web 通过；四份变动代码 / 测试 ESLint 通过；运行 runtime-contract、extension-contract、dsh-extensions 三文件共 22 项通过，均退出 0。`git diff --check` 与 Markdown 本地链接通过。首轮 typecheck 也通过，保留 `typecheck-initial.txt`。

源码依据：固定运行包 `@deepseek-ai/dsh-plugin-manager/lib/index.js` 的 listPlugins、setPluginEnabled、setBundleEnabled、installBundle；`@deepseek-ai/cordis/lib/index.js` 的 Service / fiber.dispose；`@deepseek-ai/cordis-plugin-loader/src/config/entry.ts` 的 entry 所有者。没有修改这些上游制品，也没有依赖未验证的 latest API。

本批只定义接口；尚无新的配置写入、IPC 消费、包加载或资源停止证据。未调用模型 / 真实服务、未安装 / 发布。下一批 EX03 必须用实际 Cordis 和两个本地合成包证明部分启动回滚、代次撤销、依赖与指纹约束及共享进程回收。可用新 revert 回退本批；后续有消费者时先处理依赖。

## 审阅
