# 受控制品与供应者合同

状态：IM01 接口，2026-11-10。合同在 [artifact-providers.ts](../src/shared/artifact-providers.ts)，**尚未接宿主、持久化、书页或供应者**。IM02 才启用运行路径；礼物、TTS 和现有校园文件继续使用原入口。排程见 [完整 goal 路径](research/world-bubble-goal-execution-path-20261109.md)，范围见 [扩展总图](research/extension-map-20261109.md)。

## 制品与身份

制品分两步：适配器提交 `ArtifactOffer`，宿主取得实际字节、检查上限 / MIME / 长度 / SHA-256 后才建立 `ArtifactDescriptor`。offered、供应者声明和任务 accepted 都不能证明已有制品。生成成功也只证明有结果字节，不证明图像正确、美术已采用、学校已提交或世界里发生了新事实。

句柄为 opaque ID + SHA-256；磁盘位置由主进程分配，不接受文件路径、远程下载 URL、签名链接、HTML、SVG 或脚本。第一版有限 MIME 包括文本 / Markdown / ICS / JSON / PDF、PNG / JPEG / WebP、WebM、MP3 / WAV 和 GLB；格式存在不代表已启用对应生成服务。文件最多 64 MiB，每次私有读取最多 1 MiB。后续宿主必须按真实字节验证类型，不能只信 MIME 字段。

描述保留 owner / profile / dataRoot / project / world 作用域、来源 ID / version / hash、创建时间、导入者或生成 task / generation / provider 身份。`usage` 区分交付文件与表现性插图，`worldEffect` 固定为 `none`。隐藏 / 显示只改变投影，不删除事实、产生物品或完成任务。运行时只允许景和物件的具体约束仍由 IM03 的内核 SceneBrief 执行，本合同不授予画角色的权限。

字节经单独的 `ArtifactHostRequest.artifacts.read` 和 `ArtifactChunk` 传输。grant 绑定来源 offer、当前实例 / binding、作用域、过期时间和大小。每块校验 offset、长度、base64 和块摘要，最后还要核对整件 SHA-256。字节、原文和生成输入不进入普通工具回执、通用快照或普通日志。书页使用独立的 `readArtifact(viewToken, offset)` 用户通道；它不授予模型读取权。

## 注册、选择与权限

供应者只能声明 ID / version / 名称、有限类别 / 输出 MIME / 大小、查询 / 取消能力和上游幂等语义。实例、binding、scope、实际可用性和选择 revision 由宿主绑定。每种类别须经明确选择；空选择或日额度 0 表示不生产。声明 `idempotency: operation-id` 不表示宿主可以重发未知请求。

代码继续在既有 DSH / Cordis 内运行。`ExtensionActivation.artifacts` 和 `ExtensionAdapter.artifacts` 声明单独的受限请求家族，不把任意 RPC、连接值或秘密混入原事件 / 原文端口。能力仍由宿主授予；IM01 不把 `artifacts.publish` / `providers.register` 加入已实现能力表。后续服务凭据保留主进程，不进入注册声明、任务、renderer、工具结果或日志；共享 DSH 的既有可信代码边界不因此升级为 OS 沙箱。

IM02-I1 补充既有 `ExtensionRuntimeControl` 的 `artifact-request` 与 `ExtensionRuntimeReply.artifactReply` 可选槽，装载上述独立家族。普通 `request` / `reply` 不能承载它，旧回包可缺省。该封套仍只在主进程与 DSH 之间使用；实现准入、时钟与回包核验留给 IM02。

`provider.select` / `provider.task.cancel` / `provider.task.reconcile` / `artifact.hide` / `artifact.show` 为书页控制合同，绑定当前 revision 或主进程 token。renderer 不能提交 prompt、预算预留、任意路径或“已批准”布尔值来启动生产。任务仅由获授权的宿主能力创建，仍要通过时钟、节奏、来源和额度检查。

## 任务、额度和恢复

