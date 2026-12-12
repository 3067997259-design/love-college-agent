# IM01：受控制品与供应者任务接口

状态：接口完成，2026-11-10，提交 `SELF`。LCA / `codex/world-artifacts`，独立 worktree `D:\lca-workspace\worktrees\lca-world-artifacts`。前置 / base 为 EX05 `e66a36915e20b8db5611b0a549435832288b9449`。工程自审由执行模型完成，独立审阅留空。

本阶段从前一批工程自审基线堆叠新分支，保留原 `codex/world-extensions` 和协调检出；`codex/world-places` 仍为 `ada605435d8b754d67509c672375bd5b552bf68e`。这是已授权队列的执行基线，不冒称协调者已经独立审阅或集成。未移动其他分支、归档或历史。

## 接口与边界

新增 [artifact-providers.ts](../../../src/shared/artifact-providers.ts) 和[合同说明](../../artifact-providers.md)：

- 不带任意路径 / URL 的 ref、offer、已验证 descriptor；有限 MIME、64 MiB 总大小、1 MiB 私有块、SHA-256、来源 / scope / origin。`worldEffect: none` 明确制品不能改写世界事实。
- 供应者声明、宿主 binding、显式选择 revision；类别与 MIME 一致。注册不自动选用、pending 不等于完成、output offer 不等于宿主已验证产物。
- 任务 / generation / 原操作 ID 与 requestHash、输入授权、来源、期限、额度预留、输出限制。`reserved`、发送意图、pending、ready、失败 / 取消与 unknown 分开；发送后不因取消等待 / 超时返还预算，不重发未知请求。
- 主进程编译的缓存键覆盖作用域、稳定供应者绑定、输入 / 参数摘要和确切 visit；新运行代次可读已验证缓存，但不接纳旧任务迟到响应。静态回退只用于表现，交付文件不能用回退冒充完成。
- 单独的 adapter artifact 请求家族、可选 Cordis activation / adapter 方法、可选 `AppSnapshot.artifactProviders` 和用户 `readArtifact`；书页选择 / 取消 / 核对 / 隐藏 / 显示合同。没有 renderer prompt、预算自报或写路径命令。

本批只改 shared、合同测试、文档和回执；没有主进程 / preload / renderer 消费实现，也没有把新能力加入 `IMPLEMENTED_EXTENSION_CAPABILITIES`。已声明命令仍由当前运行时拒绝。秘密仍留主进程，私有生成输入和字节不进入通用快照或普通工具结果。既有礼物、TTS、校园 `ArtifactStore` 保持原协议；新类型存在不等于这些流程已经迁入。

## 验证

日志在 `test-results/world-goals/IM01/`：

| 检查 | 结果 |
| --- | --- |
| 独立 `pnpm install --frozen-lockfile` | 退出 0，`install.txt`；新 checkout 独立依赖 |
| `pnpm setup:electron` / `pnpm rebuild:native` | 均退出 0，`setup-electron.txt` / `native-setup.txt`；仅环境准备，不算运行时功能验收 |
| 定向 Vitest | 2 文件 22 项通过，`contract-accepted.txt` |
| node / web typecheck | 最终通过，`typecheck-accepted.txt` |
| 全部变动 TS 的 ESLint | 通过，`lint-final.txt` |
| 本地 Markdown 链接 / diff | 提交前记录在 `links.json` / `diff-check.txt` |

8 项新合同测试覆盖有限字节 / MIME / 来源、任意路径 / URL / 执行内容拒绝、声明不能冒充已选用 / 已完成、无选择不启动、预算身份绑定、scope / 缓存 / visit 一致、交付不能回退、未发送取消与未知效果、不得伪称退款、私有 request / grant 当前实例绑定、块长度和有界投影。既有 14 项扩展合同与兼容测试仍通过。未为纯接口重复全仓重型流程；IM02 将做消费方和组合验收。

首轮 `contract-initial.txt` 有 4 项失败：夹具写成 `local:campus`，不符合项目现有 worldId 规则。改用合法 `lca.local` 后 21 项通过；补充投影和命令负例后最终 22 项通过。保留失败日志，没有放宽世界身份规则。

## 实施决定与后续

采用独立的有限 artifact / provider 家族，避免把二进制 / 私有生成输入混进现有事件与原文普通回执；扩展代码仍在 DSH / Cordis，不新增执行引擎。64 MiB / 1 MiB 是本批保守上限，不是第三方 API 参数或真实费用承诺。调用额度默认是否开放仍由实际宿主决定，合同允许 0；IM03 的真实图片开关、预算、审图及生成次数仍须 D5 / 对应窗口。

IM02 必须实现：实际字节校验与存储、current scope / lease / source gate、明确选择、调用前持久预算、发送前后崩溃区分、unknown 原任务核对、取消 / 停用 / 迟到响应、缓存与回退、本地文件 / 图片 mock 双类复用。独立扩展账本的私人存档缺口继续跟踪；不能用类型检查或本批环境准备声称已解决。

没有真实模型 / 邮箱 / 学校扫描 / 生成服务调用，没有安装、发布或采用新美术。回退使用新增 revert；在 IM02 接消费前可独立撤销接口，接消费后须按依赖倒序回退并保留已有任务 / 制品 / 预算事实。

## 审阅
