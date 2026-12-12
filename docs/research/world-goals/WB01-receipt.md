# WB01：0A 接口与改动前基线

状态：本批完成，2026-11-09；生活服务和 renderer 尚未接入新合同。

## 基线与范围

- 总目标：[串行执行路径](../world-bubble-goal-execution-path-20261109.md)顺序 1–12，用户已授权整段队列按阶段 review、按批提交。
- 本批具体合同：[0A 执行计划](../world-bubble-0a-access-point-20261109.md)第 4 节与第 5 节第 1 提交。
- 仓库：LCA；分支 `codex/world-0a`；独立 worktree `D:\lca-workspace\worktrees\lca-world-0a`。
- Base：`ada605435d8b754d67509c672375bd5b552bf68e`。主检出保持原分支；已有 worktree 与日用数据未参与测试。
- 本批提交：`SELF`，标题“接口：世界接入点的地点、包清单与生活记录类型”。使用 `git log --diff-filter=A --format=%H -- docs/research/world-goals/WB01-receipt.md` 解析。

## 实际改动

| 文件 | 交付 |
| --- | --- |
| `src/shared/world.ts` | 四种 authority、世界/包来源、内容包、地点、素材、严格投影和规范生活记录类型；唯一旧名对照含 shore |
| `src/shared/world-schema.ts` | v2 纯内容清单、路径、地点/物品命名空间约束、素材 schema；旧输入与规范输出的独立 schema |
| `src/shared/state.ts`、`src/shared/index.ts` | 导出新合同，预留安全 world 与当前 awayArt 字段；原生活接口仍供未迁入消费方使用 |
| `tests/unit/world-contract.test.ts` | 清单/路径/来源/素材的拒绝案例，旧记录与未知地点可读、room 边界、公共类型一致性 |
| `tests/fixtures/world-0a/baseline.json` | 改动前源码指纹、18 组外景参数、1000 天选址的身份/日期范围与输出 hash |
| `tests/fixtures/world-0a/legacy-life.json` | 按旧 schema 校验的三份合成生活状态，含 coast/swing/bookstore、shell/leaf、外出/返回/提前结束/离线 |
| `scripts/capture-world-0a.mjs` | 用本机 Chrome 和独立 Vite 端口留存三组 UI 基线；无浏览器下载和真实服务 |
| 本回执、`world-goals/README.md` | 本批证据、后续状态及 D1 用户决定 |

## 检查与基线证据

| 命令/检查 | 结果 |
| --- | --- |
| `pnpm install --frozen-lockfile` | 退出 0，561 个依赖，锁文件未变 |
| `pnpm setup:electron` | 退出 0 |
| `pnpm rebuild:native` | 退出 0，当前 checkout 的 better-sqlite3 构建完成 |
| 改动前 `pnpm typecheck` | 退出 0 |
| 最终 `pnpm typecheck` | 退出 0；`test-results/world-goals/WB01/typecheck.txt` |
| `pnpm exec vitest run tests/unit/world-contract.test.ts tests/unit/away-art.test.ts tests/unit/life.test.ts` | 3 文件、34 项通过；`test-results/world-goals/WB01/unit.txt` |
| 对本批 6 个 TS/MJS 文件运行 `pnpm exec eslint` | 退出 0；`test-results/world-goals/WB01/lint.txt` |
| `node scripts/capture-world-0a.mjs` | 退出 0，3 张截图；页面运行异常与 HTTP 错误均为空 |
| 接口自审 | 新代码不读注册表或文件、不写生活记录、不启动执行；没有调用方切换或旧 schema 收紧 |

首次改动后类型检查发现测试对异构 JSON 数组使用 flatMap 时的 TS2322/TS18046；改为逐份记录检查，随后类型检查和 34 项单测通过。未改生产合同以迎合该测试类型错误。

截图位于此 worktree 的 `test-results/world-goals/WB01/baseline/`，未提交图片：

- `coast-day.png`：白天海岸，纸条“去海边走走”。
- `swing-night.png`：通过开发场景“换时段”进入夜间秋千，核对 `data-art="swing-night"`。
- `sill-shell-leaf.png`：叶子和贝壳均可见；位置分别为 `(37.6%, 54.7%, -4deg)` 和 `(43%, 54.7%, 3deg)`，名称与来源记录在 `screenshots.json`。已查看三张图片。

`baseline/walks-1000.json` 保存 1000 天旧算法输出；其 SHA-256 为 `d0f07eff4343d4dee66afaf20a79da8dd2825df010ee7a45760462efcd8193cd`。`baseline/call-sites.txt` 保留原计划要求的调用方搜索，WB03/WB04 继续按这些位置迁入。

## 最小实现决定与后续

- 保留 `item` / `kind` 字段名，新规范写入的值是纪念品编号；避免新旧字段双轨。旧输入允许缺省来源，新输出要求 worldId/authority/source 全部存在。
- 新合同以独立类型引入；原 LifeView 在消费方迁入前保持可编译。WB03/WB04 使用已定新合同替换旧入口，不能把本批称作产品行为已切换。
- `file` 与 `builtin` 在 schema 中互斥；file 的“暂不支持”拒绝属于 WB02 解析器。
- 路径在原 v1 规则上额外拒绝控制字符，避免作为文件边界输入时出现歧义。
- 用户已在本会话确认 D1：允许按作息和当前活动婉拒或改期出行建议，并说明原因。该决定用于 WB06–WB08，不改变 0A。
- 下一批：WB02。0A 四项目标和七项不变条件尚待 WB03–WB05 的实际消费方与阶段验收。

## 审阅
