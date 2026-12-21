# LCA 系统关系图

按 `codex/world-book-growth` 的 `c162924` 绘制，覆盖[世界泡第 01–06 批](research/world-book-schedule-20261213.md)。从[主进程装配](../src/main/index.ts)核对当前连接。箭头表示命令、事件或数据的去向，虚线表示按条件取用。图中把跨进程的步骤合并为业务关系，具体权限见[隐私与数据](privacy-and-data.md)。

## 一天里，谁和谁打交道

```mermaid
flowchart TB
    UI["书本 · 桌面小窗"] <-->|"受限命令与安全投影"| Main["Electron 主进程"]
    Clock["统一时钟 · 调度器"] --> Rhythm["番茄钟 · 作息 · 注意力"]
    Main -->|"模式与活动状态"| Rhythm
    Main -->|"用户输入与事件"| Turn["DSH 前台回合"]
    Main -->|"身份 · 权限 · 额度"| Gate["模型路由与执行检查"]
    Rhythm -->|"空闲与占用"| Life["世界泡 · 角色生活"]
    Gate -->|"逐步放行"| Turn
    Life -->|"近期状态与已发生的见闻"| Turn
    Turn -->|"邀请与查询"| Life
    Turn -->|"委派目标"| Work["持续工作 · DSH 工作回合"]
    Work -->|"交付进度"| Turn
    Work -->|"按项目信任与审批"| Project["用户项目 · 实际文件"]
    Turn <-->|"按能力调用"| Tools["内置工具 · 扩展桥 · MCP"]
    Tools <-.-> Sources["文件 · 邮箱 · 校园助手等"]
    Life -->|"行程与物品变化"| Records["会话、生活与工作记录"]
    Turn -->|"模型所见与回复"| Records
    Work -->|"执行证据"| Records
    Records -->|"生活事件"| World["世界索引 · 场景与旧页"]
    Records -->|"允许的所见片段"| Memory["长期记忆"]
    Records -->|"可回顾的见闻"| Diary["加密日记"]
    Memory -.->|"召回"| Turn
    Records -->|"按范围备份"| Save["私人存档"]
```

**同一天有三种不同的进度。** 番茄钟决定何时安静和交流。世界泡按实际行程更新桃子去了哪里、带回了什么。持续工作按工具结果和文件证据更新你交给她的任务。三者共享时间和忙闲状态，各自保留依据。

- **她能自主生活。** 出行会检查当前时段、计时和忙碌状态。她在房间里也可以读写，个人书桌与用户项目分开。实际阅读还需要把授权材料绑定到书本实例。
- **你能参与故事。** 明确邀请交给生活规则处理。接受、出发、返回和取得物品是不同事件。随口一提没有直接改写地点或过去经历的权限。
- **对话接得上两边。** 每轮可以带入有限的生活背景、资料状态和记忆，前台还会看到工作进展。生活事件和工作检查点也可以主动进入同一条时间线。是否说出口、是否已经交付，仍须看回合结果。

## 一张书签如何穿过多个系统

```mermaid
flowchart TB
    A["自主散步或明确邀请"] --> B["行程判断与实际访问"]
    B -->|"返程确认取得"| C["同一枚书签 · 取得事件"]
    C --> D["追加生活变化 life/delta"]
    F["后来的折角 · 回放注入"] -->|"保留原版本"| D
    D --> E["可重建的世界索引"]
    E -->|"时间与见证范围"| Q["life_recall 查询"]
    Q --> T["对话中的依据"]
    C --> V["取得当天的画面规格"]
    V --> S["静态画面"]
    V -.->|"开启且有额度"| G["纸纹候选 · 程序合成 · 核验"]
    G -->|"通过"| H["带来源的核准图"]
    G -->|"不可用"| S
    H --> P["礼物架的今昔对照"]
    S --> P
    D -->|"当前外观与折角"| P
```

[第 06 批回放](research/world-book-06.md)里，第 13 天她带回纸书签，第 64 天测试在房间里注入折角，第 100 天仍可对照取得时和现在。实际使用没有定时折角。生成默认关闭，现有验证覆盖书签特写的程序约束、模拟输入与故障回退，独立视觉模型尚未接入。

| 同一件事的不同问题 | 由谁回答 | 判断依据 |
| --- | --- | --- |
| 书签当时长什么样，今天还在吗 | [生活变化](../src/main/life/ledger.ts)和[时点查询](../src/main/life/chronicle.ts) | 物品标识、取得事件、时间与后续版本 |
| 店主知道它后来折了吗 | [见证范围](../src/main/life/chronicle.ts) | 店主能查到有见证的相遇，房间里的私人变化不会自动共享 |
| 桃子对我讲过吗 | [共同见闻查询](../src/main/life/chronicle.ts) | 只认已交付且仍有效的回复中包含的事实原句。例如「书签的右下角压出了一道折痕。」换成「那张纸签右下角折了一下」就可能查不到 |
| 这件事让她怎么想 | [角色日记](../src/main/diary/service.ts) | 主观回顾单独保存，不改人物见闻、物品版本或任务结果 |
| 图片出错会怎样 | [画面服务](../src/main/world/scenes.ts)和[礼物架](../src/renderer/src/book/sheets/GiftShelf.tsx) | 可回退到静态图，生活事实独立保留。取得页与当前示意图分别展示 |

