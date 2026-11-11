# 世界泡阶段审计核实与修订

审计对象为 `ada6054..1621137` 的 50 个线性提交；此次以 `1621137` 为基线，在 `D:\lca-workspace\worktrees\lca-world-bookstore` 的 `codex/world-stage-review` 上增量修订。原协调 checkout、原阶段分支和冻结归档引用保持不动，没有合并、推送或发布。

外部审计原件：`world-bubble-stage-review.md`，SHA-256 `8ca7f877f742863dffd47db64c0ab5a5702bd9c09cc950c1f093a5aa4b576c8b`。同时查阅其 `scratch/review/` 下的分阶段附件。下文的判断来自源码与本轮离线验证，不把报告中的测试结果当作本轮执行结果。

## 结论与需要修正的审计表述

两个 Blocker 成立并已修复。报告指出的大部分代码缺口成立；无需推翻架构。以下结论或改法不能照单执行：

1. **IM-F5 不是当前基线的未修缺陷。** `b9d0595` 已是 `1621137` 的祖先，当前 preload 清单包含修订。它是独立检出较早 IM 阶段时的定位提醒，不再计算为当前待修 Major，不重写历史分支。
2. **SH-F08 的现象成立，但建议的放行方式不成立。** 丢失证据且尚未识别来源的 `c:*` 候选确实不能忽略；旧校园伪邮件也可用 `c:*`，因此无法由前缀证明它是普通 IMAP。把证据缺失解释为 `false` 会恢复旧校园记录的写权限，违反 SH05。已识别普通 IMAP 的分类缓存允许忽略；未知来源保持只读。本轮纠正测试替身的缺失证据行为，并补两类分支回归，不改生产权限。
3. **“长期测试必然卡顿、512 MiB 必然崩溃、24h 后全面失联”表述过强。** 写放大、重复哈希/锁、跨时钟域比较确实存在；具体结果受历史规模、字符串编码、运行时限制及 Clock 是否快进影响。EX-F04 本轮修复业务快进误判，真实签发时钟的 24 小时租约失效仍按权限合同生效，没有自动延长授权。
4. **IM-F4 不采用仅信任大小增加的尾部缓存。** 这会遗漏旧前缀被篡改后再追加的情形。实现按完整文件身份、大小、mtime/ctime 缓存；任一变化重新验证整条链。稳定只读不取写锁，变更仍在锁内核对。
5. **WB-F02 是门禁缺口，不是既有素材已串用的证据。** 现存 10 次合成均匹配各自请求的底板和遮罩；已补请求级强制绑定。没有重新生图，也没有因此宣布脸型或自动审图能力通过。
6. 主报告 R1 提到的 **WB-F04** 未在正文定义，但 WB 附件明确为左向人物丝带可见性，按既有美术规范修复。附件 **WB-F05** 的历史混合提交属实，只改进后续分批，不改写提交；**WB-F06** 用新证据内联既有批准的必要字段，原冻结档案保留。

## 逐项核实与落点

