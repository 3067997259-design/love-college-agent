# WB03-R1：当前外景按世界身份隔离

状态：修订完成，2026-11-10。基线 `503de20fbe9457fe0393c9f841dfe609dc75df66`，同一 `codex/world-0a` worktree。本批为 `SELF`，不修改 WB03 的提交历史。

WB04 联审发现：注册表已支持 worldId 查询隔离，WB03 的 controller 调用却只传地点和时段。若历史夹具中的其他世界复用本地地点编号，快照会误选本地外景。现在从当前 away 记录取 worldId 并传入注册表；本地六处及未知地点行为不变。

范围仅为 `src/main/bridge/controller.ts`、`tests/unit/world-life.test.ts` 和本回执。WB04 正在进行的 renderer 文件不包含在本提交。

验收：`pnpm exec vitest run tests/unit/world-life.test.ts` 的 12 项通过，`pnpm exec eslint src/main/bridge/controller.ts tests/unit/world-life.test.ts` 退出 0。输出在 `test-results/world-goals/WB03-R1/`。新案例用 `remote.fixture` / `external-observation` 和本地同名海岸，验证保留历史身份、模型显示“别处”、当前外景为空；没有连接外部服务。

执行模型自审确认 worldId 来自当前出行，并在地点、时段更新后参与取图。回退只需撤销本提交；未迁移日志或修改日用数据。WB04 接着以本修订为基线，WB05 统一复验全部静态、源码 Electron 与视觉门槛。

## 审阅