## 从图回到代码

| 系统 | 关键连接与边界 | 源码入口 |
| --- | --- | --- |
| 界面与身份 | 书本、小窗与引导向主进程取投影。受限桥提供快照、订阅、命令和制品读取。静态角色包与本人档案分开 | [preload](../src/preload/index.ts) · [控制器](../src/main/bridge/controller.ts) · [书台](../src/renderer/src/book/Stage.tsx) · [身份](../src/main/continuity/identity.ts) · [角色包](../src/main/characters/package.ts) |
| 相处与提醒 | 睡眠、熄灯、用户回合、自主回合、制礼与个人读写影响姿态和空闲判断。系统通知限急件和待批准工作 | [调度](../src/main/scheduler/index.ts) · [番茄钟](../src/main/pomodoro/service.ts) · [注意力](../src/main/attention/service.ts) · [通知](../src/main/notifications/service.ts) |
| 生活与房间 | 地点和内容包提供候选。访问、故事和物品按事件推进。房间由状态重建，书桌读写有独立范围 | [地点](../src/main/world/registry.ts) · [行程](../src/main/life/service.ts) · [间章与故事](../src/main/life/chapters.ts) · [书桌](../src/main/life/work/service.ts) · [阅读](../src/main/world/reading.ts) · [房间](../src/main/room/projection.ts) |
| 世界内核与画室 | 隐德来希内核驱动书页、跨墙席位与铅笔草稿投影；画室服务通过配套客户端管理 `lca.scene/1` 订单、跨重启找回与灯箱审图 | [运行时](../src/main/world/runtime-service.ts) · [内核桥](../src/main/world/engine/entelecheia-bridge.ts) · [画室服务](../src/main/world/atelier/service.ts) · [视觉编译](../src/main/world/visual/compiler.ts) · [灯箱](../src/renderer/src/book/AtelierLightbox.tsx) |
| 对话与执行 | LCA 准备上下文、管理路由和每步额度，DSH 执行模型与工具、重试和取消。独立隐私处理失败时停止相应业务 | [上下文](../src/main/context/composer.ts) · [生活背景](../src/main/life/reference.ts) · [回合](../src/main/dsh/execution.ts) · [配置](../src/main/config/model-settings.ts) · [资源](../src/main/resources/service.ts) |
| 持续工作 | 按当前请求委派。工作回合有独立日志和受限工具，按项目信任、沙箱与审批执行。结果未知先对账 | [委派](../src/main/work/request.ts) · [任务](../src/main/work/service.ts) · [项目](../src/main/dsh/projects.ts) · [核验](../src/main/work/result.ts) · [交付](../src/main/work/experience.ts) |
| 记忆与旧页 | 自动记忆只从成功模型输入的允许片段抽取。历史查阅、照片、可选光学记忆与日记分开处理。反馈和重新继续会改变有效来源 | [所见](../src/main/memory/seen.ts) · [检索](../src/main/memory/retrieval.ts) · [旧页](../src/main/history/recall.ts) · [照片](../src/main/history/photos.ts) · [光学](../src/main/optical/service.ts) · [重续](recontinue.md) |
| 资料与校园 | 新文件只自动绑定紧接的一轮。普通 IMAP 与校园助手分别接入。校园原文按具体选择授权，学校凭据和数据库留在独立 Student Hub | [文件](../src/main/documents/service.ts) · [邮箱](../src/main/mail/imap.ts) · [插件清单](../plugin-packages/campus-assistant/lca.json) · [校园接口](campus-facade.md) |
| 扩展与游戏 | 内置工具由主进程注册，DSH 托管可执行扩展，桥限制来源、事件和决定。地点包只提供数据与媒体。开发或展台模式的 Minecraft 经 MCP 使用独立回合 | [注册表](../src/main/plugins/registry.ts) · [DSH 扩展](../src/main/dsh/extensions.ts) · [桥](../src/main/extensions/ports.ts) · [内容包](../src/main/world/content-packs.ts) · [游戏](../src/main/minecraft/round.ts) |
| 画面、礼物与声音 | 场景图依赖已核实的生活记录，制品按令牌读取。赠笔另有来源核验。三维礼物需先接受并配置服务。语音是可选输出 | [画面](../src/main/world/scenes.ts) · [制品](../src/main/artifacts/hub.ts) · [赠笔](../src/main/gifts/quill.ts) · [制礼](../src/main/gifts/service.ts) · [语音](../src/main/voice/service.ts) |
| 持久化与恢复 | 追加记录保留历史。私人存档未加密，包含范围内的记录和资产，排除凭据、用户项目文件与可重建的世界索引。恢复前自动备份，未完工作待核对 | [日志](../src/main/journal/file.ts) · [会话](../src/main/store/session.ts) · [归档](../src/main/backup/archive.ts) · [分块](../src/main/backup/blocks.ts) · [恢复](../src/main/backup/restore.ts) |

图中只画已有连接。店主目前由具体相遇事件推进，完整社会模拟、花语乡互通与任意角色重绘仍未接入。更多运行边界见[技术方案](tech-design.md)。