| 项目 | 判断与处理 | 核验落点 |
| --- | --- | --- |
| EX-F01 | 成立；终结、失败、取消和用户接管清除扩展输入权，端口退役同步取消投递 | `dsh/execution.ts`、`extensions/ports.ts`；旧码先复现三种终结后用户消息被拒，修后通过 |
| SH-F01 | 成立；同目录恢复在可逆事务中退役实时扩展和制品目录，保留回滚副本 | `backup/restore.ts`、`validation/extension-history.ts`；同目录 T1/T2 恢复 |
| 0A-F1 | 成立；房间目录首次投影即规范化旧 ID，旧日志不改 | `room/projection.ts`；兼容投影单测 |
| 0B-F1 | 成立；只有有窗台线稿的物品参与三槽轮换，文字物品入抽屉 | `life/service.ts`、`SillItems.tsx`；缺包和混合物品回归 |
| 0B-F2 | 成立；提议拒绝/改期不携带旧出行回执 | `life/tools.ts`；工具回执回归 |
| 0B-F3 | 成立；以当天实际出发判已访问，重新提议使用唯一 ID | `life/service.ts`；取消提议与同日重邀回归 |
| 0B-F4 | 成立；无变化只写小水位，当前生活投影限 1 MiB，历史不删 | `journal/schema.ts`、`life/service.ts`、`life/schema.ts`；8 小时快进与丰富历史边界 |
| 0B-F5 | 成立；0B 访问未到获取阈值且无已见事件时不预告纪念品 | `life/reference.ts` |
| 0B-F6 | 成立；建议时刻已过或已有后续出行时退役改期副文案 | `ScheduleSheet.tsx` 及生活展示 helper |
| EX-F02 | 成立；只剔除无收据输入，保留同批合法用户/家族消息；准入前暂存 turn/start，拒绝输入不制造用户回合/前台失败旁白 | `dsh/lca-bridge/input-gate.js`、`index.js`；混合输入合同、真实端口主账本与 DSH 家族场景 |
| EX-F03 | 成立；启动和配置变更后收集 v2 secret 字符串，旧值继续脱敏 | `dsh/extension-catalog.ts`、主进程 `index.ts` |
| EX-F04 | 成立；租约统一由签发方 `auth.current()` 判活，不与业务 Clock 混比 | `extensions/ports.ts`、`artifacts/hub.ts`；业务快进两天和撤销回归 |
| EX-F05 | 成立；等待实际在途调用 settle 后判清理结果，超时仍保留不确定 | `dsh/lca-bridge/v2-service.js`；AbortSignal 后异步完成与不退出两类 |
| EX-F06 | 成立；模型热保存先同步退役扩展、端口、制品、技能的旧宿主状态 | 主进程 `index.ts` |
| EX-F07 | 成立；补记 `yaml@2.9.1` 的 ISC 许可 | `THIRD_PARTY_NOTICES.md`；本地包元数据核对 |
| IM-F1 / SH-F05 | 成立；两个新增私有根加入统一文件与项目守卫 | `dsh/private-roots.ts`、主进程 `index.ts`；嵌套路径拒绝 |
| IM-F2 | 成立；未发送且额度已释放的恢复路径幂等取消 | `artifacts/hub.ts`；释放后崩溃窗口 |
| IM-F3 | 成立；先完整校验请求，首条事实落盘后才发布任务；失败退额并抛错 | `artifacts/hub.ts`；非法参数、落盘故障与时钟推进 |
| IM-F4 | 成立；已验证事实/配置缓存、稳定 policy 无写锁、单视图 scope、连续预览复用验证字节 | `artifacts/facts.ts`、`budget.ts`、`hub.ts`、`extension-catalog.ts`、`ArtifactPanel.tsx` |
| IM-F5 | 基线已修；不重复修补 | 祖先提交 `b9d0595` |
| IM-F6 | 成立；启动清理本工具可识别的遗留 tmp，保留活进程、未知文件及最终 blob | `artifacts/managed-store.ts`；硬链接崩溃恢复 |
| IM-F7 | 成立；PNG chunk 在 ASCII 解码前验证原始字节 | `artifacts/managed-store.ts`；高位别名负例 |
| IM-F8 | 成立；未知任务保留当前有效性约束，核对/取消也检查有效性 | `artifacts/hub.ts`；撤销后未知任务回归 |
| SH-F02 | 成立；脚本入口必须列入 hash，拒绝 eval/module 参数绕过，核对 cwd 真实路径 | `extensions/service-config.ts`、`service-transport.ts`；入口、参数与祖先 junction 负例 |
| SH-F03 | 成立；明确尚未发送的本地 busy/关闭，转为无副作用失败；发送后未知不降级 | `dsh/host.ts`、`extensions/service-transport.ts` |
| SH-F04 | 成立；成功配置提交或卸载后回收无引用连接记录，失败保留旧记录 | `dsh/extension-catalog.ts`、`extensions/service-config.ts` |
| SH-F06 | 成立；v2 campus 启用意图阻止旧 MCP 接管 | 主进程 `index.ts` 的 `campusEnabled` |
| SH-F08 | 现象成立、放行建议不采纳；补真行为测试，保留无法识别来源时的只读边界 | `campus/service.ts`、`mail/evidence-vault.ts`、`campus-confirm.test.ts` |
| WB-F01 | 成立；可选书也检查已观察到的异常与不确定朝向 | `shared/world-scenes.ts`；不把合理展示动作自动判错 |
| WB-F02 | 成立；compose base/mask 必须匹配本请求签发输入 | `art/tools/place-workflow-core.ts`；同批其他输入替换负例 |
| WB-F03 | 成立；拒绝孤立 UTF-16 代理项，保留有效增补字符 | `shared/world-reading.ts` |
| WB-F04 | 附件定义成立；左向人物不能声明丝带不可见 | `shared/world-scenes.ts` |
| WB-F05 | 历史粒度问题成立；后续分批，不改写历史 | 本轮提交序列 |
| WB-F06 | 成立；新证据内联既有批准四字段及原文件 hash | [素材复核证据](evidence/world-review-art-20261111.json) |
| 本轮追加：内部 bridge 扫描插件清单 | 在新旧代码运行时对照中发现；私有回执不再触发完整管理清单发现，管理动作保留显式清单查询 | `dsh/lca-bridge/index.js`、`dsh/extensions.ts`；生命周期与实际书页回归 |
| SH-F05 附件另一子项 | 成立；记录与日程导出 ID 增加各自类别，避免名为 schedule 的记录集合被覆盖 | `extensions/history.ts`；双集合存档测试 |
| SH-F06 附件另一子项 | 成立；已无候选接收方的旧 v1 工具返回 unavailable，不能伪报交付成功 | `plugins/registry.ts` |
| SH-F07 | 覆盖缺口成立；新增无后端依赖的纯 Python 关卡与默认单测入口，未配置 Python 如实跳过 | `campus-protocol-check.mjs`、`campus-python-protocol.test.ts`、测试说明 |
| IM-F9 | 探针结论强度不足成立；加双进程起跑屏障、精确额度错误及重开后的完整账本验证 | `artifact-providers-probe.ts`；实际 Electron 原生 SQLite 两进程通过 |
| IM-F10 | 成立；来源 TTL 阻止新的生成、导入和缓存复用，已有文件读取与明确退役分开 | `extensions/ports.ts`、`artifacts/hub.ts`；过期前签发/过期后使用负例 |
| IM-F11 | 界面和通道细节成立；核对按钮依赖可用且支持 status 的供应者，保留冷恢复重绑；文字截断按实际长度；普通端口拒绝制品回执 | `ArtifactPanel.tsx`、`dsh/host.ts` |

