# EX01：固定 DSH 升级与兼容验收

状态：本批完成，2026-11-10；提交 `SELF`。LCA / `codex/world-extensions`，worktree `D:\lca-workspace\worktrees\lca-world-extensions`；base / 前置 WB08 为 `f90e7b1417dbb413089528baef8c773fd4b6f344`。从已验证的 0B 堆叠新阶段分支，未移动协调检出 `codex/world-places`。执行模型完成工程自审；独立审阅栏仍留空。

## 目标与实际改动

`dsh/runtime/{package.json,package-lock.json}` 从官方 npm `@deepseek-ai/dsh@0.2.1-rc.2` 升为精确的 `0.2.2-rc.1`；锁内 320 个 DSH 包同版，Cordis 为 `4.1.0`，pnpm 仍 `11.24.0`。未改参考仓库或跟随 latest。官方元数据保存在 `test-results/world-goals/EX01/npm-dsh-0.2.2-rc.1.json`；来源为 [npm 版本元数据](https://registry.npmjs.org/@deepseek-ai/dsh/0.2.2-rc.1)。锁文件改变 378 个包位置，其中 328 个在 `@deepseek-ai` 下；其余为随上游要求重新解析的传递依赖，逐项见 `dependency-diff.json`。这是有锁定结果的升级，没有保留浮动安装结果。

`dsh/lca-bridge/index.js` 适配公开 API：新版本的 `installModelSelection(agentCtx)` 只提供切换提示，旧的第二参数不会再改变模型；实际选择改用 `agent.model.select()`。初始路由在 followup 入队前记录，工具交接、状态确认及思考档位更新在合法边界记录；`session/event` 只观察，不递归追加选择事件。foreground/Worker 路由约束保持，steer 不重置当前路由。`cordis.patch.yml` 移除上游已合并到控制包的旧 list_agents 独立行，保留 LCA 的统一控制工具。

三个验收修订没有放宽成功条件：

- `scripts/dsh-bridge-check.mjs` 捕获验证器异常并在每场之后写报告，缺产物仍失败，避免一次缺文件异常丢失此前结果。
- `scripts/dsh-extension-check.mjs` 将生成到独立 TEMP 的 ESM 夹具的 zod 指向本 checkout；`fixtures/dsh-extension-probe.ts` 从实际运行目录读取版本，去掉旧常量。
- `scripts/fixtures/work-execution.ts` 的决定查询与生产 `index.ts` 一致，使用 `authoredUserMessage(store.history(), id)`，保留跨日历史及重新继续过滤；原测试只查当天 records，使下一天所有旧决定失效。

没有改变 LCA 对外协议，因此不需要额外接口批。`dsh/profile.mjs` / profile.js 的大小写路径正规化规则经新运行时实测仍适用，无需改写。

## 源码与原生合成验证

命令均从本 worktree 执行；最终检查退出 0。日志统一位于 `test-results/world-goals/EX01/`，更大的合成 profile 位置由对应日志记录。

| 检查 | 结果 | 日志 |
| --- | --- | --- |
| frozen pnpm、setup Electron、native rebuild | Node 24.14.0 / pnpm 11.24.0 / Electron 44.7.0，独立依赖 | `install.txt`、`electron-setup.txt`、`native-setup.txt` |
| runtime npm ci / 裁剪 / 许可 | 不跑安装脚本；519 个许可条目、12,461 文件、153,958,828 字节，UNKNOWN 为 0 | `runtime-setup.txt`、`runtime-inventory.json` |
| typecheck / 全仓 lint / 最终变动夹具 lint | node/web 与静态边界通过 | `typecheck-final.txt`、`lint.txt`、`fixture-lint-final.txt` |
| pnpm test | 154 文件、1140 测试通过；2 文件、8 项显式配置 PostgreSQL 测试跳过 | `unit.txt` |
| `dsh-bridge-check.mjs` | 30/30，无跳过；大小写改变的 DSH_ROOT、原文/引用退役、冷恢复、额度/信任/拒绝、模型交接、压缩与重新继续 | `bridge-final/report.json`、`bridge-final.txt` |
| `dsh-family-check.mjs` | 最终 15/15；成员准入、旧授权撤销、跨项目、深层/冷恢复、manager 边界 | `family-final.txt` |
| `dsh-collaboration-check.mjs` | 12 项；只读投影、任务/来源退役、容量、迟到与冷恢复 | `collaboration-native.txt` |
| `dsh-extension-check.mjs --electron` | 11 项；启停/安装/移除、实际激活、取消构建、丢失回执恢复不重放、保护核心 | `extensions-native-final.txt` |
| `work-execution-gate.mjs` | 24 项；两 Worker、前台可继续、补充/取消/去重、实际文件检查点、跨日同一工作、历史更正 | `work-execution-final.txt` |
| `smoke-model-capabilities.mjs` | 9 项；思考档位/输出上限/图片正反路径/热配置/重启/无凭据投影 | `model-capabilities.txt` |
| `smoke-model-routing.mjs` | 热主模型、跟随/独立隐私、失败关闭、旧隔离、校园合成链与重启通过 | `model-routing.txt` |
| `smoke-recontinue.mjs` | 8 项；实际裁切/新回合/冷启/存档和 04:00 拒绝 | `recontinue-native.txt` |
| `smoke-v12-recovery.mjs` | 7 项；前台与工作族、同操作核对、冷启不执行、显式新代次、非空恢复再次启动不重放 | `work-recovery-native.txt` |

## 包内验证与完整性

本地候选 `1.2.0-world.ex01.1` 放在 `D:\.lca-cache\packages\world-ex01-f90e7b1`。使用已核验运行时和 `node scripts/package-win.mjs --reuse-prepared-runtime`，显式独立输出目录，不复用公共打包暂存目录、不运行安装器、不发布。

构建基线是 WB08 加本批未提交改动，build-receipt 正确标记 trackedDirty；实现指纹为 `e6677817f34c59ddffd05a7d104ff96a6b0983010debd7f3e183a7bdd929daff`。构建后没有再改实现，回执和导航不计入此实现指纹。安装器大小 317,576,248 字节，SHA-256 `5e02633e50e806a653e24072b8a68741c6f0e46c8fa5592f126f8befb0fe57cb`；app.asar SHA-256 `92879a20cb4f9298bba7b29aac75848781c70241de52d60d74b6ce9a8c84aefc`。

逐文件比较：12,460 个随包 runtime 文件与已准备目录完全一致，无新增或内容变更；bridge 全部文件和生成许可文件一致。打包器省略 pnpm/undici 内一个 0 字节 `.gitkeep`，仅对该精确空文件记录例外，不使用点文件通配忽略。首次差异报告及最终逐文件报告均保留。

`node scripts/smoke-continuity-package.mjs` 对同一包内 EXE 实际执行 SQLite、连续性原生探针、记忆与工作恢复四组，全部通过。包内 native DuckDB/SQLite 与许可资源在场；恢复场景包含实际非空私人存档及第二次冷启。证据在 `package-gates.txt`、`package-gates/package-a6d197e6-09f1-4fcc-b0a6-a0ce892d42e9/report.json`。这不是实际安装/升级验收，也不是 QA01 的最终组合候选。

精确锁、运行时/许可、包体哈希及机器可读摘要见[EX01 证据](../evidence/world-ex01-runtime-20261110.json)。

## 失败、自审和回退

首次全桥检查在 `state-text-handoff` 缺实际 note.txt 时失败；原生模型请求证明仍用 mock-chat。`state-initial.txt` 保留定位报告，按上游实际 API 适配后，八项定向回归和最终全 30 项通过。没有让“已切换”的工具通知代替实际模型/文件证据。

`work-execution.txt` 的跨日失败在未修改的 0B / 旧运行时上也复现，保存在 `work-execution-old-runtime.txt`；修正的是夹具遗漏的生产历史查询。TEMP 中 zod 解析失败保留在 `extensions-native.txt`，修正依赖定位后同一 Electron 路径通过。`package-integrity.json` 的唯一缺项是已核实的空 `.gitkeep`；最终报告为 `package-integrity-final.json`。失败记录未删除或覆盖。

自审确认：新模型选择在请求准备之前生效，日志通知不递归写；工作/前台和原文隔离不降级；固定制品、许可、包内原生依赖均有实物证据。所有服务、模型、凭据及资料为本机合成，未调用真实模型/学校/邮箱/付费生成；未访问日用数据、安装或发布。未声明自然语言质量、第二台 Windows 或长期日用通过。

最终 diff 空白检查通过；5 份改动 Markdown 的 108 个本地链接无缺失；提交前实现指纹仍与包内验收记录相同。

可用新增 revert 回退代码和锁文件；0B worktree 保留旧运行时。新 DSH 会写 model/selection 及新版本投影，不能承诺旧二进制读取升级后 profile；回退应用数据时使用升级前独立备份，不删改原日志。下一批 EX02 定义通用桥合同，再接生命周期和消费方；第三方包尚未获新的主进程执行权限。

## 审阅
