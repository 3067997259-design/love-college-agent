# WB02：六个内置地点包与主进程注册表

状态：本批完成，2026-11-09。注册表已在启动时校验并保存在主进程；生活服务与 UI 尚未使用它。

## 基线与范围

- 分支/worktree：`codex/world-0a` / `D:\lca-workspace\worktrees\lca-world-0a`。
- 前置 WB01：`10f6256`，接口与基线检查通过；[前置回执](WB01-receipt.md)。
- 本批提交：`SELF`；标题“世界：内置地点包与注册表”。
- 合同：[0A 第 4.3–4.5 节](../world-bubble-0a-access-point-20261109.md)与[执行路径 WB02](../world-bubble-goal-execution-path-20261109.md)。

## 实际改动

- `packs/builtin/`：六个 `lca.place.*` 目录，每包均有 `manifest.json`、`place.json`、`assets.json`。名称、纸条、物品名称和六幅已采用外景参数从旧实现原样搬入；图片未移动、未修改。
- `src/main/world/registry.ts`：纯数据解析，完整文件清单检查，整包验证后原子注册，按地点/纪念品查询，稳定散步顺序、时段取图和安全 world 投影。
- `src/main/world/builtin.ts`：Vite raw glob 将所有文件收进主进程构建；包括隐藏目录，以便拒绝夹带代码，读取过程不会执行包内容。
- `src/main/index.ts`：提前装配注册表。开发/未打包运行和测试严格报错；正式安装包逐包跳过并记录固定诊断，不把原始解析异常送到日志。
- `tests/unit/world-registry.test.ts`：正常注册、18 组外景、实际 PNG 哈希、旧算法映射、第七包、边界拒绝和整包回滚。

## 验收证据

证据根：`test-results/world-goals/WB02/`。

| 检查 | 结果 |
| --- | --- |
| `pnpm typecheck` | 退出 0；`typecheck-final.txt` |
| `pnpm exec eslint src/main/world src/main/index.ts tests/unit/world-registry.test.ts` | 退出 0；`lint-final.txt` |
| `pnpm exec vitest run tests/unit/world-contract.test.ts tests/unit/world-registry.test.ts tests/unit/away-art.test.ts` | 3 文件、40 项通过；`unit-final.txt` |
| `pnpm build` | 退出 0；`build-final.txt`，main/preload/renderer 均成功 |
| 构建内容核对 | 六个包 ID、包内 manifest 路径和注册初始化调用在主进程产物中；`bundled-json.json` |
| `node scripts/probe-electron.mjs journal` | 退出 0；`journal-startup-final.txt`：restartReplayed、staleCacheRebuilt、missingCacheRebuilt、rawExcluded、scopeIsolated 全部 true |

具体检查：

- 六包注册；每幅 PNG 的实际 SHA-256 与包、旧美术 manifest 一致；全部 18 个地点/时段结果与 WB01 冻结参数一致，morning 按 day 处理。
- walk 顺序为秋千、海岸；在冻结的 1000 天输入上，注册表选择与旧算法的完整输出 hash 一致。这证明注册表顺序，生活服务实际选址仍由 WB03 验证。
- 第七个码头测试包无需修改核心枚举即可查询和投影；正式六包不增加可散步地点。
- 拒绝 entry/dsh/service、大小写代码扩展名、隐藏目录脚本、越界路径、非 JSON 文件、清单目录不匹配、命名空间越界、缺图、坏哈希、非法 builtin 权限和尚不支持的 file 资产。
- 重复地点的后一个包整体被拒，连其中未冲突的额外地点也不会部分进入注册表；生产模式回调只含包 ID 和固定错误码。
- 查询返回独立数据，不能通过修改返回对象篡改注册表；安全投影没有文件路径、sha256、packVersion 或执行内容。本阶段只承认 `local`，其他世界查询不会串到本地地点。

## 决定、自审与剩余范围

- 包清单文件命名为 `manifest.json`；0A 包只允许 JSON 文件。预留 file schema 仍不代表可安装资产已支持。
- `index.ts` 的启动装配提前放在本批，以真实构建和 Electron 启动证明 JSON 确实被收进主进程；没有提前切换生活、工具或 UI 行为。
- 自审读取当前 Vite 实现后确认 glob 默认不含隐藏目录，已开启 exhaustive 并补隐藏脚本拒绝案例，最终检查在该修订后执行。
- 普通单测证明开发/正式模式分支，源码 Electron 探针证明构建启动；未据此宣称安装包或第三方安装功能已验收。
- 下一批 WB03：旧日志读入规范化、新记录来源、注册选址、工具与主进程快照。阶段 review 在 WB05 统一完成。

## 审阅
