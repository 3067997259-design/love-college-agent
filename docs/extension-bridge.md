# 扩展桥 v1 合同

状态：EX03 接入本地包生命周期与配置；EX04 接入事件、用户原文与受限模型提取；EX05 接入版本化决定、日程和本地番茄关联；IM02 接入独立制品 / 供应者家族，2026-11-10。当前支持 `tools`、`events.publish`、`originals.provide`、`decisions.publish`、`decisions.resolve`、`schedules.publish`、`artifacts.publish`、`providers.register` 与受限的 `service.read` / `service.describe`；其他能力显式拒绝。制品格式、默认零生产额度和私有读取见[制品与供应者](artifact-providers.md)。方向以[扩展总图](research/extension-map-20261109.md)为准，施工见[执行路径](research/world-bubble-goal-execution-path-20261109.md)。

合同源为 [extension-contract.ts](../src/shared/extension-contract.ts) 与 [extension-ports.ts](../src/shared/extension-ports.ts)。主进程拥有身份、权限、Clock / Scheduler、事实日志、隐私和安全投影。代码只在既有 DSH / Cordis 中运行；共享 DSH 子进程不是安全沙箱，协议限制不能阻止同进程恶意 Node 代码绕过服务。不得据此声称操作系统级网络、文件或密钥隔离。

EX03-I1 补充 [extension-runtime.ts](../src/shared/extension-runtime.ts)：现有 DSH 管理 IPC 的 `action: bridge` 接受 inspect / prepare / activate / revoke / request，IM02-I1 另加有限 `artifact-request` 私有家族。安装请求可附主进程已核验的 v2 包描述和完整 / adapter 指纹；目录字段仅限这个主进程内部通道，不进入 AppCommand 或模型参数。原管理请求、原 v1 返回字段保持兼容。

DSH 的 `ctx.lca.register(adapter)` 从调用它的 Cordis fiber 取得所有者，不接收 pluginId / scope 参数来授予权限。adapter.prepare 只返回版本 / 能力与健康读取结果，adapter.activate 得到主进程绑定的配置、作用域、signal 和受限调用方法；配置必须逐字段匹配清单，active lease 必须覆盖 required 且不得超出声明。`stage` 暂存同步贡献注册，全部成功才开放 active 准入；`own` 将已经建立的资源清理交给 Cordis，失败或撤销时逆序回收。这些回调和 AbortSignal 只存在于进程内，不能序列化成插件清单、IPC 或存档。EX03 才实现和验证该 API。

## 包、版本与兼容

主进程内部 `bridge` 回执只携带本次结果和生命周期状态，`items` 为空，不触发插件管理器完整清单扫描。管理页通过显式 `list` 和管理操作回执获取清单；停用回执只合并生命周期状态，不能把内部空清单解释为所有插件被移除。这样启动握手、撤销与私有分块读取不会重复承担管理器发现成本。

`lca: 2` 的纯内容包继续使用 WB01 的严格清单，只允许 `uses: ["world"]` 与 JSON 内容 / 素材索引。它不能增加 `.cjs`、DSH 入口、服务或脚本。混合包属于代码包：`content` 部分仍是纯数据，`dsh` 部分交给 DSH；内容注册表不执行代码。

代码包示例（不是已安装包）：

```json
{
  "lca": 2,
  "id": "example.connector",
  "name": "示例连接器",
  "version": "1.0.0",
  "hostApi": { "major": 1, "minimumMinor": 0 },
  "uses": ["events", "originals", "decisions", "schedules"],
  "dsh": { "directory": "adapter", "package": "example-connector", "engine": "0.2.2-rc.1" },
  "service": { "protocol": "mcp", "connectionKey": "connection", "permissions": ["read", "write"] },
  "capabilities": {
    "required": ["service.describe", "service.read", "events.publish", "originals.provide", "decisions.publish", "decisions.resolve", "schedules.publish"],
    "optional": []
  },
  "dependencies": [],
  "exclusiveSlots": [],
  "configSchema": [{ "key": "connection", "label": "连接", "type": "string", "required": true, "secret": false, "maxLength": 160 }],
  "dataSchemaVersion": 1
}
```

