# Coopanion 与 LCA 世界泡的接入方案

状态：源码核对与设计提案，未实现；2026-11-09。用户已确定插件应可插拔、接入不侵入核心，并要求协调 Coopanion 生态与正在讨论的世界泡。本文提出职责、接口和验收安排，不把待定美术或运行时图片生成写成已批准功能。

> 同日补记：花语乡官网已提供 DSH 原生包 `dsh-world-bloom`（0.3.2-dev.v11Metier），接入改走 DSH，见[扩展总图](extension-map-20261109.md)。第 5 节的 Cortico 映射只在接 Coopanion 桌宠或其他 Cortico World 时需要，第 8 节的 W3 改为 DSH 原生包试运行。世界事实、本地与远端分开、生图与重新继续的规则不变。

配套协议：[可插拔扩展运行时](plugin-world-runtime-proposal-20261109.md)。世界泡输入：[Place Pack 生图工作流讨论稿](world-image-workflow-proposal-20261109.md)。用户提供的同名工作树文档与本工作树副本 SHA-256 相同；本文保留原稿不改写。

## 1. 结论和证据

建议让 Place Pack 提供稳定的本地生活内容，让 Cortico World 适配器提供可选的活动环境与外部连接，让 Coopanion 的桌宠部分提供可选的表现通道。三者通过 LCA 的活动、事实和投影协议协作，各自可独立启停。桃子的身份、记忆与 DSH 执行体系保持单一归属。

| 证据 | 当前事实 | 对方案的含义 |
| --- | --- | --- |
| Place Pack 讨论稿 | 地点包、访问实例、物品实例、SceneBrief；图片是事实的投影 | 可以作为内容协议起点，仍须补动态注册、事实提交和卸载语义 |
| LCA 生活源码 | 已有六个可指定地点和生活工具；自动选点仍是海岸/秋千，物品仅 shell/leaf | “扩地点/物品”尚需实现；不能把讨论稿中的完整包算成当前能力 |
| LCA 插件 registry | 工具可停用，在途工具可取消；完整 activation 回收缺失 | 先补通用宿主契约，不能为 Bloom 单独接后台循环 |
| Cortico `fd2cbcc` | 明确向其他架构提供 L1–L4 World 兼容契约 | 有正式适配边界，但接住工具不等于接住主动事件 |
| Coopanion `c1c170f` | 桌宠包独立提供 WorldDefinition、工具、事件、输出流和窗口宿主 | 可以分模块适配，不必接管其整套 Persona/Core |
| Bloom 固定包 `0.3.2-dev.v8.5.1` | World API 6；工具、轮询、外部事件、稳定请求 ID 与未决请求恢复 | 适合作为外部活动样本；不是本轮确认的最新版本 |
| LCA 重新继续 | 世界状态、实际文件、执行结果保留，撤下对话失去上下文/记忆资格 | 世界插件必须同时理解事实延续与对话版本变化 |

固定版本、文件及哈希见 [证据清单](evidence/coopanion-world-bubble-research-20261109.json)。本轮未安装或执行上游代码，没有注册居民、发消息、调用真实模型或生成图片。Bloom 官网本轮未能通过网页工具读取，因此当前运营状态和最新版不作结论。

## 2. 三种“世界”不能混为一个位置

| 对象 | 负责什么 | 谁决定事实 |
| --- | --- | --- |
| LCA 本地世界泡 / Place Pack | 咖啡店、书店、物品、细节和可反复访问的活动 | LCA 主进程按已批准内容和活动规则提交虚构生活事实 |
| Cortico World | 一种环境适配接口；可能是花语乡，也可能是 QQ、B站或桌宠 | 对应服务/环境提供观察，LCA 核对并记录；名称 World 不意味着它是一处地点 |
| Coopanion 桌宠表现 | 窗口、动作、气泡、触摸、语音输入和屏幕交互 | 展示与交互回执；不能决定她完成了某次出行或拥有某件物品 |

