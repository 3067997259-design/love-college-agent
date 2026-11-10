# 校园助手的独立 facade 接入

这是世界泡实验分支 SH04 的实现说明。新入口为 `plugin-packages/campus-assistant/lca.json`，DSH 包名 `lca-campus-assistant`，版本 2.0.0；旧正式版插件协议不兼容。完整校园界面、计划与番茄投影、有限备份和旧入口退役仍在 SH05。当前证据为本机合成服务，未运行真实学校、邮箱或模型。

## 准备与配置

Student Hub 必须独立安装、登记账户来源并完成其显式维护流程。SH04 对接的后端提交为 `19ea311862518506776ef591b4652bb2738f75b0`，包含 SH03 和 `evidence.describe` 的摘要/码点/UTF-16 长度查询。后端文档入口为 `docs/facade-runtime.md`、`docs/facade-application.md`；普通启用不初始化、升级、扫描或创建密钥。真实数据的维护需要对应范围的授权，不属于本批合成测试。

1. 选定独立 Python、安装了上述后端的环境、校园 service 代码目录和后端配置。后端持有学校凭据与数据库，不把它们复制到 LCA 插件、存档或项目目录。
2. 根据[配置示例](../plugin-packages/campus-assistant/service-connection.example.json)准备本机 JSON。`config` 只含已登记的 account、source-ids JSON 数组、instance 和 epoch；不允许自己填写 connection 字段。来源范围必须是已登记账户的子集。
3. `service.command/cwd` 为绝对路径；files 必须包含 command 的实际 SHA-256，同时加入 serve.py 和 service/ 下全部 Python 模块的路径/hash。最多 32 个文件 / 128 MiB，只允许程序文件，拒绝符号链接、目录重定向、shell 入口、凭据目录与摘要不符。后端依赖环境仍由独立安装管理，这不是完整供应链封印或 OS 沙箱。示例的路径和全零摘要不可直接使用。
4. 在插件页安装本包，停用状态下导入配置，再显式启用、重启。更改账户、来源、instance、epoch 或启动配置会更换 binding，旧授权不会跟随。已隔离的故障需要显式停用、修正配置、再启用。

主进程把启动配置写入独立的 `connections/extension-services.json`，给 DSH 的只是随机连接引用和有限声明。普通快照、工具结果不含命令路径、HMAC 密钥或后端凭据。启动核对协议、完整方法目录和确切实例/世代/账户/来源。缺 Python、后端未准备或身份改变只使该插件不可用，不自动安装或修复真实环境。

## 调用与事实

`lca_campus_facade_help` 返回输入 schema；`lca_campus_facade describe` 返回实际能力。公开方法只有读取或提案用途，不能签发选择、原文或制品授权。

- refresh / snapshot / changes 显式分页。refresh 发布原文元数据与审核卡；缺页、后端错误、无法定位完整变更目标会明确返回警告。启用不刷新、不导入。
- 用户查看与模型提取分开。LCA 成功完成当前隐私路由的提取后才生成短期引用；triage.submit 接收 `{inputId}`，适配器核对主进程私有控制帧、真实读取范围/hash/会话。正文不进入映射日志或普通工具回执，重启不恢复引用。Python 码点与 JS UTF-16 分别计数；长非 BMP 原文保守取完整字符前缀并标出截断。
- 审核保留完整选项、版本、改期前后字段和组合影响。action.prepare 用固定目录形成选择卡，包含完整参数、当前目标、计划块、估时假设与过载信息；超出有限大小时拒绝，不省略影响。主进程实际呈现并收到精确选择后才私下执行。后端 reviews.presented 的 asked 变更尚未接 UI，不把卡片生成称为已问过。
- scan.status 只读原操作对应的 job/lease，显示 created/attached、来源组件、部分失败、worker_stop 和自己的兴趣状态。取消/续租也需要选择；没有自动轮询、续租或未知 start 重试。EOF 只撤销本连接租约。
- planning.propose 持久生成建议，接受针对那一版与 inputs_hash。完成或重新打开使用 items.progress.propose 并由审核确认，计时器不自动完成。日期、未知时区、取消和完整来源值保留在后端结果；本批尚未全部映射到校园专用界面。
- exports.prepare 经精确选择后生成真实本地 Markdown/ICS。exports.offer 按本适配器原操作 ID，由 IM02 通道读取、校验长度与 SHA-256，保留选择来源及完整 Export 元数据。attachments.offer 只导入已获准的现有文本提取件，不冒称原 PDF 下载。其他客户端 Export 可查看元数据，暂不接管文件导入。以上都不产生外部同步任务。

写入前先 fsync operation ID / request hash。明确拒绝保留终态；回执丢失或效果未知只核对原操作。映射日志不保存 capabilityLease、选择凭据、读取授权、扫描租约或原文；损坏、截断和超限停止，不删除证据。两个连接通过文件锁读写同一日志，校园事实仍由后端拥有。

每次启动新建 HMAC 密钥，只由主进程与该服务持有，DSH 没有签名接口。私有原文/决定/制品请求由主进程直达服务，DSH 只发送清单声明的公开方法。每进程一个在途帧、4 秒响应上限、1 MiB 帧和 512 KiB 公开值；超时不重发。服务退出或绑定失效退役活动缓存，保留失败原因和已校验文件。DSH 清理失败时仍需回收共享运行时，不能承诺同进程扩展完全隔离。

## 验证与后续

附件选择的私有读取授权只在当时的 conversation 和 60 秒期限内有效。跨到新用户回合后不能再沿用，需要重新选择；本批提供底层通道，书页选择后的及时接收由 SH05 完成。action.prepare 的 operationId 标识一次建议，重试原建议保留 ID；用户明确提出新的同内容动作使用新的 ID，仍重新呈现并选择，不自动执行未知旧操作。

检查需显式设置 `LCA_TEST_PYTHON` 和 `LCA_TEST_STUDENT_HUB_ROOT`。后者只提供所选源码，脚本创建全新临时数据库、loopback 模型替身和隔离 DSH profile，不读取真实配置或原数据库。

```powershell
& $env:LCA_TEST_PYTHON -B scripts/fixtures/campus-contracts.py --check
& $env:LCA_TEST_PYTHON -B scripts/fixtures/campus-facade-tests.py
pnpm test:campus-facade
```

Python 检查使用临时 SQLite、两个独立客户端和真实本机合成扫描 worker；组合检查经过实际 DSH/Cordis、主进程和独立 Python。源码/合成、真实服务、安装、跨日与长期体验分别报告，见 [SH04 回执](research/world-goals/SH04-receipt.md)。

旧校园记录和交付尚未迁移，v1 兼容文件保留，v2 不使用 SQL 直读或 sourceMails 包装。SH05 验证后再退役对应旧新数据入口，保留内置 IMAP 兼容；M0–M7 与真实学校验收不由本次接入扩权。服务映射、后端数据库和连接配置不随当前私人存档倒灌后端。
