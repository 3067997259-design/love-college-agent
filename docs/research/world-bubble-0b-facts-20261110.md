# 0B：访问、决定与纪念品事实合同

状态：WB06 接口和 WB07 规则/文字池已实现，WB08 表达和组合验收尚未完成。实现基线为 0A `ce9941e265577b82068af2385d18673be7bdf9a2`。沿用[批次路径](world-bubble-goal-execution-path-20261109.md)的串行队列。D1 已由用户确定：允许按作息和当前活动婉拒或改期，并说明原因。

0A 的工程自审及证据见[阶段回执](world-bubble-0a-receipt-20261110.md)。本阶段在 `codex/world-0b`、独立 `D:\lca-workspace\worktrees\lca-world-0b` 中直接堆叠这个已验证提交，不移动 `codex/world-places`，不声称已由协调者合并或完成独立审阅。按用户授权的顺序 1–12 继续工程批次；人工素材采用与费用门槛仍保留。

## 数据和状态

- `WorldInvitation` 只证明收到出行建议。`WorldVisitDecision` 分为 accepted / declined / rescheduled，保存规则版本、原因、解释和时间；自主决定的 invitation 为 null。
- 只有 accepted 才有 plan，plan 关联原有 outing ID、地点和有效时间。rescheduled 只有建议时间，不形成预约，不自动重放批准；需要届时重新邀请。拒绝/改期都不创建访问、物品或经历。
- 原有 `proposed → away → returned/cut_short` 与 `proposed → cancelled` 继续使用。proposed/cancelled 不得带 visit；visit 在实际出发时建立，departedAtMs 必须与出发时间一致。
- 一个 visit 可保存多个 details/events。每条事实独立 occurrence ID，templateId 指向内容模板，时间不得早于出发、不得晚于已记录的返回；事件引用本次 detail 的实例 ID。世界、权限、来源包及版本继承所属 outing，不另造不一致的来源。
- plannedEvent 是选中的未来事件，与 events 已发生事实分开。阈值前提前返回不获得该事件及其物品。模型引用只读实际 facts，不能将 plannedEvent 编成经历。
- `WorldItemRecord.id` 保持物品实例 ID，`kind`/instance.templateId 是模板 ID，outingId/instance.visitId 是访问 ID。新 instance 保存名称、外观、事件实例引用和来历，来源与取得时间保留在外层 item。窗台仍最多三件，旧件移入抽屉。
- 冷却历史、选择种子和模板快照是可复现的规则资料，不是外部执行凭据。模板文字作为普通文本消费，不能执行表达式、脚本或路径。

## 声明式内容与确定性规则

地点新增可选 `content`（schemaVersion 1）：details、events、souvenirs 三池。所有 ID 属于地点命名空间；权重为 1–100 的整数、冷却为 0–30 次访问；事件仅能引用本池 detail/souvenir，dayparts 是有限枚举。物品模板保存名称和 1–16 条外观文本。0A 的 souvenirs/sketch 留作已有物件画法，新文字物品不伪装成已批准图片。

WB07 的规则版本固定为 `1.0.0`：

1. 主进程从作息、工作/专注、熄灯/睡眠、已有访问/计划及当天访问记录决定；原有一天一次的上限继续保留。明确邀请的出发窗口为 08:00–21:00，过早/过晚建议下午或次日；已出行或熄灯时只建议次日。正在忙的改期建议仍需重新确认，不是承诺工作届时必定结束。空注册表仍返回 unavailable，不为不存在的地点捏造来源。
2. 自动散步继续使用原来的下午窗口和闲置门槛，正式扩展到六个 walk 地点。地点选择在规范 ID 稳定排序后按确定性摘要选择，不依赖图是否存在。
3. 出发时，种子为 `sha256(JSON.stringify([userId, characterId, worldId, placeId, dayKey, outingId, ruleVersion]))`。对同一地点保留的最近访问按 visitIndex 排序，只保留池中最大冷却所需的窗口（内置为 2、合同最多 30）；邀请和取消的计划不计访问。visitIndex 在该地点保留的访问中单调递增，500 条出行保留上限仍沿用；不是无界的全历史计数。满 500 条出行、物品、决定的内置投影验证低于 journal 的 2 MiB 单行上限；第三方扩展到更大文本/冷却池仍需 PK 安装阶段另做总量预算。
4. 每池先按 ID 排序，排除冷却中条目；若全部冷却，使用最久未选的条目作为确定性回退，并记录 fallback 标记。空池没有事实；条件不匹配的事件不能靠冷却回退强行加入。候选权重用带域名的种子摘要选取，禁止 Math.random 或模型选择。
5. 0B 每次先选择一条细节，再按该细节和出发时段选择一条兼容事件。合同允许未来增加多个事实。事件没有 souvenirId 时不生成物品；有物品时从外观池确定性选择，并将选中的名字、外观、文本冻结在记录中。发生时间使用统一 Clock，规则本身只接受显式时间参数。
6. 离线记录继续标明虚构生活，不调用生产者、不声明实际工作；恢复存档不补做恢复空档的旅行或工作。已完成/已取得事实不因重新继续、重启或包更新而重新选择。

## 兼容及验收

字段 `content`、`visit`、`instance`、`decisions` 均为增量可选。旧格式输入读完保持原样，主进程只做既有 ID/来源规范化；缺失的新字段表示未知，不能补写新的决定、细节、事件或物品来历。旧贝壳保持原 ID、时间、类型和已有来源；journal 原字节不重写。未知包仍按 ID 读取记录，不依赖当前 registry 才能恢复。

WB06 只交合同与 schema；WB07 接规则与文本池。每次保存当前事实同步已观察时间水位，避免延后出发在恢复时落到出发之前；500 条决定的有界投影保留尚未出发计划的接受决定。WB08 接工具、模型事实、界面、历史/恢复组合及阶段验收。阶段要验证幂等、耗尽池、无物品事件、拒绝无出发、过期计划、跨日、重启、恢复和重新继续，区分合成流程与真实语言体验。