`dsh.directory` 内必须存在 `package.json` 和 `cordis.patch.yml`，包名和 DSH 版本需一致。第一版依赖固定到精确三段版本，不接受 `latest`、任意范围、未知下载或安装脚本。能力分 required / optional，重复或未声明接入点的能力拒绝；缺 required 拒绝激活。当前调用未获授予的 optional 能力时显式返回 `unsupported-capability`，不能静默 no-op；激活投影尚不提供未授予项清单。`artifacts` / `providers` 是同一个产物与供应者接入点的两个能力类别，IM01 定义、IM02 启用；声明供应者不自动选择或生成。

`service` 仅描述已单独配置的连接，不包含启动命令、URL 或凭据；连接值由主进程配置流程处理。`configSchema` 是 string / boolean / integer / choice 有限表单，不解释任意 JSON Schema、模板或脚本；secret 值只由主进程读取，普通投影只有字段说明。任何配置修改都改变审核版本，不能沿用旧激活授权。

完整制品指纹由宿主计算，覆盖清单、代码、资产、锁文件和随包依赖的每个普通文件。路径使用正斜杠，按精确路径排序；大小写折叠后重复路径、符号链接、目录跳出和 Windows 别名拒绝。摘要为 `SHA256(UTF8(canonicalJSON(sortedFiles)))`，每项是 `{path, bytes, sha256}`，包括清单自身；清单不嵌入自己的摘要，因此没有自引用。批准绑定该摘要。用户配置 / 缓存 / 日志不写进不可变制品目录。

现有 `apiVersion: 1` 本地 `.cjs` 的解析和原保证独立保留，不把旧包标为 v2，也不因 v2 失败回退到主进程 require。EX03 启用配置导入和生命周期投影；EX04 启用 `extensionPorts` 的事件 / 原文投影、用户原文方法及事件呈现命令；EX05 启用决定呈现 / 选择 / 核对和日程专注命令，均只接受主进程绑定的书页请求。

## EX03 当前安装与配置

“添加 DSH 扩展”选择含 `lca.json` 的完整目录。主进程先检查全部文件，再复制到本存档的候选目录；批准绑定完整 SHA-256，执行前再次核对。上限为 20,000 个普通文件、合计 100 MiB、相对路径 160 字符。拒绝链接、Windows 别名和大小写冲突，以及 `secrets`、`.env*`、`.git`、`.npmrc`、pnpm hook 文件；不会读取这些凭据 / 配置文件的正文。

当前适配包需为 ESM，`package.json` 的 name / version 与 v2 清单一致，`engines.dsh` 为 `0.2.2-rc.1`，`main` 是目录内的 `.js` / `.mjs`，`dsh.bundle.patch` 为 `./cordis.patch.yml`。补丁只允许如下一个本包入口，不接受覆盖核心行、嵌套入口或可执行配置：

```yaml
- insert:
    - id: hello-extension:lca
      name: hello-extension
```

`dependencies` / `optionalDependencies` / `devDependencies` / `scripts` 必须缺省或为空，不接收 `node_modules`。随包库可作为普通相对导入文件 vendoring，并计入完整指纹；peerDependencies 只能精确匹配已固定运行包中的版本。安装复用 DSH 官方包管理器，强制 offline、ignore-scripts、ignore-pnpmfile 和关闭自动 peer 安装。安装后再比对实际包目录与已批准适配目录的每个文件；不会为缺失依赖联网补装。现有旧 DSH bundle 的单独构建批准行为保留。

安装默认停用。配置通过原生文件窗口导入 UTF-8 JSON 对象，字段 key 和值必须严格匹配 configSchema；不做字符串转数字、默认凭据补填或未知字段保留。配置存于主进程管理的 `connections/extension-v2.json`，书页只显示字段说明；启用时不能改配置。包源码、配置和普通操作回执分开保存。依赖、配置、指纹通过预检后保存启用意图，重启 DSH 后才尝试激活；“已保存启用”不等于已激活。

完整预检在 DSH spawn 前进行。模块只在 DSH / Cordis 中装载；顶层 `apply` 仅注册 adapter，不能自行启动业务。示意：

```js
export const inject = ['lca', 'tools']
export function apply(ctx) {
  ctx.lca.register({
    prepare() {
      return { protocolVersion: 1, packageId: 'hello-extension', packageVersion: '1.0.0', supportedCapabilities: ['tools'] }
    },
    activate(api) {
      api.stage('tools', () => ctx.tools.register({
        name: 'hello_extension', description: 'A local greeting',
        parameters: { type: 'object', properties: {} },
        output: { schema: {}, render: (_args, value) => [{ type: 'text', text: value.text }] },
        execute: async () => ({ text: 'Hello' }),
      }))
    },
  })
}
```

