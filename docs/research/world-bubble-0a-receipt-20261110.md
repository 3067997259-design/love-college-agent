# 世界泡 0A 阶段回执

状态：工程实现及合成验收完成，2026-11-10。执行模型完成本阶段代码、存储、运行与截图自审；独立协调者/用户审阅栏留在文末。没有发布、安装到日用环境、调用真实模型或采用新美术。

范围：[0A 执行计划](world-bubble-0a-access-point-20261109.md)与[串行路径](world-bubble-goal-execution-path-20261109.md)顺序 1。用户已授权顺序 1–12 按阶段 review、按批提交；本回执仅关闭 0A 工程批次，不表示整个队列完成。

## 提交与环境

起点：`ada605435d8b754d67509c672375bd5b552bf68e`。实现分支 `codex/world-0a`，worktree `D:\lca-workspace\worktrees\lca-world-0a`。主检出、主线、Hackathon 冻结引用和日用数据未修改。以下按实际提交顺序排列：

| 批次 | 提交 | 标题与回执 |
| --- | --- | --- |
| WB01 | `10f6256c738b3963207d99d345b108fffb666078` | 接口：世界接入点的地点、包清单与生活记录类型；[回执](world-goals/WB01-receipt.md) |
| WB02 | `ce48c588cc8993143575977f987f3198b7430512` | 世界：内置地点包与注册表；[回执](world-goals/WB02-receipt.md) |
| WB03 | `503de20fbe9457fe0393c9f841dfe609dc75df66` | 生活：出行与物品改用注册的地点，兼容旧日志；[回执](world-goals/WB03-receipt.md) |
| WB03-R1 | `1341b58810ccb29120a62ebdb0771248c2e63330` | 修订：当前外景按出行世界身份隔离；[回执](world-goals/WB03-R1-receipt.md) |
| WB04 | `ab03623c8d0b48aed5d04ba1bc8b03cb3a0365e2` | 书页：外景、窗台和地点名改读快照里的世界投影；[回执](world-goals/WB04-receipt.md) |
| WB05-R1 | `dc7ccf7b0b165c94afd8dd13cf79bcaf1454d3b0` | 测试：基础 Electron 冒烟清单对齐既有只读接口；[回执](world-goals/WB05-R1-receipt.md) |
| WB05 | `SELF` | 文档：地点包格式与世界接入点 0A 回执；[回执](world-goals/WB05-receipt.md) |

`SELF` 用首次新增本文件的提交解析：`git log --diff-filter=A --format=%H -- docs/research/world-bubble-0a-receipt-20261110.md`。原计划五个提交保留，中间追加两个明确修订，未 amend 或重写历史。

Node 24.14.0、pnpm 11.24.0；独立依赖、Electron 与原生 SQLite 已准备。统一验收前按锁文件准备 DSH `0.2.1-rc.2`，494 个随包依赖，裁剪后 139 MiB，无未知许可；没有在 0A 升级 DSH。测试使用独立 profile，providers 指向不存在的测试文件；浏览器截图用本机 Chrome、独立端口 5379，无额外浏览器安装。

## 四项目标

| 目标 | 实际证据 |
| --- | --- |
| 加地点只增加内容包 | `world-registry` 的第七个码头测试包可注册、查询、投影，无需扩展核心枚举。正式六包保持不变；单包原子注册，完整清单拒绝脚本、坏路径、非法命名空间、重复 ID、缺素材和 file 资产。 |
| 旧日志原样可读 | `world-life` 三组旧夹具逐字节前缀不变、新行规范化、整本重读与重复启动一致；真实 Electron 又以旧 coast/swing 行启动书页和迷你窗，核对来源默认、当前画面及原字节保留。 |
| 未注册地点能启动 | 单测的缺失包记录保留编号/来源，拒绝新提议；`smoke-world-0a` 的 `acme.place.pier` 旧日志实际启动成功，书页空房间/通用纸条，迷你窗“她去别处了”。未知物品保留，UI 不误画。 |
| 七项不变条件 | 见下表；程序规则、画面、历史照片、房间目录、非空存档均有对应检查。 |

