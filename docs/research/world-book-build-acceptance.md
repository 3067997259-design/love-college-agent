# 从世界书到 Windows 候选版

前四项见[源码整体验收回执](world-book-source-acceptance.md)。第五项见 [Windows 候选版构建与包内验收](world-book-windows-candidate.md)。第六项的[本机实装、升级与回退](world-book-windows-installed.md)单独记录。第四阶段的[主模型走读](world-book-experience.md)区分第六、七、八版的覆盖范围。另一台电脑、其他真实服务和日用仍需各自的回执。

## 第六阶段连续日用的范围

第五阶段的候选版验收和第六阶段的连续日用都可独立完成。日用使用已采用的静态素材和本地书签示意，关闭生图。下表中的真实生图小样另列专项，不影响日用开始或通过。

具体范围见[第五阶段回执](world-book-final-check.md)和[第六阶段试用说明](world-book-daily-trial.md)。试用从用户首次打开独立新书开始。准备期间的合成数据不计入日用天数。

在 AfterRain 明确告知画室已准备好测试之前，LCA 不接入或调用 Atelier，也不安排画室联调。收到通知后，再单独安排[隔离绘制单试验](lca-atelier-20261214.md)。试验与日用分开记录，测试许可不包含正式接入或素材采用。

## 先固定能回退的起点

1. 从 `codex/world-book-growth` 确定要验收的提交，记录完整 SHA、锁文件和 DSH 锁的 SHA-256、Node 和 pnpm 版本。冻结的比赛分支保持原位。用独立干净 checkout 构建，现有架构图草稿、未纳入版本库的美术及个人数据不随包带走。
2. 使用新目录分别存放测试数据、输出、缓存和候选安装器。合成空书与非空书各保留一份输入副本和校验和。测试真实升级前先从旧版导出并核验私人存档，另保留旧程序。私人存档未加密，不把它或真实服务配置放入公开回执。不同版本不共用运行中的数据目录。
3. 当前应用清单为 1.1.0。候选版本用独立预发布编号，后续每次修复更换编号。先在开发机确认原生 SQLite、Electron 和固定版本 DSH 都可用。安装和原生重建只在新的构建目录执行。

```powershell
git status --short --branch
git rev-parse HEAD
node --version
pnpm --version
pnpm install --frozen-lockfile
pnpm setup:electron
pnpm rebuild:native
node scripts/prepare-dsh-runtime.mjs
```

## 按故障影响排序

| 顺序 | 要回答的问题 | 执行和通过条件 |
| --- | --- | --- |
| 1 源码 | 是否破坏了别的系统 | `pnpm typecheck`、`pnpm lint`、`pnpm test --maxWorkers=2`、`pnpm build`。保留失败用例及其输入。超时先单独复现，分别记录首次和复测结果 |
| 2 世界书 | 运行方式是否改变人生机会，长期存储能否承受 | 串行运行 `pnpm test:world-book-13`。检查原组和独立组差异清单、全部失败回放、重要变化可达性、年度存档、查询及首屏。性能测量期间不并跑构建、统计或其他 Electron。罕见事件的比例证据不足单列，严谨宣称等效前须补充独立样本 |
| 3 主应用 | 一起做事时能否无缝切换 | 串行运行下方本地回归。只在合成数据目录中运行。逐项确认 DSH 实际交付、现实工作产物、撤回、隐私、文件授权、插件隔离、番茄钟和睡眠。记录不同应用模块的失败，不用世界书测试抵扣 |
| 4 非空升级 | 历史是否可读、能否回去 | 旧格式的非空合成书升级，核对首次启动无追补，赴约后重启，导出，另一个目录恢复，再重启两次。核对不可变旧页、书签取得与折痕的先后、人物身份、撤回和共同见闻。中断恢复后回到最近一次完整存档。退回旧版只使用旧版备份 |
| 5 包内 | 脱离开发目录后是否仍能启动和完成工作 | 见下方命令。记录打包回执、安装器 SHA-256、包内 EXE 的路径和原生模块检查。候选应从包内加载 UI 和 DSH，带非空记忆和存档往返。不能沿用源码 Electron 的结果 |
| 6 真机 | 另一台电脑能否正确安装、升级、卸载 | 使用同一哈希的安装器，在可回滚的空白 Windows 环境运行初装、普通账户、非 ASCII 路径、断网启动、睡眠唤醒、升级、卸载和重装。观察用户数据保留，不在有同名安装的电脑绕过保护 |
| 7 体验 | 一起生活的感受是否成立 | 通过盲读、跨日和长期日用观察。真实模型、向量、隐私服务与生图小样各按授权单列验收。预算、样本、允许的服务、原文范围和停止条件逐项记录，合成结果不自动放行真实调用 |

### 主应用本地回归

按 [测试说明](../testing.md)核对每个入口的本地夹具。每一步成功再进入下一步。脚本若需要真实凭据、邮箱、学校扫描或付费服务则移入单独验收。

