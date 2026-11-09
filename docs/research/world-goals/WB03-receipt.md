# WB03：日志兼容与生活服务

状态：本批完成，2026-11-10。主进程已使用注册表；这是界面切换中的中间态，0A 产品验收尚未完成。

## 基线与范围

- 仓库/worktree：Love, College & Agent / `D:\lca-workspace\worktrees\lca-world-0a`，分支 `codex/world-0a`。
- 基线与前置：WB02 `ce48c58`，六包及构建启动检查通过；[前置回执](WB02-receipt.md)。
- 本批提交：`SELF`；标题“生活：出行与物品改用注册的地点，兼容旧日志”。
- 合同：[0A 第 4.6–4.8 节](../world-bubble-0a-access-point-20261109.md)、[执行路径 WB03](../world-bubble-goal-execution-path-20261109.md)。阶段 review 在 WB05 统一进行。

## 改动与兼容

- `life/schema.ts` 将日志接受格式与当前规范状态分开：历史只校验编号格式，加载不依赖包仍在；当前投影转换旧名并补 `local`、`local-rule`、来源版本 `0.0.0`。保存新增规范行，不改写旧行。
- `life/service.ts` 使用主进程注册表选择目的地和物品；新出行与取得物品记录来源版本。命令接受旧名，拒绝未知地点；无可散步地点时不创建出行。散步窗口、时长、每日 ID、取得阈值、提前返回及离线规则保持原样。
- `life/tools.ts` 从注册表产生工具枚举及中文说明；`life/reference.ts` 输出地点/物品名称和世界权威，保留虚构生活说明，不输出内部文件与哈希。
- controller 在地点、时段更新后计算当前外景和安全 world 投影；`index.ts` 向生活服务及模型投影传递同一个启动注册表，保留正式包的跳过策略。
- `shared/state.ts`、`commands.ts` 启用 WB01 已定义的合同。为了每批保持可编译，同步更新开发夹具、fake bridge 的必需来源字段，并提前让 SillItems、GiftShelf 通过 `book/life/world.ts` 取纪念品名称/线稿。没有放宽类型或强转未知物品；未知项保留在架子数据中，不画成别的东西。其余地点名/外景迁移与开发 world 夹具由 WB04 完成。
- `validation/life.ts` 断言新来源；`validation/backup.ts` 用生活服务实际生成一趟出行和一件物品再导出，核对恢复的全部记录，并验证恢复间隔不补算。
- 测试改动：`world-life.test.ts`、`life.test.ts`、`life-tools.test.ts`、`life-reference.test.ts`；旧输入测试显式使用兼容输入类型，未把旧夹具悄悄替换成新格式。

## 验收证据

证据根：`test-results/world-goals/WB03/`。均为隔离合成数据；Electron 探针使用真实 SQLite，但未连接真实模型或生成服务。

| 检查 | 结果 |
| --- | --- |
| `pnpm typecheck` | 退出 0；`typecheck-final.txt` |
| 19 个相关 TS/TSX 文件的 `pnpm exec eslint` | 退出 0；`lint-final.txt` |
| world-life、life、life-reference、life-tools、world-registry、world-contract、history-photos、room-projection 的 `pnpm exec vitest run` | 8 文件、79 项通过；`unit-final.txt` |
| `pnpm build` | 退出 0；`build-initial.txt` |
| `node scripts/probe-electron.mjs life` | 退出 0；`probe-life.txt`，取得来源、SQLite 重启保留、恢复间隔、旧提议过期、单次出发、到达日与离线去重均通过 |
| `node scripts/probe-electron.mjs backup` | 退出 0；`probe-backup.txt`，nonEmptyLifeRestored、lifeRestoreGapSkipped 及原有恢复/隔离/中断回滚检查均通过 |

存储与执行门槛：

- 三组旧生活状态加载后保留文件原字节前缀；混合的新旧整本日志可再次解析，重启后状态相同。已存在的来源字段原样保留。
- 缺失地点可启动、保留原编号和来源、当前外景为空；新提议拒绝，模型显示“别处”/“纪念品”。缺少来源且无法识别的旧记录使用 `lca.legacy-unknown@0.0.0`，不猜测第三方包归属。
- 1000 天通过生活服务的实际自动出发、返回和取得流程；选择及 outing ID 的完整输出 SHA-256 为 `d0f07eff4343d4dee66afaf20a79da8dd2825df010ee7a45760462efcd8193cd`，与冻结旧算法一致。每次恰好一个物品，ID 仍为 `item:` 加 outing ID。
- 旧名 `shore`/`coast`/`bookstore` 调用成功；工具枚举等于注册表。未知地点和空注册表有拒绝案例。
- 历史照片对旧/新格式均只选当日、在线、完整返回；提前结束、离线、前一日均不拍，重复核对不重拍。room 的 `catalog.json` 保留规范来源及未知物品，不删数据。
- 主进程快照测试跨时段更新外景，返回房间后外景为空。完整 UI 与截图留在 WB04/WB05，不能用本批静态检查宣称画面已验收。

## 自审、失败与回退

- 执行模型自审：检查规范化未进入 journal 逐行读取器、来源沿取得链复制、main 使用同一注册表、所有内部保存通过规范 schema。此自审不冒称独立审阅。
- 初次类型检查揭示开发夹具、旧输入测试及两个纪念品消费者缺少新字段，已按上述范围迁移。两项初次新测试误用了“书店”名称和不存在的 controller.changed，修正为旧文案“旧书店”与实际 refresh 接口；初次 lint 的三个未使用变量已移除。失败日志保留在本批目录。
- 本批没有修改图片、日用数据或实际存档。工程回退使用独立提交；新增规范日志不能保证由旧二进制读取，真实部署前应保留数据备份，不能为回退清空或改写历史。本批尚未部署到日用环境。
- 下一批：WB04，完成所有地点名、外景、纸条、日程/开发工具和开发安全投影，再比较冻结截图。

## 审阅
