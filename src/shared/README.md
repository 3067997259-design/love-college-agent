# 共享接口契约

本目录是主进程与界面共用的契约入口，不依赖 Electron、Node 或主进程实现。具体字段与命令以 TypeScript 类型为准；架构与来源边界见 [技术方案](../../docs/tech-design.md)。

## 状态、命令与订阅

- `state.ts`：安全快照、时钟、角色、任务、消息、活动、候选与交付。
- `commands.ts`：白名单命令与回执；accepted 只表示接收，完成由后续状态与证据确定。
- `events.ts`：主进程发布投影事件，revision / epoch 与原始日志序号分开。
- `bridge.ts`：preload 与显式假适配共同实现 `getSnapshot / subscribe / dispatch` 等入口，renderer 使用 `window.lca`。
- `collaboration.ts`：成员与任务安全视图；名册容量与运行容量分别表示，无法观测用 null。受限来源不提供成员结果原文；操作 accepted 不等于消息已处理或停止已完成。`dsh-protocol.ts` 的协作请求只在主进程与子进程之间传输。
- `continuity.ts`：实验分支的持久 owner／工作身份、带版本的上下文引用、事件投递回执与记忆宿主状态。generation 不等于日页，operation 的 committed 不等于已对用户发布。接入各消费方前这些类型不自动开放命令；数据库执行接口只留在 main。

接线先订阅并缓冲，再获取快照。同代次中丢弃 revision 不高于快照的事件；断线、缺口或 epoch 改变时重新取快照，清除旧代次缓冲和请求。组件卸载时退订，不在 renderer 再维护一份业务事实 reducer。

字段保持可序列化。文件使用 opaque id，普通命令不接受任意磁盘路径。安全快照不含密钥、连接配置值、原始工具结果、异常正文和私有资料。用户专用 `readEvidence`、历史页、文件预览等读取不能被复用为通用调试出口；模型原文走独立的当回合授权链路。

capabilities 的 fake 仅用于明确标记的合成场景，不代表真实调用成功。未知或未实现的命令明确拒绝，不返回占位成功。共享接口变更先单独提交，再更新消费方。

IM01 的 `artifact-providers.ts` 声明受控制品、供应者注册 / 选择、额度、任务、私有字节与恢复合同，详见[制品与供应者](../../docs/artifact-providers.md)。IM02 已消费可选 `artifactProviders` 快照、`readArtifact` 和书页控制命令，并接 IM02-I1 的独立私有封套；默认生产额度为 0，没有 renderer prompt / 预算写入命令。旧礼物 / 语音协议不迁移。元数据和 accepted 不等于已有制品，表现性结果固定不能改变世界事实；预留 MIME 不全等于宿主已开放格式。

## 显示与时间

表情 / 姿势枚举及默认值由共享导出提供，角色包缺素材时回退；时段、睡眠、外出与计时由主进程投影，界面不独立推断。

消息、候选和交付按实际时间排序。首次快照、重启和恢复只挂载已有卡片，只有后续新 id 播放入场，不靠“时间很近”判定。

`pomodoro.plan` 提议、`pomodoro.confirm` 用户确认、`pomodoro.start` 开始。plannedCount 属于生效计划，草案不重置当前进度；resume 继续暂停阶段。加速或演示计时明确标记。睡眠与熄灯分开，不能由夜色推断睡眠，忙时睡眠请求可拒绝。

## 来源、候选与文件

mailbox 仅提供健康与计数，`unseenCount: null` 表示未观察，不能显示成“没有邮件”。sourceLabel 必须是校验过的短字段，不直接使用原始主题。

候选确认 / 忽略携带画面上的 `expectedRevision`，过期拒绝。原始截止和用户计划时间分别保存，变更保留旧安排及证据。`campus.export` 只导出当前确认版本，改期沿用 UID 并增加 SEQUENCE；本地文件不代表外部平台写入。

`importFiles` 由原生 File 入口解析路径；资料视图只含通用标签、元数据与处理状态。`document.retry/cancel` 显式控制任务。文件正文按回合与路由授权读取，不能把旧工具正文永久混入快照或历史模型投影。

`models.routing.set` 为 background / privacy 选择 follow-main 或 independent。privacy 跟随表示关闭隔离，独立失败停止；旧隔离资料不自动公开。模型保存热生效，语音 / 礼物 / 邮箱按提示重启，路由只回传枚举。

## 记忆、历史与存档