任务分别记录 task ID、generation ID、operationId / requestHash、选择 revision / provider binding / runtime generation、当前 scope / conversation、输入摘要、来源、期限、预留和输出限制。重生成创建新的 generation ID；不会覆盖旧制品。核心只接受仍属当前授权的响应，不能把停用或旧实例的迟到结果挂到新任务。

额度在外部调用前持久预留，每任务一份。调用前先记录 `attemptedAtMs`，该时刻仅表示准备发送，不冒充上游收到。额度账本必须位于私人书本恢复之外并按主进程 Clock 计算日期，不能由调用者传入日期或恢复旧存档获得返还。

| 状态 | 必须保留的语义 |
| --- | --- |
| reserved | 尚未发送；额度 reserved；崩溃恢复可按确定未发送取消并 released |
| submitting / pending | 已有保守发送记录；额度 charged；pending / 上游 task ID 不代表产物完成 |
| ready | 宿主已验证实际产物并记录 ref；额度 charged |
| failed / cancelled，尚未发送 | 明确没有发送；额度 released |
| failed / cancelled，已有发送记录 | 已确认失败 / 上游取消；额度仍 charged，不承诺退款 |
| outcome_unknown | 已发送而效果不明；额度 uncertain，仍计入上限；不得自动重试或返还 |

停止等待、超时、停用、来源退役和更换选择分别记录在 `waitEnded`。取消等待不证明上游已取消；没有确定回执保持 unknown。恢复只核对同一 task / generation / 原 operationId / requestHash；查询不得自动转为 start。新实例不能复用旧执行凭据。

额度 policy 包括每日调用次数和可选的货币上界（整数微单位、显式币种）。`dailyMaximum: null` 只表示本合同没有货币上界，不代表免费或已获得付费授权。价格、汇率和真实服务预算需在对应任务单独确认，不采纳旧探针价格。供应者切换不能绕开同一宿主账本。

## 缓存、回退和摘要

缓存键由主进程编译：用途、完整 scope、稳定 provider ID / version / binding、输入摘要、参数摘要，世界场景另含确切 visit ID。普通重启后可读取已经验证且来源仍获准的缓存；运行代次不进入稳定缓存身份。该读取不让旧任务的迟到响应获得新代次资格。配置 / 代码换 binding、输入改变、来源退役、换角色 / 世界 / project 都不能误命中旧结果；缺字节、坏 hash、不可用来源不算命中。

回退只允许已采用的内置 asset ID 或已验证 ArtifactRef，不接受外部 URL。交付文件没有图像回退；插图可显示静态回退，但失败任务不能改写成 ready，不自动切供应者或重发。回退表现不改变世界事实。

所有摘要为 UTF-8 canonical JSON 的 SHA-256，沿用现有排序规则。输入摘要覆盖经 schema 规范化、去除 `inputGrantId` 的私有输入，包括参考制品 ref；grant 是当次权限，不能用 hash 代替。普通 artifact 发布使用与事件桥相同的 envelope 语义（去掉租约 / 代次，覆盖 pluginId / bindingId / method / conversation / payload）。`provider.start` 的 requestHash 覆盖 envelope 中的 pluginId / bindingId / method / conversation 与完整任务 request（只去掉 requestHash 自身），不把私有原文或 grant 放进账本。status / cancel 使用新的传输 operationId 和摘要，但 payload 必须引用原 task / generation / operationId / requestHash。摘要相同不是授权，宿主仍需校验当前作用域、期限、选择、来源和额度。

## IM02 消费方的退出条件

IM02 要实现实际存储 / 私有读取、能力绑定、注册与明确选择、持久任务 / 额度、超时 / 取消 / 未知恢复、来源退役、缓存和静态回退，并以本地文件与图片 mock 各一类验证复用。旧 `ArtifactStore`、礼物和 TTS 不强迁移。私人存档必须区分用户产物 / 事实与不可倒灌的预算 / 外部操作；EX05 留下的独立扩展账本缺口在后续备份与 QA01 组合验收中继续追踪。