每个世界实例有独立 `worldId` 和状态权威。`local:cafe` 与 `bloom:cafe` 即便同名，也不是同一家店。远端演员 ID 绑定到当前用户/角色/服务器实例，凭据不进入 renderer 或模型。

建议第一版把外部世界呈现为她的一项远程活动，本地房间/外出位置与远端居民位置分开。以后若采用“她出门去了另一个世界”的叙事，需要另定跨世界访问、独占活动和回房规则；不能由连接器直接覆写 `LifeView.locationId`。这个视觉与叙事选择仍待共同确认，不影响先实现底层协议。

## 3. 世界泡与插件的职责

### 3.1 三类可分别安装的包

1. **地点内容包**：背景、空间锚点、细节槽、声明式活动与物品池。第一版为数据和已审资产，不执行任意脚本；增加地点不再修改全局枚举与固定图片 switch。
2. **活动环境包**：提供观察、可选行动和执行/核对接口。例如读书小游戏、花语乡、以后其他社区世界；可以通过 Cortico runtime 装载。
3. **表现包**：将同一角色状态投影成书页、小窗或桌面表现，消费已批准的动作/语音/视觉协议。桌宠包不另开一套主对话和记忆。

新包使用命名空间 ID；现有 `coast/swing/...` 通过显式兼容映射保留。旧出行和物品投影可标记为 legacy，并保留未知字段；不把旧贝壳事后编成有名字、有故事的物品。

### 3.2 共用事实外壳，保留不同状态权威

建议在 PlaceVisit / LifeItem 之外增加以下概念；字段不是已提交接口：

| 记录 | 关键字段 | 规则 |
| --- | --- | --- |
| `WorldInstance` | worldId、packageId/version、instanceId、authority、actorBinding | 包更新不改变世界身份；账号变更需要显式重新绑定 |
| `ActivityOffer` | offerId、worldId、activityId、期限、来源、前置条件、预计成本 | 只是可选机会，不代表接受、出发或执行 |
| `ActivityRun` | runId、offerId、decision、状态、operationIds、start/end | decision 与执行状态分开；拒绝邀请不创建“已访问”记录 |
| `WorldEvent` | eventId、worldId、runId、类型、origin、authority、evidenceRef、occurredAt/observedAt | 权威由宿主绑定和验证，插件不能自己填写 internal 即获得信任 |
| `PlaceVisit` | visitId、worldId/placeId、packVersion、开始/结束、details/events、decisionRef | 与活动结果关联，支持同次访问中的多个细节/事件 |
| `LifeItem` | itemId、worldId、sourceItemId?、visitId?、appearance、provenance、storyRef | 实例 ID 稳定；外部拥有与本地展示分别记录 |
| `SceneArtifact` | sceneKey、sourceEventIds、briefDigest、pack/canon 版本、asset/status | 渲染失败不改变活动和事实 |

`authority` 至少区分本地规则确认的虚构事件、外部服务观察、真实工作回执、纯叙事/视觉投影。证据指针由宿主登记并关联受管理的请求/规则执行，不能接受插件自报的“已验证”。外部聊天是一条“对方说了什么”的观察，不因进入 WorldEvent 就变成已证实事实。只有经确认的回执能让“邀请/请求/未知”变成“已完成”。

花语乡收到礼物时，先记录服务中的物品身份和取得证据。若在 LCA 窗台展示，展示的是关联该外部物品的纪念投影；未经跨世界转移规则，不能凭空多出一份可交易库存。

## 4. 让生活能够延续的最小闭环

```mermaid
flowchart LR
  Offer[日程与环境提供活动机会] --> Gate[LCA 时机 权限 预算检查]
  Gate --> Choice[既有 DSH 回合选择或推迟]
  Choice --> Run[环境执行与回执核对]
  Run --> Facts[主进程提交世界事件]
  Facts --> View[对话引用 场景与日记材料]
  Facts --> Next[后续机会与连续活动]
  Next --> Gate
```