memory 的摘要计数、来源与纠正归主进程维护，consolidate 只归并已关闭周期的合法摘要；召回不重复作为新经历。压缩只改完整旧回合的模型投影。翻页仍通过时间、空闲和计时检查，不能中途切掉执行。

旧页与照片是用户回看入口；照片不进入模型上下文，回忆不从用户独占原文接口补取资料。历史回复、日记与当前现实事实分别管理。

backup.import 先校验并显示 incoming 概要；backup.restore 必须携带当前 restoreId，自动备份后才实际恢复。动画不能把选中文件当作成功。凭据、路径和存档字节不进通用快照。

onboarding 的状态与名字归主进程；修改名字不是共同经历。reset 保留名字、聊天和业务数据；恢复已完成的存档不强迫重新走向导。

## 扩展、工作与礼物

1.2 的 `extensions.ts` / `collaboration.ts` 定义安全投影和有限命令。P3 接入扩展快照和窄命令，P4 接入插件书签；协作适配器未接入时字段缺省、命令明确拒绝。扩展安装先由原生入口生成提案，再按提案 ID 与 fingerprint 确认；启停与移除检查显示版本。operation 的 accepted、cancelling、unknown 不表示已生效或已撤销。

`extension-views.ts` 与 `hostApi 1.1`（兼容 `minimumMinor: 0`）补齐类 Modloader 契约：包内静态图片只开放经 SHA-256 与尺寸校验的 `image/png`、`image/webp`（通过受限于书页客户端的 `readExtensionAsset` 读取，禁止任意 SVG/HTML 与磁盘路径），纪念物落盘携带 `tombstone` 铭牌以支持缺包降级；`session` 区分 `none`、`attached-main` 与硬剥离私人资料的 `isolated-world`；`commands` 与 `views.sheets` 由插件包声明按钮与独立书签附页，写确认动作须携带主进程签发的当前界面选择证明；`world.*` 运行态报文将远端在场状态、观察事件与本地纪念投影同本地 `locationId` 分开，权威由主进程按租约盖章。

`skills.ts` 只投影名称、描述、来源、覆盖 / 解析状态与调用开关，不传正文和绝对文件位置。`skills.import` 只接受项目 / 存档作用域，由原生窗口选择；移除绑定目录归属、projectKey 和 fingerprint。`skills.*` 与 `extension.*` 均限书页，诊断 / 迷你窗和任意路径字段被拒绝。导入与移除逐次审批；旧允许在取消、关闭和项目切换后失效。

成员控制同时绑定 AppCommand epoch、DSH runtimeId、projectId、root/parent/member ID 和显示 revision；进程重启、换项目、恢复后旧目标必须失效。activity 与最近一次 outcome 分开，inactive 不表示完成。Team 写入范围仅作协作提示。成员消息不能自动成为主角色对用户的发言或新经历。

成员的 `work` 只有阶段、活动模板、开始时间、大致在做哪类事和是否想了很久，由主进程按她自己步骤的同一张对照表算出；不含工具名、参数或输出，变化也不增加成员 revision。`readMemberSteps` 仅限书页在打开帮手卡片时读取最近几步，事实来自 DSH 日志；文件名、搜索词、截短的命令和网站域名只给没碰过外部内容的帮手，不进快照、日记和记忆。

`dsh-protocol.ts` 仅供 main 与受信任的 DSH 子进程，故不从通用 barrel 导出；其中 cwd、来源授权与会话局部轮次不能直接进 renderer 或调试快照。主进程建立映射后才接受成员的审批、工具和额度请求，未知来源拒绝。

MCP 视图只暴露服务器身份、状态、工具白名单和 fingerprint；实际启动命令、环境或地址由原生对话框核对。路径导入按 server id 合并，重启不自动连接，断开使迟到确认失效。

她的工作在 DSH 里执行；快照只有活动行、审批问题（`question.kind === 'approval'`）和项目信任，命令输出与文件内容不进快照和记忆。重启、停止和恢复不能复用旧批准。1.1 前旧心流的会话在 `legacyFlows` 里，只读，可用 `readHeartFlow` 查阅状态或差异。

羽毛笔与实时生成 gifts 分开。提议绑定已见经历，`gift.accept` 只记录同意，实际制作仍等条件和预算；未配置服务不能假装生成。订阅 key、签名 URL 与凭据不进入快照，取消不承诺上游退款。

保留的 Minecraft 研究能力只投影已批准端点；截图 / 挖掘须逐轮授权，不继承首次 MCP 连接批准。观察与像素只留游戏上下文，不混入普通记忆或私人存档，也不代表真实桥和模型质量已经通过。