Cordis 根据真实调用 fiber 确认注册所有者，adapter 不传自己的身份。`stage` 只提交同步注册函数，必须返回 disposer；`own` 登记已经创建的资源。激活失败逆序回收已登记贡献；代码必须遵守该合同，这不是任意 JavaScript 的沙箱。主进程只读取、校验包文件，不 require 社区代码，也不新建模型执行循环。

租约最长 24 小时；到期、停用、断连先关闭准入，清理不确认则需回收共享 DSH。启动失败保留启用意图与失败记录，并隔离该包；下次启动不会自动重试它，其消费者也不能激活。用户可先停用，修正配置或重新审核升级包，再启用。依赖失效不阻断无关包。卸载和升级需停用并完成运行时重启，保留候选源副本、事实、产物与操作历史；升级不允许把同一包 ID 换成另一个 npm 名称。

## 身份、租约与消息

| 标识 | 含义与更换条件 |
| --- | --- |
| owner | userId / characterId / profileId / dataRootId，由主进程当前配置绑定；都是 opaque ID，不是路径 |
| scope | owner 加可空的 worldId / projectId；不能借同名地点跨世界，也不能随项目变更扩大校园账户范围 |
| pluginId / instanceId / generation | 包、宿主实例和本次激活代次；停用撤销，重启 / 再启用分配新代次；不从存档恢复可执行租约 |
| bindingId | 宿主登记的范围 / 外部连接身份；同一已核对身份可跨代次保留，改变 owner、账户或数据集必须重新绑定 |
| serviceInstanceId / datasetEpoch / accountScope / bindingEpoch | 外部后端身份、数据集恢复代次、账户范围和绑定版本；不复用插件 generation 替代它们 |
| conversation.sessionId / revision / turnId | 当前对话和来源资格；“重新继续”改变 revision，即使插件未重启也会撤销旧选择与模型读取 |
| operationId / requestHash | 一次业务操作的稳定编号与内容摘要，不能在超时后换号重发 |

调用方只传 `bindingId + instance + capabilityLease`，信封不接受 `scope` / `owner` / `confirmed_by_user`。但语法正确的伪造 ID 仍能通过 schema：实际准入必须匹配主进程登记的 **传输连接、实例、代次、绑定与租约**，不能信任插件自报。校验在准入、提交副作用前、使用异步结果前三处执行。业务调用还需权限 / 预算 / 节奏检查；与对话有关的读取和决定再检查 conversation revision。

租约是主进程私有、可撤销且有时限的记录，含 exact capabilities 与允许的 authority。prepare / reconcile 只允许 `service.describe` / `service.read`，authority 为空；active 才能使用被批准的业务能力。四种 authority 复用 WB01，声明不等于宿主赋权。普通外部观察不能凭清单得到 `local-rule` 或 `work-receipt` 权威。

所有时刻使用非负安全整数毫秒；LCA 业务时间取 Clock，外部 occurredAt 仅是来源声明，不能操纵 LCA 时钟。ID 不用于拼接任意文件路径。普通回复只有固定错误或有界操作回执；原始异常、配置、任意 JSON / RPC / 文件地址不进入公开信封。

## 生命周期与停止

顺序为 inactive → preparing → activating → active；暂停到 paused，停用到 stopping → inactive，启动或停止故障可到 failed。只有 active 可准入新业务；enabledIntent 与实际阶段分开。主进程登记每个实例拥有的工具、订阅、调度和在途调用，Cordis 管理其实际资源。

1. preparing：读取并校验完整制品、依赖图、必需能力、独占槽和配置；不加载第三方代码。无副作用握手只能读协议 / 健康，不启动扫描、不创建居民、不自动发言。
2. activating：DSH 创建本代资源，贡献暂存。全部成功后提交 active；失败逆序 dispose 暂存资源，不公开半套入口。
3. paused：禁止新的自主动作和唤醒，仅允许另行限定的收尾 / 只读核对；恢复不追赶遗漏业务。
4. stopping：先撤准入、租约、待呈现 token 和来源资格，再取消 / 注销 / dispose。停依赖前先撤下消费者；已发出的外部动作保留原编号。
5. 超时或无法证明资源清理时报告 restart-required。若回收共享 DSH，明确受影响会话数与恢复状态，不能伪称只杀了某一个插件。disposed 必须无登记资源且不再准入。
6. 卸载只在已停止后移除代码，保留事实、用户产物、操作账本和可导出数据。缺包历史可读，恢复存档不加载历史代码或重放批准。