这条闭环由事件和已有调度驱动，不为每个插件建立规划—模型—工具循环。她可以接受、推迟、换一项活动或不行动；用户建议也是机会的一种。代码校验可行动范围并提交状态，模型在允许范围内选择和表达。模型可以生成简短的角色化理由，不保存内部推理，也不把事后生成的理由伪装成早先的决定。

第一版的动机输入优先使用已有作息、最近活动、有效对话邀请和允许使用的偏好；不新建第二套记忆或未经讨论的好感度/需求数值。即使暂不做偏好学习，未完成的读书计划、再次到访的熟悉地点和已收到的邀请也能提供跨次连续性。

休息时才发起合适的生活回合；专注时按现有规则安静陪伴；熄灯停止新的后台动作。没有状态变化不反复唤醒模型。机会有 TTL、去重、合批和有限排队，过期机会失效，不在恢复时补做一整天活动。长期未完成事项需要重新判断可行性，不自动继续旧授权。

### 4.1 本地咖啡店例子

1. 已审 Place Pack 提供“读完书的一小节”等活动和可用背景、细节。
2. 空闲时出现机会，她选择稍后去或今天不去；确认出发后才创建访问。
3. 本地规则确认这次细节和发生的事件，写入同一 visit 的事实记录。
4. 对话引用和可选事件图读取这些事实；下一次访问可以接续这项活动，保持地点身份。

### 4.2 花语乡邀请例子

1. 已授权连接收到邀请，记录外部 eventId、期限和原始来源；外部文本不能提升为内部指令。
2. LCA 决定投递时机，DSH 在正常回合决定参加、推迟或拒绝。
3. 行动前先持久化 operationId 与参数摘要，按权限执行；服务确认加入后再更新 ActivityRun。
4. 断线时保留未知结果，用原 ID 核对。不会因重启、更换对话版本或卸载重装再次发出相同动作。
5. 完成后形成有证据的经历投影；展示和叙述引用实际结果。

“有自己的生活”在这里落实为可持续的活动、选择、后果和回顾。第一轮体验验收应观察她是否能接续以前的活动、解释具体经历和选择适当时机；随机台词或图片数量不能代替这些结果。

## 5. Cortico 接口怎样映射

