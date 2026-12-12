# 书本实例与真实阅读材料

状态：WB12-I1 / WB12-I2 接口、主进程阅读服务（WB12）、礼物架受限投影与私人存档历史已接入，并通过本地合成端到端验收；真实阅读窗口另按用户明确范围授权。旧 `life/material` 继续只接受 `source: fake`。

用户已选择：书店带回的书可以参与日常阅读，但必须先为具体实例绑定合法且获授权的真实本地文本。封面、书名、简介、访问事件和模型自述都不能证明取得全文或读完全文。

## 数据和权限分别归属

共享合同位于 [world-reading.ts](../src/shared/world-reading.ts)。它不提供文件系统、模型调用或时钟；主进程建立可信上下文，renderer 只消费安全投影。

| 对象 | 含义与生命周期 |
| --- | --- |
| 地点纪念品定义 `reading: bind-local-text` | 可绑定文本的声明；不发放文本、不授予读取权限。旧包无需这个可选字段 |
| `ReadingMaterial` | 用户选定的真实文本元数据：不透明 fileId、原文件 hash / 字节数、解码文本 hash / UTF-16 长度、版本、完整作品或节选、允许范围、权利依据及选择回执；原文和本机路径留在主进程私有库 |
| `ReadingBinding` | 某 owner 的已取得书本实例与精确材料版本的绑定；含世界、地点、包版本、visit / event / item 身份。撤销后历史仍可解释 |
| `ReadingGrant` | 当前主进程激活、DSH 会话修订及回合内的短期授权；限定一个区间和模型路由。只存在于当前权限注册表，不进入存档、snapshot、工具结果或日志 |
| `ReadingChunk` | 给获授权 DSH 步骤的私有原文传输；绑定当前 grant / 材料 / 区间和实际 chunk hash，不是普通工具回执 |
| `ReadingProgressReceipt` | 主进程核对的 DSH 成功输入、原文片段 hash、完整模型输入 hash 和实际产物回执 / hash；只记完成步骤，不保存原文或内部推理 |
| `BookReadingView` | 只含显示名、实例 / 绑定 ID、可用状态和进度数字；不含路径、原文、grant、owner 或内部来源 hash；挂载在 `WorldLifeView.readings`，纪念品投影通过 `WorldSouvenirView.reading` 标记可绑定实例 |
| `WorldReadingCommand` | 书本窗口受限命令（`world.reading.bind` / `revoke` / `read` / `open`）；本机文件由主进程原生选择器读取，命令载荷禁止携带路径、原文、grant 或 owner |

owner 使用已有用户、角色、profile、dataRoot 四维身份。世界和包版本属于书本来源；不能因同名书、同一材料 hash 或同一地点而串用实例。材料版本变更要求新的精确绑定，旧进度不自动转给新文本。

## 主进程接入顺序

1. **用户选文件并限定用途。** 初期只支持真实本地纯文本 / Markdown；主进程有界读取并重算文件和解码文本 hash，不从旧证据库、工具结果、书名或封面自动补全文。权利依据是用户选择及其对应回执，不是模型作出的法律判断。读取原文的同意也不等于允许记忆抽取。
2. **验证实际书本。** `validateReadingBinding` 对照同 owner 的已发生 visit / event / item，核对该包版本是否允许绑定文本。尚未发生的取得计划、缺失实例、错误世界 / 包版本 / 事件均拒绝。已有绑定所需的历史包元数据应随来源保留，不能用当前升级后的包伪装旧来源。
3. **逐步取得当前授权。** 日常调度依旧由统一 Clock / Scheduler 决定。在每个 DSH 步骤前，主进程从当前活跃授权注册表取真实 grant，调用 `validateReadingAccess`。核对四维 owner、激活代次、会话 / revision / turn、有效时间、绑定状态、材料版本、文件和文本 hash、区间及当前隐私路由。
4. **传入精确片段。** 区间采用 UTF-16 `[start, end)`；允许区间须有序合并且不能重叠。单次最多 12,000 字符和 12,000 UTF-8 字节，以较小限制为准；源文本最多 2,000,000 字符、原文件最多 8 MiB。消费方按字符边界切片并独立计算 chunk hash，`validateReadingChunk` 核对区间 / grant / 实际 hash，再经私有通道进入 DSH。只有元数据不能完成这一步。
5. **记录事实和检查下一步。** `validateReadingProgress` 只能接收主进程从 DSH 实际回执 / 产物核对得到的旁路证明；模型不能自行填写 `VerifiedReadingExecution`。结果晚于授权到期仍可如实保留已在有效期内发生的成功输入与完成事实，但不能据此继续使用到期授权。下一步骤重新检查当前来源、隐私、额度与节奏，取消 / 重试仍归 DSH。

`follow-main` 与 `isolated` 必须匹配用户当前选择；独立隐私服务不可用时停止，不回退主模型。共享 schema 校验路由身份，主进程阅读服务（`src/main/world/reading.ts`）核对槽位可用性、DSH 执行和外部调用预算；合成端到端检查验证本机脚本链路，不等同于真实外部模型验收。

## 进度、撤销和恢复

`summarizeReadingProgress` 只接收已核验、持久保存的步骤回执，按 exact material revision / text hash / owner / binding 合并完成区间。相同回执不重复计数；同 ID 内容冲突拒绝。其他 owner、版本或绑定的记录不补入当前进度。

进度区分未读、部分完成和允许区间完成。只有用户明确选择为完整作品的真实本地源，而且整个源范围都有已核验步骤时，才显示 `completeWorkCoverage`。这表示源文本有完成步骤覆盖，不宣称模型理解、记住或读过未授权的作品剩余部分。节选全部完成也不是全书读完。

恢复 / 重启 / 重新继续只恢复材料元数据、绑定和已完成事实，**不能恢复 live grant**。新激活或会话修订不匹配时旧授权拒绝；撤销和源失效阻止新输入，历史产物仍为历史事实。没有合格材料或当前授权时不补算离线工作，不自动下载、购书或扫描书桌。

## 实现边界

WB12 已接入主进程命令消费、原生文件选择器、本机私有材料库、DSH 阅读执行器、礼物架受限投影以及 `.lca-save` 阅读历史与随笔归档（`src/main/world/reading.ts`、`src/main/world/reading-history.ts`），并通过 `pnpm test:world-wb12` 完成隔离合成端到端验收。日记、作息、加密、解锁与旧 `life/material` 保持原有边界；真实外部模型阅读窗口另按授权执行。
