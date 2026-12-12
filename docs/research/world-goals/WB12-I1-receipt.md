# WB12-I1 — 书本实例与真实阅读材料接口

状态：接口、纯校验和相关兼容检查完成，执行模型工程自审通过；消费方待 WB12 接入。

基线：`codex/world-bookstore` / `52134f8`（WB11 完整候选回执），本次提交为 `SELF`。D2 已明确 A；没有选取用户文件、真实模型调用或后台阅读。

## 改动

- 新增真实文本元数据、书本实例绑定、当前回合 grant、私有文本片段、实际 DSH 输入 / 产物回执和安全进度投影合同，见[阅读合同](../../world-reading.md)。
- `validateReadingBinding` 核对已发生的取得事实、世界 / 包 / 实例身份及精确材料版本；`validateReadingAccess` 检查用户 / 角色 / profile / dataRoot、当前主进程激活与会话修订、活跃授权、来源 hash、许可范围及隐私路由。
- `validateReadingChunk` 同时限制 UTF-16 长度和 UTF-8 字节数，绑定实际片段 hash；完成进度依赖主进程核对的 DSH 成功输入和实际产物，不接受模型自述。
- 地点纪念品新增可选 `reading: bind-local-text`。没有改内置包数据或激活阅读；旧合成材料 schema 原样保留，真实材料不能通过旧 `source: fake` 入口冒充合成来源。
- 区间合并不重复计数，节选完成不算全书覆盖；撤销后历史可读但不产生新授权。恢复 / 重启 / 重新继续必须使用新的活跃授权。

## 验收

| 检查 | 结果 |
| --- | --- |
| `pnpm exec vitest run tests/unit/world-reading.test.ts tests/unit/world-scenes.test.ts tests/unit/world-life.test.ts tests/unit/life-work.test.ts` | 4 文件、43 项通过；其中新合同 8 组 |
| `pnpm typecheck` | 退出 0（最终源码） |
| 相关共享接口与测试 ESLint | 退出 0 |
| `git diff --check`、文档链接 | 通过 |

负例涵盖：虚构封面和缺失文本元数据、原文 / 任意路径混入元数据、未取得书本或未来取得、包版本串用、四维 owner 变化、源文件 / 解码文本变化、撤销、旧激活、会话重新继续、过期和范围越界、路由切换、片段 UTF-8 超限、伪造输入或产物回执、进度重复和回执冲突。原四个相关消费者测试保持通过。

工程自审明确区分：schema 接受、当前授权、真实来源可读、DSH 成功输入、产物落地和全文范围覆盖。纯函数接收的事实 / 活跃授权 / execution 必须来自主进程受信状态，调用者传入同样形状不构成权威。接口批没有读取真实文本，未宣称 Electron、真实模型、安装或跨日验收。

下一步 WB12 接消费方，执行用户允许的后续合成测试；美术已知问题保留，正式素材采用按具体候选审阅处理。回退本次接口提交不会改变现有日志、数据或角色作息。