表中 main 路径均相对 `src/main/`，shared 路径相对 `src/`；具体改动、边界和用例见各批回执。

附件还涉及这些历史、权限或条件性问题：

- **0A-F3 的授权疑问可以排除。** 当前任务会话有用户对原问题的明确回复“允许婉拒或改期，并说明原因（推荐）”，回执 `call_3198d43c06504af7ad6d1a5da362e839`。D1 保持已确定，无需重新批准。
- **0A-F4/F5/F6 的可修细项已处理。** 冻结二地点映射增加逐日旧公式断言，0A 冒烟注册为 package 命令，界面统一取当前地点最后一个 away，去掉 `data-away` 的逆向旧名映射。未知地点通过动态夹具覆盖，确实未按原计划放入静态 legacy JSON，这项偏离在此补记。0B 已批准六地点新规则，不再要求新选址与旧二地点逐日一致；增加地点改变分布是规则变化，不能直接认定为当前缺陷。注册表缺省独立构造用于无需主进程初始化的独立调用；常规服务传入已有 world，不贸然改为会在未初始化时抛错的全局单例。
- **EX-F07 的 optional 声明过强，已收窄文档。** 当前是在调用未授予能力时显式报错，尚无激活阶段的未授予清单。没有为修正文案另扩公共接口。
- **EX-F08 的历史验证缺口成立。** `f0fce32` 已撤回错误 typecheck 声明，EX05 当前台账也已完成；本轮补 EX03 索引并验证当前树。没有补造旧 `e37eec6` 单独 clean checkout 的通过记录，当前通过不能倒推那个中间提交。
- **EX-F09 是明确有前提的未来风险。** 当前主进程运行态发送 steer，空闲态才 followup；没有复现当前路径更换在途模型。未来增加运行态 followup 调用方时，需要同步增加排队路由合同，不能把这项条件性提示算作当前已发生故障。
- **0A-F2、SH-F09、WB-F05 是历史提交边界问题。** 中间态和多余空行事实接受，已采用分批增量修订；不重写冻结历史或把流程问题描述为当前运行时故障。

## 分批提交

