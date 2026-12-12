# 受控制品与供应者合同

状态：IM01 / IM02-I1 合同及 IM02 宿主已实现，2026-11-10。合同在 [artifact-providers.ts](../src/shared/artifact-providers.ts)，实现和证据见 [IM02 回执](research/world-goals/IM02-receipt.md)。已接主进程存储 / 任务 / 额度、DSH 私有通道和书页选择 / 预览；生产默认日额度为 0，没有真实生成服务或启动生成的 renderer / 模型命令。礼物、TTS 和现有校园文件继续使用原入口。排程见 [完整 goal 路径](research/world-bubble-goal-execution-path-20261109.md)，范围见 [扩展总图](research/extension-map-20261109.md)。

## 制品与身份

制品分两步：适配器提交 `ArtifactOffer`，宿主取得实际字节、检查上限 / MIME / 长度 / SHA-256 后才建立 `ArtifactDescriptor`。offered、供应者声明和任务 accepted 都不能证明已有制品。生成成功也只证明有结果字节，不证明图像正确、美术已采用、学校已提交或世界里发生了新事实。

句柄为 opaque ID + SHA-256；磁盘位置由主进程分配，不接受文件路径、远程下载 URL、签名链接、HTML、SVG 或脚本。合同预留文本 / Markdown / ICS / JSON / PDF、PNG / JPEG / WebP、WebM、MP3 / WAV 和 GLB。**IM02 实际只接严格 UTF-8 文本 / Markdown / ICS / JSON，以及有界的 8 位、非交错、非索引色 PNG**；其余格式明确拒绝，后续不得仅凭 MIME 开放。文件最多 64 MiB，每次私有读取最多 1 MiB。PNG 检查签名、块 CRC / 顺序 / 长度、尺寸、压缩流和逐行 filter；最多 4096 × 4096。书页以纯文本或 PNG 显示，不执行 Markdown / JSON / ICS 内容，文本预览最多 24000 字。

描述保留 owner / profile / dataRoot / project / world 作用域、来源 ID / version / hash、创建时间、导入者或生成 task / generation / provider 身份。`usage` 区分交付文件与表现性插图，`worldEffect` 固定为 `none`。隐藏 / 显示只改变投影，不删除事实、产生物品或完成任务。运行时只允许景和物件的具体约束仍由 IM03 的内核 SceneBrief 执行，本合同不授予画角色的权限。

字节经单独的 `ArtifactHostRequest.artifacts.read` 和 `ArtifactChunk` 传输。grant 绑定来源 offer、当前实例 / binding、作用域、过期时间和大小。每块校验 offset、长度、base64 和块摘要，最后还要核对整件 SHA-256。字节、原文和生成输入不进入普通工具回执、通用快照或普通日志。书页使用独立的 `readArtifact(viewToken, offset)` 用户通道；它不授予模型读取权。

## 注册、选择与权限

供应者只能声明 ID / version / 名称、有限类别 / 输出 MIME / 大小、查询 / 取消能力和上游幂等语义。实例、binding、scope、实际可用性和选择 revision 由宿主绑定。每种类别须经明确选择；空选择或日额度 0 表示不生产。声明 `idempotency: operation-id` 不表示宿主可以重发未知请求。

代码继续在既有 DSH / Cordis 内运行。IM02 启用 `artifacts.publish` / `providers.register`，接入 `ExtensionActivation.artifacts.call` 和 `ExtensionAdapter.artifacts` 独立家族；普通事件 / 原文端口不能承载它。供应者须同时有制品发布能力才能交付输出。主进程两侧核对 scope / binding / 当前实例 / lease / 方法 / hash，Cordis 按所属 fiber 计入调用资源、撤销并处理清理；配置信息不进入注册声明、任务、renderer、工具结果或日志。当前没有真实图片连接，后续服务凭据仍由主进程掌握；共享 DSH 的既有可信代码边界不因此升级为 OS 沙箱。

IM02-I1 的 `ExtensionRuntimeControl.artifact-request` 与 `ExtensionRuntimeReply.artifactReply` 在 IM02 接通。普通 `request` / `reply` 不能承载它，旧回包可缺省。此通道不转发为普通 DSH 事件 / 日志。启动时 adapter 可在 `stage` 中排一次微任务，在同步 active 准入打开后发布登记；prepare 不生成、不扫描，登记也不隐式选用。

