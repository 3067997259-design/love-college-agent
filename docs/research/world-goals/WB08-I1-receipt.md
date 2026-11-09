# WB08-I1：生活工具的调用归属接口

状态：接口定义完成，2026-11-10；提交 `SELF`。仓库与分支为 LCA / `codex/world-0b`，base 为 WB07 `608bedc`（完整 SHA 由 `git rev-parse 608bedc` 解析）。WB08 接线自审时发现：`index.ts` 的 life.working 包含 `dshExecution.busy()`，因此正在执行 life_outing 工具的前台聊天回合也使自身被判忙。此前直接调用 life.dispatch 的测试没有覆盖这条真实 DSH 路径。

按执行路径“实现发现公开接口缺口先独立接口批”的约定，增加 `src/shared/world-visits.ts` 的 `WorldLifeActionContext { turnId }`。它只由宿主从实际 ToolContext 提供，作为内部调用的独立参数；不加入 AppCommand schema、模型工具参数、renderer 能力或持久记录。本提交仅定义类型，未接消费方，不改变当前行为。

消费规则供 WB08 实现：只排除与 turnId 完全相同、未取消的当前前台 user/chat 回合自身；其他回合、真实 work 回合、待开始任务、准备/维护、协作者、持续 Worker、后台工作、专注/作息/睡眠/熄灯仍判忙。显式出发可暂存本次调用归属到进程内，避免同一回合下一次调度立即将行程结束；取消、其他回合和重启不复用该豁免。工具 signal 已取消时不得派发生活动作。

工程自审确认这是识别调用归属，不授予新外部权限、不跳过旅行的其余 guard。`git diff --check` 通过；纯增量类型没有消费方，不需要重复运行 0B 整套验收。WB08 已有未提交的表达/界面工作保留且未混入本提交，后续的类型检查、DSH 合成调用及恢复验收必须验证这些规则。

## 审阅
