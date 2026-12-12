# EX03：DSH 包生命周期与配置

状态：本批完成，2026-11-10；提交 `SELF`。LCA / `codex/world-extensions`，worktree `D:\lca-workspace\worktrees\lca-world-extensions`；base / 前置 EX03-I1 为 `3cf5726f243935b16c27a36490194a273d1a313c`，EX02 为 `29113d0b5ec6fadb0ba86f8182488b3b558951cf`。本批是执行模型工程自审，独立审阅留空。用户已授权顺序 1–12 串行推进，下一批为 EX04。

## 范围与实现

主进程检查完整制品、精确版本 / 能力 / 依赖 / 独占槽和有限配置；代码只在固定 DSH 0.2.2-rc.1 / Cordis 4.1.0 中执行。复用官方包安装、启停和移除管理器，没有新建 LCA 模块加载器或模型循环，也未修改上游运行包。

- `dsh/lca-bridge/v2-files.js` 与 main 的 `extension-package.ts`：全部普通文件 SHA-256、大小 / 路径 / 链接 / 凭据文件拒绝，严格补丁和本地依赖预检。新增精确 `yaml@2.9.1`，用于主进程读取声明式补丁；版本与固定 DSH 一致。
- `extension-catalog.ts`：主进程私有配置、稳定实例、启动前递增 generation、owner / 数据根绑定、依赖顺序、启动失败隔离。配置信息不进入书页或普通事件。
- `v2-service.js`：真实 Cordis fiber 归属、prepare / activate、暂存贡献、逆序 disposer、停止前撤准入、旧代次与迟到结果拒绝、有界清理及共享 DSH 回收状态。
- main host / DSH bridge / 管理服务：私有 IPC、24 小时租约及到期撤销、离线无脚本安装、默认停用、停依赖前撤下消费者、停用后升级、丢失回执按原 ID 核对。停止未确认时不假称 disposed；启动失败隔离阻止重复自动装载。
- 原有插件页：原生 JSON 配置导入、显示实际阶段、配置操作期间锁定后续按钮、启用时禁止改配置、区分保存意图 / 实际激活 / 需重启。旧 DSH bundle 和 v1 主进程插件原入口保留。

EX03 仅实现生命周期及 `tools`；其他能力不授予，调用明确返回不支持。事件 / 原文为 EX04，决定 / 日程为 EX05，产物 / 供应者为 IM01–IM02。纯内容包安装留给 PK01–PK02。本批未混入新的 shared 接口。

## 验证与证据

汇总与文件指纹见 [EX03 evidence](../evidence/world-ex03-20261110.json)。日志在 `test-results/world-goals/EX03/`，下列命令均退出 0：

| 层级 / 命令 | 结果 |
| --- | --- |
| `pnpm typecheck` | node / web 通过；`typecheck-accepted.txt` |
| `pnpm lint` | 全仓通过；`lint-accepted.txt` |
| 九文件定向 Vitest | 64 项通过；`regression-final.txt`。合同、配置 / 制品 / 依赖负例、失败隔离、旧管理、host、profile、root host 与 skills |
| `pnpm build` | main / preload / renderer 构建通过；最后一次 `build-book-fix.txt` |
| `test:extension-cordis` | 5 项真实 Cordis / 合成资源检查，含迟到结果、反复激活、部分发布失败与清理超时；`cordis-final.txt` |
| `test:extension-runtime` | 最终 12 项生产 main + 官方 DSH 管理器 + 两个本地合成包；`runtime-accepted.txt` |
| `test:dsh-extensions` | 11 项旧包回归，含另行构建批准、取消、IPC 回执丢失冷恢复、核心保护；`legacy-runtime.txt` |
| `smoke-extension-v2.mjs` | 4 项实际 Electron 书页检查；`book-v2-recovery.txt`，原生配置导入、意图与激活分离、配置锁定、停用与移除 |
| `dsh-bridge-check.mjs reference allowance state-foreground` | 3 组合成核心回归通过；4 次本机脚本模型请求，额度拒绝场景在调用模型前停止；`core-chat.txt` |
| Markdown 本地链接、`git diff --check` | 通过；`links.json` |