`provider.select` / `provider.task.cancel` / `provider.task.reconcile` / `artifact.hide` / `artifact.show` 为书页控制合同，绑定当前 revision 或主进程 token。renderer 不能提交 prompt、预算预留、任意路径或“已批准”布尔值来启动生产。任务仅由获授权的宿主能力创建，仍要通过时钟、节奏、来源和额度检查。

## 任务、额度和恢复

任务分别记录 task ID、generation ID、operationId / requestHash、选择 revision / provider binding / runtime generation、当前 scope / conversation、输入摘要、来源、期限、预留和输出限制。主进程领域编译器签发短期、一次性、仅凭对象身份使用的输入许可；当前实现只接受文本输入，未启用参考制品输入或反向读取。重生成创建新的 generation ID；不会覆盖旧制品。核心只接受仍属当前授权的响应，不能把停用或旧实例的迟到结果挂到新任务。IM02 没有面向用户或模型的任意 prompt 入口，IM03 才接 SceneBrief 编译器。

额度在外部调用前持久预留，每任务一份。调用前先记录 `attemptedAtMs`，该时刻仅表示准备发送，不冒充上游收到。额度账本必须位于私人书本恢复之外并按主进程 Clock 计算日期，不能由调用者传入日期或恢复旧存档获得返还。

| 状态 | 必须保留的语义 |
| --- | --- |
| reserved | 尚未发送；额度 reserved；崩溃恢复可按确定未发送取消并 released |
| submitting / pending | 已有保守发送记录；额度 charged；pending / 上游 task ID 不代表产物完成 |
| ready | 宿主已验证实际产物并记录 ref；额度 charged |
| failed / cancelled，尚未发送 | 明确没有发送；额度 released |
| failed / cancelled，已有发送记录 | 已确认失败 / 上游取消；额度仍 charged，不承诺退款 |
| outcome_unknown | 已发送而效果不明；额度 uncertain，仍计入上限；不得自动重试或返还 |

停止等待、超时、停用、来源退役和更换选择分别记录在 `waitEnded`。取消等待不证明上游已取消；没有确定回执保持 unknown。运行中的开始请求被取消等待后不会接纳迟到结果；必要时用户再核对原任务。恢复只核对同一 task / generation / 原 operationId / requestHash；查询不得自动转为 start。相同稳定 binding 的新实例只用自己的新 lease 查询旧 locator，不复用旧执行凭据。来源退役、重新继续和更换选择所撤销的材料不得经旧任务查询复活；已验证的历史文件按原来源权限保留。

额度 policy 包括每日调用次数、可选的货币上界（整数微单位、显式币种）以及可选的 `unlimited` 标记（仅当 `dailyCalls: 0` 且 `dailyMaximum: null` 时表示按用户 D5 明确选择的不限每日上限）。`dailyMaximum: null` 本身不代表免费或已获得付费授权；启用运行时图片生成仍须由用户在设置页主动选定已配置的生图模型/供应者及每日策略。价格、汇率和真实服务预算需在对应任务单独确认，不采纳旧探针价格。供应者切换不能绕开同一宿主账本。

## 缓存、回退和摘要

缓存键由主进程编译：用途、完整 scope、稳定 provider ID / version / binding、输入摘要、参数摘要，世界场景另含确切 visit ID。普通重启后可读取已经验证且来源仍获准的缓存；运行代次不进入稳定缓存身份。该读取不让旧任务的迟到响应获得新代次资格。配置 / 代码换 binding、输入改变、来源退役、换角色 / 世界 / project 都不能误命中旧结果；缺字节、坏 hash、不可用来源不算命中。

回退只允许已采用的内置 asset ID 或已验证 ArtifactRef，不接受外部 URL。交付文件没有图像回退；插图可显示静态回退，但失败任务不能改写成 ready，不自动切供应者或重发。回退表现不改变世界事实。