完整的运行时停止 / 回滚证据见 [EX03 回执](research/world-goals/EX03-receipt.md)；schema 只能拒绝相互矛盾的状态描述。当前尚未实现 paused 的节奏业务，不能把该枚举当作已有后台调度能力。

## 幂等、撤销与未知结果

canonicalJSON：只含通过 schema 的 JSON 值，递归按 JS 字符串比较顺序排序对象 key，数组保留顺序，不规范化 Unicode，不添加空白，以 UTF-8 编码。`requestHash` 由宿主重新计算，不能只保存来包提供的值。普通插件请求摘要输入为 `{protocolVersion, pluginId, bindingId, method, conversation, payload}`；不含 operationId、lease 或 generation。

宿主 `decisions.resolve` 的语义 payload 为 `{decision, optionKey}`，其中 decision 不含自身 optionsHash；其他 proof / presentation / token / operationId / requestHash 不进入摘要，避免循环或令同一业务内容随传输令牌改变。`originals.read` 的语义 payload 为 `{source, purpose, route, start, maxChars}`。`operations.reconcile` 使用被核对的原 operationId 与原 requestHash。所有摘要固定在协议版本 1 下；未来改规则须升版本。

同一 owner / plugin / binding 下，同 operationId、同摘要返回原持久回执；异摘要返回 idempotency-conflict。已发出的写入只读核对，不把没有找到回执等同于未执行；新代次只有新的读取授权可以核对旧操作。幂等检查与执行登记必须原子化，选择同样使用版本 compare-and-swap。

| outcome | effect | 允许的下一步 |
| --- | --- | --- |
| pending | none / possible | 等待或取消等待；可能已发出时不能断言撤回 |
| committed | confirmed | 保留事实和版本，不重复执行 |
| rejected / cancelled | none | 拒绝 / 已证明未提交；需要新决定才可创建新的业务操作 |
| outcome_unknown | possible | 原编号只读核对；取消 UI 等待不改成 cancelled |

迟到结果不能更新已撤销实例的活动投影、唤醒或原文资格；已经发生的外部事实可以在新的受权核对中追加记录。重新继续撤下上下文和派生记忆，不回滚远端事实。

## 事件与受限原文

EX04-I1 补齐 `ExtensionPortsView.events` 与 `extension.event.presented`：投影区分 book / model 的状态，呈现命令只接收宿主短期 token，主进程负责绑定实际 book client 和确切事件版本。用户原文方法使用独立 `lca:user-extension-original` channel。运行时与实际书页证据见 [EX04 回执](research/world-goals/EX04-receipt.md)；呈现记录证明卡片进入可见书页，不证明用户已经阅读或理解。

EX04-I2 为激活适配器提供只读 `bindingId`，供来源引用使用。它来自 active lease，不根据 instanceId 或插件自报配置推断。

事件有稳定 ID / version / dedupeKey、来源引用、occurredAt / expiresAt、batchKey 和 urgency。去重范围包含 binding；同去重键不同内容应拒绝冲突。宿主以接收时钟限制最大 TTL、队列大小和合批数，重启后先过期，不追赶已错过活动。snapshot 是初次历史快照，不能逐条宣称刚刚发生。urgent 也不是绕过专注 / 熄灯或系统通知权限的凭证。

recorded、book presented、model input-succeeded 是不同事实。创建卡片不算显示，工具回执不算输入成功，自动事件不递归变成经历。DSH pre-step 校验主进程发出的逐次输入收据或真实会话家族邮件记录，直接调用 Agent followup / steer / inject 的无授权内容会被拒绝。合法旧家族回执仍按原来源机制退役；它不会阻止同时到达的新用户输入。此检查不是对同进程恶意 JavaScript 的安全隔离。

2026-11-11 复核修正：pre-step 从本次收件批次剔除未授权条目，保留同批合法输入；扩展回合结束或故障时释放易失输入门禁。租约有效性由签发宿主的 `current()` 按同一个 watchdog Clock 判断；业务 Clock 只用于事件、来源和用户授权的期限，快进业务时间不使宿主租约提前失效。真正的租约到期仍会撤权，不承诺无限期续约。停用先关准入并发 AbortSignal，再有界等待在途调用完成；未完成的调用仍要求回收宿主。

