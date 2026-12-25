# 开发、运行与打包

## 环境

当前锁定 pnpm 11.24.0，Node 要求 `>=24.14.0`；版本约束以 [package.json](../package.json) 和锁文件为准。原生 Windows 模块需要 Visual Studio C++ 构建工具及 node-gyp 可用的 Python 环境；命令隔离 helper 使用 Windows 的 .NET Framework 编译器。安装后的普通应用不需要这些开发工具。

每个 checkout 单独安装依赖，不共享 `node_modules`。在 PowerShell 中先进入你自己的仓库目录；路径含空格、逗号或 `&` 时加引号。

```powershell
pnpm install --frozen-lockfile
pnpm setup:electron
pnpm rebuild:native
node scripts/prepare-dsh-runtime.mjs
node scripts/prepare-atelier-runtime.mjs
pnpm dev
```

`setup:electron` 确认 Electron 二进制，`rebuild:native` 为当前 Electron 重编译 better-sqlite3。仅安装 npm 包不能证明 ABI 匹配。无需运行 `playwright install`。`prepare-dsh-runtime.mjs` 把固定版本的 DSH 运行时装进 `dsh/runtime`；`prepare-atelier-runtime.mjs` 将隔离 Python 解释器、锁定树哈希的 NodeTool 运行时与零密钥脱敏 `V3` 种子包装进 `atelier/runtime`（出厂绝不含任何 `.dpapi`、个人 `atelier.sqlite` 或服务商密钥，首次唤醒时在用户的 `userData` 下独立生成 DPAPI 凭据并导入种子）。

```powershell
pnpm build
pnpm start
```

以上为构建后预览。缓存由 `scripts/runtime-env.mjs` 管理：Windows 使用 checkout 所在盘的 `.lca-cache`，其他平台使用 checkout 的 `.cache`。当前交付和原生命令隔离主要针对 Windows，不能把源码可构建视为其他平台已支持。

## 数据与多实例

源码默认保存到 `<checkout>/.local-data`；直接运行安装版时使用 Electron 用户数据目录。`LCA_DATA_DIR` 可为实例指定独立数据根。开发模式另用 `<数据根>/developer/<sceneId>`，不会用正常 profile 的真实 providers。

| 环境变量 | 用途 |
| --- | --- |
| `LCA_DATA_DIR` | 独立数据根，不指向别人的运行库 |
| `LCA_RENDERER_PORT` | Vite 端口，通常为 5173 |
| `LCA_MCP_PORT` | 开发模式本机 MCP 端口，通常为 5175 |
| `LCA_CDP_PORT` | 开发模式 CDP 端口，通常为 9427 |
| `LCA_PROVIDERS_FILE` | 主进程读取的显式 providers fallback 路径 |
| `LCA_MINI_OPAQUE=1` | 迷你窗强制不透明回退 |
| `LCA_TEST_SILENT=0` | 显示自动化窗口；测试默认透明且不抢焦点 |

目录名含 `gpt` 的 checkout 兼容旧端口 5273 / 5275 / 9527。新实例应明确分配端口与数据目录，不依赖目录名隔离。`LCA_TEST_SILENT` 默认只影响测试，正常 dev / start 应可见。

已导入的 `<数据根>/connections/providers.json` 优先于 `LCA_PROVIDERS_FILE` fallback；配置只由主进程读写。不要用 shell 打印其内容。正常的配置入口见 [开始使用](getting-started.md)。

`providers.json` 的模型部分（1.0.1 起）：