最终真实 DSH 隔离目录为 `D:\.lca-cache\tmp\lca-v2-runtime-48jpFD`；包括 `evidence.json`、`progress.json`、`program-hashes-before.json`、`program-hashes-after.json`。安装 / 升级 / 卸载前后，LCA `src` / `out`、桥、固定 DSH、package / lock 合计 **13,337 个文件 / 链接记录完全一致**。安装器、日用存档和主检出均未接触。两个 npm 包名 / ID 没有对应核心分支；同一路径验证 dependency-first 激活、consumer-first 撤回、真实工具数、部分失败回滚、旧 generation 拒绝、启动失败隔离后不重试、清理挂起后的整进程回收。

Cordis 证据 `D:\.lca-cache\tmp\lca-v2-cordis-cDRvNd` 使用合成资源并核对影响 3 个会话的投影；完整 DSH 探针无 agent 会话，停止超时准确报告 0，二者不互相冒充。旧包证据 `D:\.lca-cache\tmp\lca-extension-probe-MWBQMf`。书页截图和回执为 `test-results/extension-v2-723b9708-69fc-400b-a07f-744e1d6153f1/`；执行模型实际查看了 `pending.png` / `active.png`，配置值未出现在快照或 DOM，待重启与实际激活可区分。

## 失败保留与自审修订

1. 最初离线添加 YAML 因缺本地元数据失败，保留 `yaml-install.txt`；随后精确版本安装成功，未执行安装脚本。锁文件只增加该依赖及关联 peer 解算路径。
2. Cordis 初版夹具用了不存在的 `ctx.stop()`，随后实际 fiber 校验暴露代理对象 identity 与 live UID 的差别。保留 `cordis-initial/second/loader/trace/owner.txt`，改为实际 registry entry + fiber UID、真实 Loader disposer；最终 5 项通过。
3. `runtime-reviewed.txt` 的共享 DSH 重启后状态仍为 failed：主进程错误沿用了旧进程缓存。修正为以新进程列表 / 当前实例代次为准；`runtime-recovery.txt` 11 项通过，新增失败隔离复验后最终为 12 项。
4. `book-v2.txt` 首次窗口检查未完成，未取得其主进程异常细节，根因未确定；核对夹具缺少独立 Windows 用户的标准目录，补齐后能够进入实际书页。`book-v2-diagnostic.txt` 继而发现配置已经写入但列表核对仍进行中，界面允许太早点击启用，主进程按 busy 拒绝。修正配置操作的处理中投影，保留失败快照 / 截图，`book-v2-recovery.txt` 四项通过。
5. 首轮全仓 lint 报夹具 `prefer-const`，保留 `lint.txt`。最终夹具确实重建 main 服务验证回执恢复，最终 lint 通过。

自审另修正：仅授予宿主和适配器共同支持的能力；prepare / activate 未完成时不误撤即将使用的租约；停止命令不先等待列表读取；完整停机逆序清理消费者；同一已结束启用操作不能经再次核对重新启用；启动失败隔离保留意图且不阻断无关包；新包 ID / npm 名称不能在升级中替换身份。失败材料未覆盖为通过结果。

## 限制与回退

v2 代码仍是用户批准的可信 DSH 主机代码，Cordis 回收保证针对遵守注册 / disposer 合同的贡献，不是对任意 JavaScript 的进程沙箱。首次安装器只接收已 vendoring 的普通相对导入及固定运行时 peer，不负责从 npm 下载未知依赖。当前配置使用有限 JSON 导入，事件等端口尚未启用。

私有配置位于现有备份 allowlist 之外，导出不会携带配置 / 可执行租约 / 候选代码。没有改私人存档格式或把旧历史中的授权恢复为有效授权。本批只有源码、合成服务、Electron 与包管理证据；未运行真实模型 / 邮箱 / 学校 / 付费生成，未安装 Windows 应用或发布，未声称真实服务质量、第二机或长期日用通过。

回退应先停用所有 v2 包并重启，确认官方 profile 已移除启用选择，再新增 revert。不可直接用没有 v2 启动预检的旧桥打开仍启用 v2 行的 profile；需要回退数据时使用本批之前独立副本，保留失败账本与事实，不删除未知目录。下一批 EX04 使用本批生命周期与租约接入事件、原文、隐私和来源退役。

## 审阅