originals.offer 只登记有限元数据与精确来源版本 / 哈希，不附原文。用户 readExtensionOriginal 使用当前 book client 的短期 viewToken，单独返回用户专用内容。模型读取由主进程生成有用途、当前回合、来源租约、路由和长度限制的 grant；独立隐私失败关闭业务，不能改走主模型。用户查看不发出模型 grant，模型也不能传用户 token 借道读取。

private originals.read / original reply 是主进程与绑定适配器之间的独立传输。每片最多 32,000 UTF-16 code units，必须给范围、全文长度、片段哈希和截断标记；主进程核对它与 outstanding grant、来源版本、实际文本哈希一致。原文不进入普通工具回复、状态快照、日志或存档中的可执行授权。只在成功模型输入后，按现有来源规则登记允许片段；提取输出和旧证据不能递归补入记忆。retire 必须同时撤下句柄、排队事件、在途结果和重新继续后的来源资格。

EX04 的实际限制与实现：

- 事件与元数据 TTL 最长 24 小时，待投递 / 未知事件最多 128 项，未失效原文句柄最多 128 项；同绑定 / batchKey 最多合并 16 项，书页各显示最近 64 项。urgent 仍受专注、熄灯和安静模式限制。模型投递前持久登记 outcome_unknown；缺少成功输入确认时不自动重放。更新版本撤销旧批次，旧确认不能确认新版本。
- 宿主 token 绑定 book 主 frame 的真实 client ID、版本、代次和对话 revision，5 分钟失效；普通快照 / 小窗 / 诊断没有可用 token。书页 IntersectionObserver 与页面可见状态触发呈现回执，原文只在用户点击后读取。
- 模型只能用 `list_extension_sources` 查看有限元数据，在当前明确用户回合用 `extract_extension_source` 请求提取。主进程选择 privacy / chat，无工具的既有 JSON 任务端点处理本次原文，工具只收到有界摘要与事实。独立隐私失败不回退；跟随主模型需新的读取。用户主动读取在安静模式仍可进行，熄灯 / 睡眠仍拒绝模型步骤。
- 当前每次只读取前 24,000 UTF-16 单元，60 秒 grant；截断明确标记，没有自动遍历全文。完整片段同时核对全文摘要；截断片段核对片段摘要和来源声明，不能据此声称已验证未读全文。原文输入回执只含来源、范围、源片段 SHA-256、路由和回合，不含正文；该 SHA-256 不是隐私脱敏后完整模型请求的摘要。
- `extension-ports/events.jsonl` 是上限 32 MiB 的 append-only 事实账本，写后 fsync。截断、损坏、外部修改或写失败关闭该通道并保留文件，不清空历史、不阻止其他应用功能。代次、来源退役、版本、路由 / 模型改变和重新继续会拒绝迟到结果；输入事实固定 `memoryEligible: false`。
- 当前验证的是同一数据根冷恢复。扩展配置、代码和该独立账本尚未进入 `.lca-save` allowlist；不能把这里的重启证据称为扩展私人存档恢复验收。未完成真实服务、安装包与长期日用验收。

## 决定、日程与安全投影

决定带 case ID / version、精确 options、expectedVersions 与过期时刻。`optionsHash = SHA256(UTF8(canonicalJSON(decision without optionsHash)))`，覆盖标题、说明、选项影响、来源、版本和期限，防止只保留 key 却改变含义。宿主核验摘要并签发绑定 book client / conversation 的 viewToken；renderer 实际显示后提交 presented，宿主才记录 presentation。choose 必须指向当前已显示 token 和现有 optionKey，生成一次性 choice proof。两窗口同时选择时最多一次成功；旧版本、旧 revision、停用后的 token 失效。

适配器获得的 decisions.resolve 必须匹配 case、显示版本、optionsHash、选项、操作编号、内容摘要和当前对话；后端仍需 expectedVersions 和它自身的幂等事务。发送成功不是完成，丢失回执进入 unknown，再核对同操作。来自其他客户端的决定应刷新当前卡片而非继续套旧选择。