## 七项不变条件

| 条件 | 证据与结果 |
| --- | --- |
| 每天散步地点相同 | 冻结 owner 与 2026-01-01 起 1000 天，实际生活服务自动出发/返回/取得流程输出 hash 与旧算法一致：`d0f07eff4343d4dee66afaf20a79da8dd2825df010ee7a45760462efcd8193cd`；余数 0=秋千、1=海岸，outing/item ID 保持原算法。 |
| 取图、裁切和光线相同 | 六地点 × 三时段的 key/focus/align/lighting 全等，morning 按 day；六张 PNG 字节哈希与旧 manifest/新包一致。改动区间 `src/renderer/src/assets/` 与 `art/` 的 Git diff 为空。 |
| 窗台画法、位置和纸条相同 | `capture-world-0a` 比较 data-kind、标签、left/top/rotate 全等；两张纸条可打开/关闭，地点名正确。三组旧/新截图主体区域逐像素差异均 0，原线稿代码未改。 |
| 旧日志下书页/迷你窗/事实名称相同 | Electron coast/swing 两例实际启动书页与迷你窗，中文名与外景正确；life-reference 保留计划/实际物品区别，输出规范 ID、中文名、worldId/authority，无路径和哈希。 |
| 工具旧名调用成功 | life/life-tools/world-life 的 coast、shore、bookstore 调用成功；新记录规范化，工具枚举等于注册表，未知编号拒绝。 |
| 照片与 catalog 正常 | world-life 对旧/新格式分别检查：只选当日、在线、完整返回，提前返回/离线/前日不选，重复核对不重拍；room `catalog.json` 等于规范物品状态并保留未知项及来源。原有房间重建/所有权回归通过。 |
| 私人存档出行和物品保留 | backup 探针用实际生活服务生成一趟出行和一件贝壳，再导出、校验、实际恢复；全部出行/物品逐字段一致，恢复间隔不补算，原有中断回滚/用户隔离/凭据排除检查仍通过。 |

## 统一检查与证据路径

| 命令 | 结果与日志 |
| --- | --- |
| `pnpm typecheck` | 退出 0；`test-results/world-goals/WB05/typecheck.txt` |
| `pnpm lint` | 退出 0；`WB05/lint.txt` |
| `pnpm test` | 退出 0；152 文件通过、2 文件跳过；1112 项通过、8 项跳过，44.49 秒；`WB05/unit.txt`。跳过的是显式选择开启的真实 PostgreSQL/中断恢复集成测试，本次未启动该数据库。 |
| `pnpm test:electron` | 首次因旧清单漏两个已有只读接口失败，按 WB05-R1 单独修订后退出 0；`WB05/electron.txt` 保留失败，最终 `WB05-R1/electron.txt`。实际初次/重启字体、CSP、隔离、IPC、取消订阅、受限读取、持久化与旧 epoch 拒绝通过。 |
| `pnpm probe:life` | 退出 0；`WB05/probe-life.txt`，真实 SQLite、来源、重启保留、恢复空档、提议边界和离线去重通过。 |
| `pnpm probe:journal` | 退出 0；`WB05/probe-journal.txt`，restartReplayed/staleCacheRebuilt/missingCacheRebuilt/rawExcluded/scopeIsolated 全部 true。 |
| `pnpm probe:backup` | 退出 0；`WB05/probe-backup.txt`，新增 nonEmptyLifeRestored/lifeRestoreGapSkipped 与原有恢复检查全部 true。 |
| `node scripts/smoke-world-0a.mjs` | 退出 0，3 个独立旧日志 profile、6 张实际 Electron 书页/迷你窗截图；`WB05/legacy-electron/report.json`，每例 oldBytesPreserved/canonicalState/bookAndMini 全 true，无页面错误。 |
| `pnpm exec eslint scripts/smoke-world-0a.mjs` | 退出 0；`WB05/legacy-electron-lint.txt`。本脚本是 WB05 为补齐实际旧日志 UI 证据而新增的验收工具，不改产品实现。 |