所有摘要为 UTF-8 canonical JSON 的 SHA-256，沿用现有排序规则。输入摘要覆盖经 schema 规范化、去除 `inputGrantId` 的私有输入，包括参考制品 ref；grant 是当次权限，不能用 hash 代替。普通 artifact 发布使用与事件桥相同的 envelope 语义（去掉租约 / 代次，覆盖 pluginId / bindingId / method / conversation / payload）。`provider.start` 的 requestHash 覆盖 envelope 中的 pluginId / bindingId / method / conversation 与完整任务 request（只去掉 requestHash 自身），不把私有原文或 grant 放进账本。status / cancel 使用新的传输 operationId 和摘要，但 payload 必须引用原 task / generation / operationId / requestHash。摘要相同不是授权，宿主仍需校验当前作用域、期限、选择、来源和额度。

## 持久化、上限与验证

主进程在当前数据目录的 `managed-artifacts/` 写入不可覆盖的 SHA-256 blob 和带身份 / 序号 / 前序摘要的 append-only 事实账本。检查目录重定向、普通文件身份 / 硬链接、容量和整件摘要；缺失、篡改、截断或半行保持现场并关闭准入，不重置。blob 总量最多 1 GiB / 4096 个文件；事实和额度日志各最多 32 MiB / 100000 条。没有自动删除历史或用隐藏操作清理磁盘。

额度位于 `runtime-resources/artifact-providers/`，正常模式按数据根共用，开发模式只用独立测试 profile；由原生 SQLite mutex 串行保护跨进程读取 / 预留 / fsync。日期由注入 Clock 按 UTC+8 生成。发送前释放只限确定未发送的 reserved；已发送取消仍 charged；unknown 仍占上限。预算与任务写入间的崩溃按较保守事实恢复，不返还已 charged 的预留。预算配置没有插件或 renderer 写入口。

2026-11-11 复核：未变化的只读预算投影免写锁。事实缓存同时检查文件/身份文件的 inode、设备、大小、链接数及纳秒修改/变更时间；文件变化时在互斥区重新验证完整摘要链，不仅依据追加长度相信旧前缀。用户连续分块读取使用一次验证的不可变字节快照，最多保留两份、读完即释放；每块仍检查当前用户 token、来源与可见性，从零开始的新预览重新检查磁盘。相同制品的 token 续期不会重置已显示预览，撤权仍立即隐藏。

同时最多两个传输 / 导入和两个尚在正常等待的任务；单条私有 RPC 最多等待 10 秒，整件读取最多 60 秒，任务期限由宿主给定且不超过合同 24 小时。超时不会补发。稳定缓存仍须重新取得当次输入许可、当前选择和来源权限并核对 blob。回退只保留宿主认可的内置 asset 或已校验 PNG ref，不改写失败状态；场景回退的具体显示在 IM03–IM04 接入。

`pnpm test:artifact-providers` 在实际固定 Cordis 进程中使用本地文件和 PNG 合成供应者，并用两个原生进程争用单次额度；`pnpm test:artifact-providers-book` 在实际书页验证选择、私有预览、隐藏和停用。任务生成、用户预览和新美术采用是不同的验收。

SH05 另用 `extension-history` 导出安全记录与已校验本地制品；活动 `managed-artifacts` / 扩展账本、提供者任务、输入许可、连接和额度不进入存档。文件恢复后为只读历史，保留 ID/hash/ICS 字节，由当前用户私有查看入口读取，不成为生成输入或回退资格。恢复前备份、空目录/同目录恢复与旧存档兼容见 [SH05 回执](research/world-goals/SH05-receipt.md)。旧 `ArtifactStore`、礼物、TTS 未迁移。未验证真实服务、实际安装、第二台机器或长期日用；没有真实生成调用或美术采用。

IM03–IM04 补齐宿主生图服务 `lca.image.service`（OpenAI / Flare 兼容 `/images/generations`）、PNG 元数据剥离、`ensureExtensionCatalogIds` 跨重启归属持久化，以及 `.lca-save` 中的 `world-scenes-history/`（与 `hasHistoricalBytes`）只读场景小图归档与恢复；已生成的历史字节仅用于当前作用域只读回看，缺图时回退静态已采用场景底图，且不向书页暴露模型参数或恢复旧连接额度。