| 批次 | 提交 | 回执 |
| --- | --- | --- |
| R1 场景/阅读接口 | `fd65a51` | [R1](world-goals/REVIEW-R1-receipt.md) |
| R2 扩展/存档/制品边界 | `7770d20` | [R2](world-goals/REVIEW-R2-receipt.md) |
| R3 生活水位接口及测试修正 | `47c4e18`、`9cf9f0e` | [R3-I1](world-goals/REVIEW-R3-I1-receipt.md) |
| R3 事实与读取性能 | `617b395` | [R3](world-goals/REVIEW-R3-receipt.md) |
| R4 制作链绑定及类型修正 | `dda25a7`、`9d911be` | [R4](world-goals/REVIEW-R4-receipt.md) |
| R5 运行时发现与补充边界 | `50bf141` | [R5](world-goals/REVIEW-R5-receipt.md) |
| R6 附件遗漏与验证强度 | `566a19d` | [R6](world-goals/REVIEW-R6-receipt.md) |

修订过程中保留失败事实：水位测试最初错误地要求日志序号不前进，后在单独提交纠正；新增派生请求判断在统一类型检查中未正确收窄，已单独修正；补充校园回归的测试对象类型也在收口前修正。运行时首次总时限失败、仓库外复测和旧基线对照、去掉额外清单扫描后的总时限失败均保留日志，详见 R5。没有把失败记录或旧提交改写成一次成功。

## 验证与下一步

类型、全仓 lint、构建通过。首轮全量单测 1,303 项通过；增加附件回归后为 174 文件 / 1,309 项通过，2 文件 / 8 项按环境条件跳过。纯 Python 协议子集 5 项及完整校园合成 Python 16 项通过，完整检查使用明确的只读后端 checkout `19ea311862518506776ef591b4652bb2738f75b0`。

原生源码复核结果：生命周期 12 项、Cordis 清理 6 项、通用端口 14 项、供应者 10 项、校园 facade 9 项、家族 4 场景、桥 5 场景均通过；实际 Electron 存档恢复、生活、三类旧世界兼容、基本书页/重启、端口书页 9 项、制品书页 6 项均通过。生命周期与 Cordis 测试先于后续输入回合发布修订，后者由端口和家族场景验证。各项是隔离数据、本地脚本服务，不是实际校园或模型质量证据。命令日志、哈希、失败记录和精确代码提交见[本轮证据清单](evidence/world-stage-review-20261111.json)。

代码提交 `566a19d5db8ae81ee5737392653d6fc9863989cf` 构建的 Windows x64 `--dir` 包通过 SQLite、journal、backup、life 四个原生探针，以及包内端口书页 9 项和制品书页 6 项。书页加载路径验证为该包的 `app.asar`，随包桥文件哈希与源码一致，DSH 固定版本与许可文件存在。输出为 `D:\lca-workspace\review-builds\world-stage-review-20261111-110635\win-unpacked`；EXE SHA-256 `47d23522138fd95f56eeba1170db7c2cd904534558b1235c01263916b8ffad08`。这是定向包内验证，没有运行完整 `pnpm test:package --unpacked-only`，也未制作/运行安装器。

离线性能证据：注入 Clock 快进 8 小时仅新增 480 个小水位，新增 JSON 小于 100 KB，无额外完整状态；模拟崩溃后重启不虚构在线期间出行。大于 2 MiB 的丰富历史保留在原日志，当前投影小于 1 MiB。100 次稳定预算读取获取 0 次写锁；跨句柄更新和同大小篡改仍重新核对或拒绝。连续文件预览保持同一验证字节快照，新预览重新核验磁盘。

素材证据：7 份冻结账本、16 次签发、15 张返回、1 次未知、10 次合成、2 次图标标准化均复核来源链成功。遮罩外零差异来自已存像素报告，不冒称本轮重新计算；当前修改由几何夹具重新验证。脸型修正仍未达成，原用户允许继续工作流测试的决定不等于正式采用。

服务启动 hash 约束仅覆盖明确选择的程序文件与脚本入口，不是 OS 沙箱，也不自动证明全部 Python 传递导入均被固定。缓存优化不构成长期体验达标证明。真实模型/邮箱/学校、付费生成、正式素材采用、安装升级、第二台 Windows 与实际多日挂机均未在此轮授权或验证；WB12 及其后的产品实现仍为下一阶段。