- `providers.chat`：聊天模型。
- `providers.work`：工作模型。
- `routing.work`：`follow-main` 表示工作时用聊天模型（默认），`independent` 表示用 `providers.work`。
- `efforts.chat` / `efforts.work`：思考强度，取 `off`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max` 之一；不写就是服务商默认。换了模型，那个角色的思考强度就清掉。

主进程按接口地址识别服务商（`src/main/config/vendors.ts`），据此给 DSH 生成路由（`src/main/dsh/routes.ts`）。密钥只放进启动 DSH 的环境变量，不写进路由。

不设 `LCA_DATA_DIR` 的普通安装使用系统“文档”中的“桃子的房间”投影目录；独立数据根使用自己的房间。房间目录包含作用域和数据根身份，不能靠复制另一份房间来迁移数据库。

## 隔离开发模式

在“工具与设置 → 开发与调试”启用并重启，使用明确标记的假模型、合成来源和可控时钟。调试 MCP 需本机随机令牌，CDP 无鉴权，因此只在显式开发模式开启。不要把令牌、连接配置或真实资料发给调试接口。

开发 fixture JSON 只记录受控场景，不等于完整 `.lca-save`。真实配置不导入开发 profile；合成场景不证明真实服务连通。保留的受限展示模式仍由 `LCA_BOOTH=1` 启用，禁用调试和高风险动作，具体门禁由测试验证。

## 检查

```powershell
pnpm typecheck
pnpm lint
pnpm test
```

按改动选择 Electron 场景，例如 `pnpm test:model-routing` 或 `pnpm test:backup`。完整分层、真实调用准入和历史证据见 [测试说明](testing.md)。

## Windows 安装包

先确认当前 Electron 的原生 SQLite 可以加载：

```powershell
pnpm probe:sqlite
pnpm package:win
pnpm test:package --unpacked-only
```

`pnpm package:win` 先运行 `scripts/prepare-dsh-runtime.mjs`：按 `dsh/runtime/package-lock.json` 安装固定版本的 DeepSeek Harness（`npm ci`，不跑安装脚本），裁掉 LCA 用不到的部分（Office 转换与语音的平台二进制、DSH 自带的网页界面、source map 与类型声明），并为每个随附的包生成 `dsh/runtime/THIRD_PARTY_NOTICES.txt`。当前实验分支固定 DSH `0.2.2-rc.1` / Cordis `4.1.0`，裁剪后的模块约 147 MiB；和 LCA 的桥接插件一起作为附加资源放在 asar 外面（`resources/dsh-runtime`、`resources/lca-bridge`），因为 DSH 以子进程运行，要读真实文件。开发时同样先运行一次这个脚本；要改用 fork 的构建产物，设置 `DSH_ROOT`，其公开 API 须与固定版本兼容。升级与包内证据见 [EX01 回执](research/world-goals/EX01-receipt.md)，不能据此认为已更新日用安装或发布版本。

安装器由 `package.json` 版本命名，输出到 `release/Love-College-Agent-<version>-Setup.exe`。当前为 Windows x64 NSIS、未签名；创建桌面和开始菜单快捷方式，安装后不自动启动，卸载不自动删除用户数据。

`--unpacked-only` 只运行包内 EXE，不安装或卸载，报告为 `test-results/package-unpacked-report.json`。`pnpm test:package` 则还会创建、验证并卸载自己的测试安装；发现已有同名用户安装时拒绝覆盖。不要把包内验证写成用户升级验收。

发布应从已提交的确定源码构建，核对构建回执、安装器 SHA、对应包内结果和版本说明。另一台机器安装、真实配置和连续使用分别记录，不复用旧包结论。当前版本见 [v1.1.0](releases/1.1.0.md)。

可用 `LCA_RELEASE_DIR` 指定干净的绝对输出路径，用 `LCA_PACKAGE_VERSION` 指定候选版本（例如 `1.2.0-rc.1`）；版本写入包的 metadata 与构建回执，不冒充正式发布。`test:package` 同样读取 `LCA_RELEASE_DIR`，按回执版本和哈希验收，包含 1.2 的扩展、协作及恢复场景。

已准备且核验过的固定 DSH 目录，可用 `node scripts/package-win.mjs --reuse-prepared-runtime` 跳过再次 npm 安装，仍执行裁剪、第三方声明、应用构建和打包；回执记录复用方式及锁文件哈希。复用前应保留逐文件比较或等效的完整性证据，不能只凭配置存在宣称运行时一致。普通 `pnpm package:win` 继续默认按锁文件重新安装。

连续协作者实验候选先用 `pnpm test:continuity` 对同一源码顺序执行类型、lint、单测、三个原生关卡、DSH 和产品场景，再构建并用 `pnpm test:continuity:package` 检查包内 EXE。设置 `LCA_RELEASE_DIR` 为干净输出目录，`LCA_PACKAGE_VERSION` 为实验版本；`LCA_TEST_DATA_ROOT`、`LCA_TEST_ARTIFACTS_DIR`、`LCA_TEST_CACHE_ROOT` 分别控制隔离 profile、原生测试文件和缓存位置。包内入口核对构建回执／原生模块，并运行记忆和非空恢复，不安装或卸载。已有 `1.2.0-continuity.1` 的精确哈希、结果及仍未验收项见[候选清单](research/continuous-implementation-20261101.md#实验候选清单)。

迁移试用保留旧 profile 和旧存档，只对独立副本操作；新引擎开始写入后不能让旧版本直接接管同一目录。回退应停掉新进程，以迁入前副本启动旧版本，同时保留新目录及新存档。新版 v2 私人存档不作为旧版本可读取的承诺，详见[迁移与回退](research/continuous-implementation-20261101.md#迁移与回退现状)。

第二台 Windows 的离线包由 `node scripts/build-offline-acceptance.mjs` 生成，须指定 `LCA_RELEASE_DIR`、已核验的 `LCA_BASELINE_INSTALLER`（1.1.0）与新的 `LCA_OFFLINE_DIR`。包含两个安装器、哈希清单、PowerShell 脚本和说明，无须 Node / pnpm。用户分别运行 Fresh / Upgrade 后回传安全结果 ZIP；准备包或本机复跑不算第二机通过。已有用户安装时拒绝覆盖，安装状态未知时先核对，不自动重试。

空间有限时，可先加 `--folder-only` 生成完整验收目录，完成本机脚本检查后再用同一环境参数加 `--zip-only` 压缩；后一步重新核对精确文件清单、所有大小与哈希，拒绝额外文件和已有 ZIP。未归档目录不会被标为已交付 ZIP。

### 含特殊字符的仓库路径

2026-10-19 实测：仓库位于 `D:\love, college&agent`（路径含逗号与 `&`）时，从该路径直接运行 `release/win-unpacked` 的打包版会以 `STATUS_BREAKPOINT` 退出，NSIS 安装器的静默安装也会挂起；开发模式 Electron 不受影响。构建时把 electron-builder 输出指向无 `,`/`&` 的路径（例如 `--config.directories.output=D:/lca-release-out`），并从干净路径运行安装器；安装到干净路径后的包内探针正常。验收安装版时不要复用仓库路径下的 `win-unpacked`。
