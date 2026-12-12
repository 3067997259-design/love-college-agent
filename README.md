# Love, College & Agent

一个住在书里的桌面 Agent：帮你处理资料和校园事务，也与你积累共同经历。

左页是她的房间，右页是你们的对话、计划和工作成果。专注时，她在桌面的小窗里安静陪伴；休息时，你们再交流。工作、记忆和她自己的日常属于同一个角色。

![内置角色桃子的房间画面](src/renderer/src/assets/character/taozi/close/facing-user_calm.webp)

*图为应用内置美术素材。角色称呼、静态角色包与个人存档分别管理。*

这是由 **AfterRain** 个人长期维护的开源项目，当前处于早期迭代阶段。面向 Windows x64，使用用户自行配置的模型服务；项目自身不设付费墙或订阅，外部服务可能产生费用。

[下载安装](https://github.com/3067997259-design/love-college-agent/releases/latest) · [开始使用](docs/getting-started.md) · [文档](docs/README.md) · [参与贡献](CONTRIBUTING.md) · [反馈问题](https://github.com/3067997259-design/love-college-agent/issues)

## 现在可以做什么

| 能力 | 当前范围 |
| --- | --- |
| 对话与工作 | 聊天和写代码在同一个会话里，由 DeepSeek Harness 执行：在你选的项目文件夹里读写文件、运行命令，默认是她的书桌；危险操作先问你，读过网页等第三方内容后逐次询问。 |
| 资料整理 | 导入 UTF-8 文本、Markdown、文字层 PDF，生成可打开的本地整理文件。 |
| 校园事务 | 从证据形成候选，查看原文、确认或忽略，再导出本地 `.ics` / Markdown；校园助手需另外安装、配置 Student Hub。 |
| 专注陪伴 | 确认番茄计划、计时、桌面迷你窗；专注与暂停全部后台活动分别控制。 |
| 记忆与旧页 | 按日保留对话、检索带来源的记忆、纠正事实、翻阅旧页与引用；不保证每次回忆都准确。当前开发分支支持[当天从这里重新继续](docs/recontinue.md)，撤下后缀及相关记忆投影并保留原始历史。 |
| 角色生活 | 持续保存作息、外出、带回物和日记；虚构生活事件与真实执行的工作分开记录。 |
| 礼物与存档 | 羽毛笔、私人 `.lca-save` 导出和恢复；其他 3D 礼物需要可选生成服务与用户同意。 |
| 扩展 | 本地代码插件、Markdown skills、MCP 连接及静态角色包。 |

## 开始使用

1. 从 [Releases](https://github.com/3067997259-design/love-college-agent/releases/latest) 下载 Windows x64 安装器。当前安装器未签名，请核对发布来源。
2. 打开应用，按向导填写昵称和“日常对话”的接口地址、模型名、API 密钥，保存并测试连接。
3. 先完成一次对话，再拖入一份公开的文本或文字层 PDF，让她帮你整理。
4. 校园助手、语音和实时礼物按需配置，不是开始使用的前提。

**新安装默认让记忆、日记和隐私处理跟随主模型。** 隐私“跟随主模型”表示主模型可以处理获授权的邮件和文件原文；独立隐私模型失败时业务停止，不自动回退。配置前请读 [隐私与数据](docs/privacy-and-data.md)。

完整步骤、依赖和故障处理见 [使用指南](docs/getting-started.md)。

## 从源码开发

使用 Node.js 24.14.0 或更新的兼容版本、pnpm 11；Windows 原生构建还需要 C++ 构建工具。每个 checkout 单独安装依赖。

```powershell
git clone https://github.com/3067997259-design/love-college-agent.git
Set-Location love-college-agent
pnpm install --frozen-lockfile
pnpm setup:electron
pnpm rebuild:native
pnpm dev
```

原生依赖、缓存、数据目录、构建与测试见 [开发与打包](docs/deployment.md) 和 [测试说明](docs/testing.md)。

## 当前边界与后续方向

当前正式版为 **v1.1.0**；功能范围与验证条件见 [版本记录](docs/releases/1.1.0.md)，第一个正式版见 [v1.0.0](docs/releases/1.0.0.md)。合成模型的流程测试、真实服务连通、第二台机器安装和长期日用分别验证。

本实验分支另形成 **1.2.0-continuity.1**：完整记忆、前台与持久工作分离、上下文交接及恢复已接正常入口，关键合成链路与包内检查通过；尚未发布或完成真实服务／长期日用验收。范围、候选证据和迁移回退见[实施记录](docs/research/continuous-implementation-20261101.md)。

后续 **1.2.0-continuity.2** 修正世界引用中的计划／完成歧义，并集中完成自动离线与包内验收。真实服务、镜像环境和安装升级仍分别待验收；结果见[自动验收记录](docs/research/continuity-automatic-acceptance-20261101.md)。

最新实验预发布 **[1.2.0-continuity.11](https://github.com/3067997259-design/love-college-agent/releases/tag/v1.2.0-continuity.11)** 已完成同候选的 90 条真实检索、24 条故事、实际全新安装 34/34 项场景，以及 1.1.0 非空升级和恢复 5/5 项验证；检索总体达标，故事逐例核验通过。第二台 Windows 与长期日用尚未验收；下载、迁移回退、已知限制和证据见[版本记录](docs/releases/1.2.0-continuity.11.md)。

- 校园插件依赖独立的 Student Hub 后端和学校登录配置，没有通用的多学校即插即用能力。世界泡实验分支的 [v2 接入](docs/campus-facade.md) 已有书页记录、精确决定与只读存档的本机合成验收；旧校园入口退役，未发布真实校园服务或新安装验收结论。
- 可靠资料输入是文本和文字层 PDF；真实 TTS / OCR 质量、长期自主生活体验仍需继续验证。
- Office 文档转换和语音输入没有随安装包分发。
- 本地导出不代表已写入手机日历或外部待办平台。
- 私人存档当前不加密，含聊天和可能的私有证据，请自行保管。

接下来优先改善安装配置、真实日用、连续性与数据可靠性，再逐步扩展角色与工作能力。具体方向见 [维护计划](docs/maintenance.md)；尚未实现的方向不作为现有功能承诺。

## 起源、致谢与许可

项目起源于 Techathon 2026，比赛终版保存在 [Hackathon 分支](https://github.com/3067997259-design/love-college-agent/tree/Hackathon) 与 [冻结标签](https://github.com/3067997259-design/love-college-agent/tree/hackathon-2026-final)。从 v1.0.0 起，项目由 AfterRain 独立维护，版本与比赛无关。历史材料入口见 [项目历史](docs/history.md)。

感谢相关开源项目、工具与创作者。设计参考和素材来源见 [参考与来源](docs/reference-research.md)、[第三方说明](THIRD_PARTY_NOTICES.md)。

对话与工作执行基于 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH，MIT）构建，感谢 DeepSeek 团队开源。安装包随附未修改的 DSH 运行时及其第三方声明；接入过程见 [DSH 接入记录](docs/research/dsh-fork-spike-20261019.md)。

本项目以 [MIT 许可证](LICENSE) 开源，Copyright (c) 2026 AfterRain。第三方依赖、字体和引用素材遵循各自许可证。