日程只有结构化 deadline / event / block，时间可 unknown，时区必须由运行时识别。已接受安排与 proposed 分开；未接受变更用独立条目 ID 和 replaces 指向原 ID / version，不覆盖原条目。标题不静默裁切；合同上限 2,000 字符，超限必须明确拒绝 / 提供另行定义的阅读路径。快照带窗口、游标、asOf 与来源健康；完整快照可替换该窗口，增量必须精确衔接 previousCursor 并保留 tombstone，缺数据不显示成空日程。

番茄只保存 binding / item / plan / block / version 与本地标题快照，使用核心已有确认和开始流程。插件停用后已开始的本地计时继续；计时结束不自动产生远端完成 / 提交事实。重新连接后写回进度需要新的具体选择。

EX05-I1 的 `PomodoroPlanView.external` 为宿主绑定的可选来源快照，保留完整日程标题（最多 32,000 字符）；核心计时器的短 label 独立显示，不替代完整来源。`PomodoroPlanInput` 不含该字段，renderer / 模型不能自报来源关联；旧投影可缺省。EX05 已接入 journal 校验 / 持久化和完整标题显示。只可关联当前可用、已确认且尚未结束的 block；在计时空闲且没有待定草案时生成一个标准 25 分钟专注草案，保留当天已完成计数。若替换已有计划，现有计划卡明确提示；确认时再次核对来源版本。重新继续只撤下未确认的外部草案，已确认的本地计划独立运行。

EX05 运行规则：

- 选择记录先 fsync，再调用适配器。任意两客户端、重复点击或丢失响应都不能再次提交同一 case / version；没有终态的旧操作也会阻止新版本自动重试。`operations.reconcile` 查询原 operationId / requestHash，允许同一 binding 的新运行代次只读核对；不会复用 choice proof 或再调用 resolve。
- presented 由可见书页中的选项说明尾部进入视口后报告；它证明渲染位置已经呈现，不证明用户阅读或理解。token 绑定客户端、当前对话、版本和运行代次，最长五分钟；选择 proof 只存在当次私有请求中。普通账本只保留 presentation ID，不持久化 token / proof。
- 同一来源 ID / version 的摘要必须一致。决定最多有效 24 小时；新版本、withdraw、过期、来源退役、停用和重新继续撤销旧选择资格。迟到写回不恢复资格，保留未知并等显式核对。
- 日程游标不能回退；有序 delta 只接当前 cursor 和相同窗口。失败 / stale 同步保留上次条目、窗口和数据时刻，标记健康状态，之后必须取得完整快照才能恢复增量。删除版本和曾确认的条目身份跨窗口保留，旧条目不能复活，proposed 不能覆盖曾确认的同 ID 安排。
- 配置内容或已批准代码指纹变化时轮换随机 binding，不能把旧卡片 / 操作套到新连接。内容相同的配置和普通重启保留 binding；旧 catalog 缺字段时保留原 instanceId 兼容。未知操作事实保留，但跨新 binding 的核对会被拒绝；旧连接的独立核对与重新绑定 UI 尚未提供。

实现和合成证据见 [EX05 回执](research/world-goals/EX05-receipt.md)。扩展独立事实账本仍未纳入私人存档；核心番茄 journal 的来源快照持久化不代表远端数据或扩展整体恢复完成。

普通 `extensionPorts` 快照只含有界内容与受控 token，不包含 capabilityLease、选择凭据、原文、连接值、私有路径或远端任意 RPC。书页由 LCA 渲染，插件不传 HTML、组件、脚本或 DOM 操作。token 校验属于主进程，schema 并不能证明用户确实看见或选择。

## 验证与后续

SH05-I2 为私有操作回执声明可选的 `publications`：仅允许已有记录、日程、原文元数据、决定和制品发布格式，至多 32 项、整份回复不超过 512 KiB。只有明确终态可以携带更新。消费方必须先核验并保存原操作回执，再按当前会话、代次、来源和各端口权限处理更新；允许更新失效，但不能因此重新提交原决定。没有服务 RPC、原文块、执行动作、事件广播或模型回合。SH05 已按此顺序接入；更新使用内容摘要对应的稳定发布 ID，与适配器显式发布幂等合并。