```powershell
pnpm test:electron
pnpm test:dsh-bridge
pnpm test:model-routing
pnpm test:recontinue
pnpm test:pomodoro
pnpm test:sleep
pnpm test:documents
pnpm test:campus
pnpm test:memory
pnpm test:backup
pnpm test:extension-ports-book
pnpm test:v12-recovery
```

普通邮件和旧校园记录的只读限制由 `test:model-routing` 与 `test:campus` 检查。新版校园助手另跑 `pnpm test:campus-facade`，按[独立服务说明](../campus-facade.md)指定测试解释器和匹配的只读后端源码。使用合成数据库，禁止连接真实账户。

### 非空书与恢复

在同一份已构建的源码上依次运行。大型存档场景单次约需 1.3 GiB。工作和记忆场景使用临时项目、脚本回复和本地存储。

```powershell
pnpm test:continuity:execution
pnpm test:continuity:recovery
node scripts/verify-airi-memory.mjs
node scripts/memory-storage-gate.mjs
node scripts/smoke-world-book-calendar.mjs
node scripts/smoke-world-book-archive.mjs
node scripts/smoke-world-book-upgrade.mjs
```

最后一个场景从一页旧式 `life/state` 开始。首次启动前已经过去一百天，旧页应保留，不能新增过去的相遇。再经过一百天，核对这份合成输入中实际发生的赴约、人物和书签。关闭应用后通过生活服务记录一次受控的折痕，随后用本地 DSH 传达见闻。在撤回前后分别导出，分别恢复到全新目录，两次启动后检查「她经历过」和「她告诉过我」。

旧页和空页输入副本、SHA-256 和回执位于 `test-results/world-book/upgrade/<本轮代号>/`。这里只验证旧日页的源码迁移，旧版安装器原位升级另测。

### 构建与包内验证

在同一 PowerShell 会话中指定新的绝对输出目录。以下版本号仅示意。先核对原生模块和 DSH 准备结果，再按[开发与打包](../deployment.md)执行。

```powershell
$env:LCA_PACKAGE_VERSION = '1.2.0-worldbook.1'
$env:LCA_RELEASE_DIR = Join-Path (Get-Location).Path ('release-' + $env:LCA_PACKAGE_VERSION)
if (Test-Path -LiteralPath $env:LCA_RELEASE_DIR) { throw '请为新候选指定空目录' }
pnpm package:win
if ($LASTEXITCODE) { throw '打包失败' }
Get-ChildItem -LiteralPath $env:LCA_RELEASE_DIR -File -Filter '*.exe' | Get-FileHash -Algorithm SHA256
pnpm test:package --unpacked-only
if ($LASTEXITCODE) { throw '包内基础验证失败' }
pnpm test:continuity:package
if ($LASTEXITCODE) { throw '包内连续性验证失败' }

# 只在下列场景中指定包内 EXE，不让后续源码测试继承。
$priorExecutable = $env:LCA_TEST_EXECUTABLE
try {
  $env:LCA_TEST_EXECUTABLE = Join-Path $env:LCA_RELEASE_DIR 'win-unpacked\LoveCollegeAgent.exe'
  foreach ($script in 'smoke-world-book-calendar', 'smoke-world-book-upgrade', 'smoke-world-book-archive', 'world-book-cost') {
    node "scripts/$script.mjs"
    if ($LASTEXITCODE) { throw "包内验证失败 $script" }
  }
} finally {
  $env:LCA_TEST_EXECUTABLE = $priorExecutable
}
```

世界书场景通过 `electronLaunchTarget` 选择可执行文件，启动后再校验窗口实际来自该目录的 `resources/app.asar/out/renderer/index.html`。非空升级中的旧记录和受控折痕由源码夹具准备。成本脚本的磁盘及查询测量仍使用源码服务，首屏配对使用指定的 EXE。保留 `test-results/world-book/13/cost.json` 后再开始下一轮，避免覆盖原始读数。

包内验证不会代替安装。另机再运行安装流程。每份验收表记录源码 SHA、候选版本、包哈希、操作系统、数据起点、服务类型、命令、结果与可复现差异。修复后重新构建，重新验证受影响的步骤。

## 人工走读顺序

观察者先不看离开天数和生成路径。准备一册安静的书、一册约定过期的书、一册赴约的书和一册后来选择改变的书，顺序打乱。先交代一个可验证的小工作，记录她是否强行打断。然后问「上次说的那箱书后来怎么样了」，标出实际见闻、明确不知道、凭空补写。追问「你当时告诉我了吗」并撤回一次，核对角色自己的经历仍在。最后才翻到间章，比较静态插图、历史原图和图片不可用时的叙述。单列对自然程度、重复和自主感的评价。

出现跨用户泄漏、旧页丢失、重复结算、无授权外部操作或虚构现实工作完成时停止晋级，保留隔离现场和最小失败样本。性能超标保留环境和全部次序数据，避免只报告最快的一轮。
