# V04-A C01–C06 脱敏回报表（只读交接）

- **LCA 构建**：`1.1.0` · 分支 `codex/world-visual-04a` · 提交 `08bdcfb3` · 源码指纹 `a4c5c4e9c7683c6c` · `out/` 摘要 `fd74443d8a1f1de1`（365 文件）
- **协议与输入**：`atelier.render/1` / `M3.0-rc1` / `lca.scene/1`（三份契约文件 + `extended-vectors.json` 逐字节校验一致）
- **证据边界**：本表仅含 LCA 侧离线替身、Windows 假 Render 子进程与隔离 Electron 实测证据；**真实画室调用 = 0，真实供应商调用 = 0，真实费用 = 0**。数值 `0` 仅用于实测为零；对端未交接项标明 `待对端`。

## C01–C06 逐例与独立子例清单

| 用例 / 子例 | LCA 与画室版本 / 模式 | 向量与输入摘要 / 运行别名 | 能力 / 提交 / 受理 / 核对 / 查询 / 领取 | 归属、恢复、用量与异常 | 结果 / 复现步骤 / 对端证据 |
| --- | --- | --- | --- | --- | --- |
| C01 / 总表（默认关闭、旧客户端 exit 2、缺 `lca.scene/1`、错根/真实画室拦截、无发布、`external`、同版 epoch 回滚、查后 `409 target_changed`） | LCA `08bdcfb3` · 内存替身 + Windows 假子进程 | `5cece7f332289dda` / `c01-none` | 5 / 1 / 0 / 0 / 0 / 0 | 全部零受理、零挂图；发现 `external` 自动暂停新单；`target_changed` 拒绝且零自动刷新补投 | **通过** · `pnpm test:world-visual-04a` · G01/G02/G04 已有对端初版证据 |
| C02 / 三种镜头（`empty`、`aisle`、`duo` 正反位、8/9 人、同名换装、未知相遇、13 反例、15 回执向量、12 PNG 向量） | LCA `08bdcfb3` · 纯本地编译与严格 RFC 8259 词法校验 | `d7edf05dd824ccb9` / `c02-compile-only` | 0 / 0 / 0 / 0 / 0 / 0 | 三种镜头与 `fixtures.json` 逐字段一致且字节可重复；缺近景由 LCA 显式留空；13/13 反例拒绝；1/1 合法 PNG 通过、11/11 坏 PNG 拒绝 | **通过** · `pnpm test:world-visual-04a` · G02 已有 / G06 待对端 |
| C03 / 20 路并发去重 + `409 key_conflict` + 7 处崩溃注入（冻结/预留/可能发送/落号前/落号后/领图后/入册前） | LCA `08bdcfb3` · 内存替身 + 持久化账本 | `3c4f67037c0b4783` / `c03-20x`, `c03-after-*` | 8 / 6 / 5 / 2 / 2 / 5 | 20 路并发仅 1 受理 1 扣额；`key_conflict` 不改原单；发送前崩溃退回 `needs_confirm` 并释放预留；落号前仅允许 `lookup`；落号后仅按号 `status/image`；入册后幂等升 `ready` | **通过** · `pnpm test:world-visual-04a` · G04 已有对端证据 |
| C04 / 模拟时钟精确 `fixtures.sequence` + 乱序双图 + 三种迟到原因（修订/事件/重画） | LCA `08bdcfb3` · 内存替身 + Windows 假子进程 | `52e11e20c6bc4108` / `c04-seq-late-rev3`, `c04-fast-empty-curr`, `c04-slow-duo-late` | 4 / 3 / 3 / 1 / 3 / 3 | `fixtures.sequence` 精确 1/1/1/1/1；修订 3 迟到只入历史不盖修订 4；先到新图与后到旧图乱序无错挂 | **通过** · `pnpm test:world-visual-04a` · G03 已有对端证据 |
| C04 / 真实 Electron 三册对比（晚到重启 / 早到当前 / 关图对照）+ 一次性 `duo` 丢执演练 | LCA `08bdcfb3` · 隔离 Electron + 假子进程 + DSH 脚本模型 | 见 `out/` `fd74443d8a1f1de1` / Book1/2/3 | Book1: 6/2/2/2/1/2；Book2: 2/1/1/0/0/1；Book3: 0/0/0/0/0/0 | 三册归一化后的对话、可验文件 SHA-256、生活位置与观察记录 100% 一致；未决途中导出 `.lca-save` 310 ms 且零队列/密钥泄漏；`duo` 演练截断回执后自动解除并暂停，重启找回归入修订 4 | **通过** · `pnpm test:world-visual-04a-book` · G03 已有对端证据 |
| C04 / 真实墙钟 ≥120 秒假子进程慢图（含途中 2 轮对话、交付、推进与 `.lca-save` 备份） | LCA `08bdcfb3` · 隔离 Electron + 真实 1x 时钟 + 假子进程（`realDelayMs=122000`） | 墙钟实测 `totalWallMs=130082ms` / `slow-120s` | 2 / 1 / 1 / 0 / 17 / 1 | 发出到受理 491 ms；总墙钟 130,082 ms；途中导出 `.lca-save` 267 ms 且解冻后自动续跑退避轮询（17 次，零忙轮询）；最终归入 `historical-late`（`event-advanced`）修订 3，修订 4 未被覆盖 | **通过** · `pnpm test:world-visual-04a-book` · G03 已有对端证据 |
| C05 / 三种独立终态（`failed`/`rejected`/`unknown`）+ `recordedState=delivered` + `401/403/404/409/410/422/429/503` + 超时/断线/坏 PNG/错路径/额度耗尽 + 进程挂起/崩退/畸形 stdout | LCA `08bdcfb3` · 内存替身 + Windows 假子进程 | `177f040f45dcb873` / `c05-terminals`, `c05-http-faults`, `c05-image-faults` | 12 / 12 / 5 / 0 / 0 / 3 | 全部终态无图与异常均未污染画册；历史交付复领遇 `410` 保留原展示版；零自动重画/换模型/静默降级；中文/空格/`&` 目录及环境变量剥离通过 | **通过** · `pnpm test:world-visual-04a` · G04 已有 / G05、G07 待对端 |
| C06 / 同修订重画（`intent-replaced`）、分支分叉、来源撤回、错工作区、错 ID、人工拒绝后复领、普通书与迷你窗权限隔离 | LCA `08bdcfb3` · 内存替身 + 隔离 Electron | `c379869ff6d6971f` / `c06-redraw-*`, `c06-branch`, `c06-revoke`, `c06-ws-id` | 6 / 5 / 5 / 0 / 5 / 4 | 重画旧意图归档不覆盖；分叉/撤权拒挂（`scope_rejected`）；错工作区零越库查询；人工拒绝复领不复活；普通书/迷你窗/模型上下文零投影、零命令权限 | **通过** · `pnpm test:world-visual-04a` + `pnpm test:world-visual-04a-book` · G01/G03 已有 / G06、G08 待对端 |
| V04-B / 真实本机画室首轮联调（`empty`、`aisle`、`duo` + 可选丢执演练） | 待作者同意后启动 | 未测 | 未测 | 未测（A 的替身回执不充当 B 结论） | **未测** · 待画室补齐 G05–G09 并获作者明确启动 |