SH05-I1 声明 `records.publish` 通用只读记录端口，供来源健康、无日期事项、通知和规划缺口等非日历数据使用。每项保留来源版本、完整标题、有限纯文本字段及关联原文 ID；没有任意组件、HTML、可执行动作或 renderer RPC。单页最多 128 项、256 KiB，超限拒绝，不裁切。`previousCursor: null` 开始一组新快照，后续页只允许精确续接；`complete` 指全部页已取得，`health` 独立表示来源情况，完整分页仍可是部分来源失败。历史投影的可用性由主进程重新计算，不能从存档恢复为活动授权。SH05 已接入缓存、来源检查、严格分页合并和通用书页。每个作用域最多 16 组、每组最多 1024 条/4 MiB；倒退 cursor、同版本异内容和旧墓碑复活拒绝。失败保留上次数据时刻与内容，分页完整不等于来源健康。独立存档只导出只读历史，恢复不注册来源授权。

SH04-I1/I3/I4 增补独立 `stdio-v1` 服务封套、完整来源/选择文本与 128 个版本的回执。实现由 SH04 消费：清单声明有限 read/proposal 方法，主进程持有本机启动配置和临时 HMAC 密钥；原文/决定/制品的私有请求直接发送给独立服务，DSH 不取得签名、grant 或任意 RPC。每连接单飞、4 秒等待、有界 JSON、无自动重试；失联会退役活动缓存。成功提取引用只在内存中保存当前绑定/会话/来源/路由与期限，用户查看和失败提取不会产生引用。接入实例及边界见[校园 facade](campus-facade.md)。

接口负例和旧格式兼容见 [extension-contract.test.ts](../tests/unit/extension-contract.test.ts)。EX02 验证类型、有限数据格式和可判定规则；EX03 验证实际 Cordis 生命周期与制品；EX04 验证持久事件、原文 / 隐私 / 来源退役；EX05 验证实际渲染、选择竞争、日程和两个合成包组合。真实服务和实际安装仍是分别授权的 QA02 / QA03。

## hostApi 1.1：声明式书签页、命令、包资产与世界端口

2026-11-11 增补 `hostApi: { major: 1, minimumMinor: 1 }` 的类 Modloader 声明式扩展契约（见 [extension-contract.ts](../src/shared/extension-contract.ts)、[extension-ports.ts](../src/shared/extension-ports.ts) 与 [ExtensionSheet.tsx](../src/renderer/src/book/sheets/ExtensionSheet.tsx)），解除宿主应用对具体插件 ID 的界面硬编码：

1. **声明式书签页与分组布局（`views`）**：扩展包在 `lca.json` 中声明 `views.bookmarks`（最多 2 个书签页，含标签、内置或包内图标及固定语法槽位：`toolbar`、`decisions`、`schedules`、`records`、`events`、`world-presence`）与 `views.scheduleContribution`（只把 `confirmed` 条目并入原生「安排」页的「接下来」时间轴，待办决定与原始记录留在扩展自有书签页）。渲染端不加载插件 React 组件或 HTML。
2. **用户发起的受控命令（`commands.register` / `commands.invoke`）**：支持 `effect: 'read' | 'write-confirm'` 与有限参数描述 `argsSchema`。`read` 命令由可见书页签发一次性 `commandToken` 直接派发；`write-confirm` 命令先创建宿主确认草稿，用户显式确认后才发出一次性 `commandProof`，超时或断联进入 `outcome_unknown`，仅支持同 `operationId` 只读 `operations.reconcile`。
3. **包内不可变静态资产（`assets`）**：扩展包声明哈希绑定的相对路径静态图片（`image/png`、`image/webp`、`image/svg+xml`），主进程经受限 `readExtensionAsset` IPC 核验已安装包目录、文件字节数与 SHA-256 后返回字节，SVG 额外拒绝 `<script>`、`foreignObject`、内联事件与外部引用。
4. **世界在场、书桌邮戳与纪念物墓碑（`world.presence.publish` / `world.postmark.publish`）**：授权 `world` 端口的扩展可发布有 TTL 的异界在场状态与最多 1 枚书桌邮戳（不改写本地物理地点枚举）；来自已卸载或停用扩展包的世界纪念物保留历史记录，界面回退为手绘轮廓墓碑卡片（`tombstone`），不静默抹除共同经历。
5. **校园助手归位**：`plugin-packages/campus-assistant/lca.json` 升级至 `hostApi 1.1`，自带独立「校园」书签页与「核对最新数据」命令，主应用移除针对校园插件 ID 的预制分支。单元测试见 [extension-modloader-contract.test.ts](../tests/unit/extension-modloader-contract.test.ts) 与 [extension-commands-and-assets.test.ts](../tests/unit/extension-commands-and-assets.test.ts)。