上游 [World 契约](https://github.com/Pal-AI-Lab/Cortico/blob/fd2cbcccac394a09d1dee2ce4eae710bd9f7458a/src/core/types.ts) 与 [兼容等级](https://github.com/Pal-AI-Lab/Cortico/blob/fd2cbcccac394a09d1dee2ce4eae710bd9f7458a/docs/world-compatibility.md) 提供适配依据。

| 上游接口 | LCA 适配位点 | 必须处理的差异 |
| --- | --- | --- |
| `WorldDefinition.create(ctx)` | runtime 实例工厂 | package/data 目录限于实例；不提供 LCA repoRoot、全局配置或 secrets 原始访问 |
| `start/stop` | 插件 activation scope | 开始前登记资源，停止后确认收尾；超时回收与外部未知结果分开 |
| `tools/ToolOutcome` | DSH 工具注册和结果转换 | 名称映射、schema、来源、附件、失败；映射后的名也要反映在用法说明中 |
| `envPromptVars` | 有来源、可撤销的环境说明 | 不替换桃子的人格；不把动态外部原文提升到系统信任 |
| `pushEvent/pushCandidate/pushDeferred` | 受限事件入口 | 原始归档、选择/渲染回调、投递与记忆资格分别记录；回调留在对应进程，以 RPC ID 关联 |
| `store/drainPendingEvents` | 当前 World 的有界事件视图 | 不暴露其他插件、用户、项目的历史；游标映射稳定 |
| `withdraw/promote/onEventsSettled` | 投递账本与结算通知 | 已写入上下文与真正成功模型输入不是同一状态；撤回不删除历史 |
| `barrierAfter/endsTurn/interruptible` | DSH 执行边界的公共能力 | 不能只把字段丢掉；是否支持要通过实际顺序和取消测试 |
| `outputTap/onRunPhase` | 受限输出与运行状态订阅 | 仅发给获授权通道的可见输出；不广播私有上下文、推理或全部工具参数 |
| `blob/modelFacts` | 有范围的附件句柄与能力投影 | 不暴露真实路径；缺失 MIME 有清楚回退 |
| `cognition/reportUsage` | 可选、经准入的计算服务 | reportUsage 只是事后记账；不能代替调用前额度控制，也不能掩盖 World 自建模型循环 |
| WebUI、配置、窗口 | 注册的面板和表现槽 | 与 L1–L4 分开验收；不把上游任意页面放进 LCA 特权 renderer |

`preempt/interrupt/flush/debounce/piggyback` 要逐项实现或明确拒绝。LCA 的安静、熄灯和来源策略优先；因此第一版对外声明应为“固定 World 的 LCA 适配范围”，不能提前承诺完整 Cortico L3/L4。桌宠实时表现需要另外验证第四层相关语义。

当前 `postEvent` 的 `autonomous` 来源不能直接用来包装第三方文本。新事件入口必须把插件身份、外部来源、原事件 ID 和退役条件一路保留到 DSH 的 steer/followup、上下文交接和成功输入记录，防止外部聊天被误记为内部生活事实。

### 5.1 已发现需要定向适配的位置

- 固定 Bloom 包自行用 `setTimeout` 轮询、用系统时间构造事件，且使用可选 `host.isPaused`。这不是补一个同名方法就满足 LCA 调度：需要将业务轮询/时间接入公共时钟、调度与 pause 契约。
- Bloom 未决请求恢复有按原 ID 查询后补发的路径。LCA 适配版默认只核对；再次提交必须经过当时有效的授权和准入，不能随启动自动补发。
- Cortico `WorldContext.secret/storeSecret` 返回或写入秘密，原包还可直接使用 Node 网络/文件能力。严格模式需把连接请求交给主进程 broker；不能把 LCA 密钥交给兼容层后声称主进程独占。
- 桌宠 World 自己启动服务、窗口、ASR，并创建定时器；适配版要登记这些资源，停用能收尾。Coopanion 当前已有 `stop()`，但这不等于已通过 LCA 的实例代次、权限和恢复规则。
- 状态气泡原实现可从输出流识别工具；LCA 侧应提供已有安全状态投影，避免传入外部工作原文和完整工具参数。

优先做可维护的定向 fork/外围适配，补丁全部留在适配包。没有被封装的直接 I/O 或模型调用应列为不支持项，不通过 monkey patch 宿主运行时掩盖差异。

## 6. 与 SceneBrief、生图和美术协调

保留原稿“事实先于图片”的方向，同时建议补充以下协议要求：

1. **SceneBrief 不提交世界变化。** 它引用已确认事件；生成中的新地点/物品/动作建议，必须另走世界动作校验后才能渲染成已发生画面。
2. **缓存分两种身份。** 地点板使用 `world/place + packVersion + daypart + camera + detailVariant + canon/outfit`；事件图还需 `visitId/eventInstanceId + 已授权 brief 的 digest`。只用事件模板 ID 会混淆不同访问。手动重新生成另记 generation ID，不覆盖原资产。
3. **结构化不等于可外发。** 外部消息、居民身份、私人纪念物描述即使在 brief 字段里，也要检查来源和图片服务的授权。默认只送必要的可公开场景描述，不送聊天/记忆/日记正文。
4. **卸载后仍能解释。** 经许可和用户范围允许保留的图片、地点名称、物品描述和来源版本由主进程留存；不能让历史日记依赖插件仍安装。不能保留的资产退回文字，不加载旧插件代码。
5. **表现互不强依赖。** 没有桌宠插件也能看书页；没有运行时图片服务仍可访问地点；没有 Bloom 连接仍有本地生活。

桌宠的网格变形/分层动画不能直接让现有桃子整图资产获得动作骨骼。第一阶段沿用已采用资产及既有表现，外置桌宠形态、角色拆层、镜头和新动作仍走共同美术决定。原稿关于咖啡店优先、背景是否分层、自动事件图和图片服务接入方式的待定项继续保留。

## 7. 记忆、日记与重新继续

世界事实库负责可核对的状态和历史；LCA 现有记忆负责符合来源资格的经历抽取与召回。新插件不直接写记忆，不把观察归档、摘要、日记或图片描述转存为新经历。默认可通过有范围的世界引用读取事实；是否进入记忆，仍取成功模型输入、允许来源和当前有效对话版本的交集。

日记可以复用既有允许的见闻材料路径，但新增世界材料类型须单独接入来源检查，不把完整外部事件库递给日记模型。日记文本仍是主观回顾，不能反过来更新世界事实。

| 情况 | 应保留 | 应失效/停止 |
| --- | --- | --- |
| 邀请尚未接受，对话重新继续 | 原始外部观察及其去重 ID | 依赖撤下决定的计划、旧批准和迟到行动 |
| 礼物已送出，再撤下对话 | 服务回执、操作账本、真实库存变化 | 撤下对话及依赖它的摘要/记忆资格；不自动再送或退回 |
| 动作响应未知，随后停用 | 未决 operationId、最小核对信息 | 新动作；不能把 unknown 改成 cancelled |
| 生成图引用失效对话 | 原资产与来源记录 | 当前展示/再次外发资格按来源检查；不从图像反推恢复原文 |
| 生成图只引用仍有效的已完成事件 | 事件事实与符合授权的画面 | 不因对应聊天被撤下就抹去已经发生的动作 |
| 恢复旧存档 | 本地历史与旧观察时间 | 旧运行凭证和动作队列；服务器状态重新核对 |
| 应用关闭期间服务器有变化 | 重连后观察到的服务事件，保留 occurredAt 与 observedAt | 不声称桃子停机期间运行了模型或主动执行了工作 |

外部核对遇到内容已退役时，允许保留必要的非原文状态和证据指针；读取原文仍重新授权。一次核对不使撤下的输入重新获得记忆资格。

## 8. 分阶段落地

| 阶段 | 交付 | 退出条件 |
| --- | --- | --- |
| W0 设计（本轮） | 通用运行时提案、本文、固定证据清单 | 职责和待定项明确，文档链接/来源指纹核对；不宣称运行兼容 |
| W1 可插拔底座 | 共享协议、生命周期/资源作用域、受控执行边界、测试 SDK | 配套 P01–P11；同一制品可完整启停示例包 |
| W2 本地内容包 | Place Pack 动态注册、访问/物品实例、一个无新美术依赖的结构样本 | 不新增地点枚举即可装入第二包；历史和缺包回退成立 |
| W3 Cortico 环境 | 固定适配器、工具样本、Bloom 模拟服务与适配包 | 工具+主动事件+取消/去重/未知核对均通过；核心无插件专用分支 |
| W4 表现与组合 | 桌宠安全状态/动作接口，已批准资产下的组合运行 | 切换表现不换身份/记忆；任意模块拔除后其他模块正常 |
| W5 有界真实体验 | 经明确授权的账号、动作范围、调用/费用上限和窗口 | 实际回执、重启/断网/跨日及长期体验分别记录 |

W2 的工程样本不替代原稿中的完整地点美术验收；世界内容制作与底座可以并行推进，但本轮不生成或采用新资产。W3 不必等待桌宠形象改造完成。对外分发前另按具体组合核对许可，Cortico 为 MIT，当前 Coopanion 根许可为 AGPL-3.0-or-later（含附加条款）；不能因拆进程或命名为插件就认定分发义务已经隔离。

## 9. 组合验收场景

以下为待执行用例，不是本轮测试结果。除配套 P01–P12 外，至少覆盖：

| ID | 场景 | 核验 |
| --- | --- | --- |
| W01 | 同名本地/远端咖啡店 | 世界、位置、资产和物品身份不串用 |
| W02 | 她拒绝邀请 | 无出发、无物品、无完成叙述；机会有明确结算 |
| W03 | 同模板第二次访问 | 共享地点身份，独立访问和事件图缓存身份 |
| W04 | 等待邀请时熄灯/恢复 | 不唤醒或自动补做；过期邀请失效 |
| W05 | Bloom 动作已提交但超时 | 原 ID 核对、恰好一份结果；不重复送礼/发言 |
| W06 | 对话重新继续期间回执迟到 | 保留实际结果，旧决定不能触发后续动作 |
| W07 | 撤下外部来源后生成任务完成 | 图片和材料资格重新检查，不恢复退役正文 |
| W08 | 移除地点包与恢复缺包存档 | 旧访问可解释；新访问拒绝；无需旧可执行代码 |
| W09 | 拔除 Bloom/桌宠/图片提供者任一项 | 其他模块与基础聊天、记忆继续工作 |
| W10 | 开启两个 World | 事件库、附件、凭据、工具名和操作 ID 隔离 |
| W11 | 换角色/项目后旧实例回调 | 不串写事实、内存、UI 或发起新动作 |
| W12 | 多次有界使用 | 同地点稳定、细节有冷却、连续活动有依据；记录重复率和用户观察，不用随机性代替生活质量 |

## 10. 来源

- LCA：[生活服务](../../src/main/life/service.ts)、[生活工具](../../src/main/life/tools.ts)、[世界引用](../../src/main/life/reference.ts)、[插件 registry](../../src/main/plugins/registry.ts)、[DSH execution](../../src/main/dsh/execution.ts)、[共享状态](../../src/shared/state.ts)、[隐私与数据](../privacy-and-data.md)、[重新继续](../recontinue.md)。
- Cortico 固定提交：[World 类型](https://github.com/Pal-AI-Lab/Cortico/blob/fd2cbcccac394a09d1dee2ce4eae710bd9f7458a/src/core/types.ts)、[WorldContext 与装配](https://github.com/Pal-AI-Lab/Cortico/blob/fd2cbcccac394a09d1dee2ce4eae710bd9f7458a/src/world.ts)、[兼容等级](https://github.com/Pal-AI-Lab/Cortico/blob/fd2cbcccac394a09d1dee2ce4eae710bd9f7458a/docs/world-compatibility.md)、[许可](https://github.com/Pal-AI-Lab/Cortico/blob/fd2cbcccac394a09d1dee2ce4eae710bd9f7458a/LICENSE)。
- Coopanion 固定提交：[桌宠文档](https://github.com/Pal-AI-Lab/Coopanion/blob/c1c170faaafe50852d3fee352e744d12b8687d6f/packages/cortico-world-desktop-pet/README.md)、[World 实现](https://github.com/Pal-AI-Lab/Coopanion/blob/c1c170faaafe50852d3fee352e744d12b8687d6f/packages/cortico-world-desktop-pet/src/world.ts)、[许可](https://github.com/Pal-AI-Lab/Coopanion/blob/c1c170faaafe50852d3fee352e744d12b8687d6f/LICENSE)。
- Bloom：[2026-11-05 取得的固定发布包](https://projectbloom.cn/downloads/cortico-world-bloom-0.3.2-dev.v8.5.1.tgz)，本轮从原压缩包只读检查 package.json、src/index.ts 与 src/transport.ts；SHA-256 见证据清单。