上表简写 `WB05/` 等均相对于 `test-results/world-goals/`。截图与比较：

- 改动前：`WB01/baseline/{coast-day,swing-night,sill-shell-leaf}.png`。
- 改动后：`WB04/final-screenshots/` 的相同三图及四个边界场景；逐个查看并修正了未知纪念品空图位造成的列挤压。
- `WB04/final-pixel-comparison.json`：三图 `(136,140)-(733,700)` 主体区域差异均为 0。完整图包含开发按钮增加、挂绳动画/时段过渡时间差，不宣称整图逐像素一致。
- `WB04/capture-final.txt`：7 场景与窗台纸条、出门/换时段/返回交互全部通过，标签与位置和旧基线一致。

以上分别是静态、合成单测、源码构建 Electron、浏览器视觉和合成 SQLite 存档证据；没有把它们算成真实模型质量、实际安装升级、第二台 Windows、跨日连续使用或长期体验。

## 偏离、最小决定与自审

1. WB02 提前在 index 装配注册表，以实际构建和 Electron 日志探针确认 raw JSON 被打包；生活/UI 当时仍未切换。
2. WB03 激活 WB01 已定义接口时同步了必需的开发夹具与两个纪念品消费者，保持每个提交可编译；没有用 any/可选来源绕过合同。WB04 完成剩余显示及视觉验收。
3. 未知旧记录缺少来源时使用 `lca.legacy-unknown@0.0.0`，不猜测卸载包的真实版本或归属。
4. WB03-R1 单独修复 controller 漏传 worldId 的问题；相同地点 ID 不得从其他世界借用本地外景。
5. WB05-R1 单独对齐基线中已有的 preload 接口，并补实际非法参数拒绝；未新增产品权限。
6. 地点/纪念品文字来自包，objects 中礼物仍需的 shell/leaf 名称保留。未知纪念品保留空图位及通用收存文字，未改已知物品画法。
7. 工具枚举随注册表生成；相对旧版本定义变化，DSH 提示缓存可能失效一次，属计划内变化。
8. 执行模型按阶段进行工程自审，检查类型到包、日志到当前投影、命令/工具到事实、快照到 UI、恢复及未知内容路径。此处不是独立协调者或用户审阅签字；其空栏保留，艺术采用仍须明确人审。

## 调用方与后续边界

按原计划重新搜索 `OutingPlace`、`OUTING_PLACES`、`resolveAwayArt`、`awaySceneSrc`、`locationLabel`、`copy.places`、`note.went`、shell、leaf。实际处理的调用方：

- shared：world/world-schema/state/commands/index；旧 OUTING_PLACES 已移除，兼容类型别名使用规范世界合同。
- main：world/builtin/registry、life/schema/service/tools/reference、bridge/controller、index、validation/life/backup；journal 逐行接口只改其接受 schema，文件内容不迁移。
- renderer：LeftPage、AwayScene、MiniCompanion、SillItems、GiftShelf、ScheduleSheet、LifeControls、labels、Character、awayArt/awayAssets/world；开发 scenarios/fake-bridge/world-preview/world-projection；book.zh。
- room/projection、history/photos 算法不需改动，以兼容案例验证。objects 线稿和 giftName 保留礼物用途；原图未移动或覆盖。
- 测试/脚本：world-contract/world-registry/world-life、life/life-tools/life-reference/away-art；capture-world-0a、generate-world-preview、smoke-world-0a 和基础 Electron 清单。

0A 合同内没有未解决的功能缺陷。新事件/地点内容、书店美术、供应者、第三方安装、远端世界都留给后续批次。未运行真实模型、邮箱、学校扫描、图片生成或实际安装；未读日用凭据/资料，未发布或移动冻结分支。对已有规范新日志，回退旧二进制不保证兼容；回退工程不以删除原始历史为手段。

下一工程批次为 WB06。D1 已由用户确定：允许桃子根据作息与当前活动婉拒或改期，并说明原因。D2–D8 仍按各自批次准备具体材料后落实，不借本阶段验收推定艺术采用或外部调用预算。

## 审阅
