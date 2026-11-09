# WB08：丰富事实表达、界面与恢复

状态：本批完成，2026-11-10；提交 `SELF`。LCA / `codex/world-0b`，worktree `D:\lca-workspace\worktrees\lca-world-0b`；base / 前置接口 WB08-I1 为 `410a69fa52869d49143f620eac987d3ac0f20f8d`，前置规则 WB07 为 `608bedccb28a5a57c43240d6517edbc92554e593`。按授权队列继续；本批执行模型已工程自审，未冒称独立审阅或协调分支已合并。

## 实际文件与行为

- `src/main/life/{reference,tools}.ts`：共同的决定、访问和实例投影。决定不当经历，改期需重新邀请，过期计划明确状态；只送实际见闻及已取得实例，不给未来事件/种子/冷却历史。工具已取消时不派发动作；参数不能伪造调用回合。
- `src/main/{dsh/execution,index,life/service}.ts`：消费 WB08-I1 的宿主调用归属。只有同一未取消前台 user/chat 回合可以排除自身忙碌；work、Worker、其他回合、维护、协作者和其他业务 guard 仍有效。出发归属仅在进程内保留，重启不重放。
- `src/renderer/src/book/life/{SillItems.tsx,world.ts}`、`book/sheets/{GiftShelf.tsx,ScheduleSheet.tsx,sheets.css}`、`tools/LifeControls.tsx`、`voice/book.zh.json`：日程上的决定解释及已发生见闻；纸条/礼物架/高级面板的实例名称、外观、来历。旧物无资料时保持原有降级，不补故事；无对应线稿的文字物品只显示文字。
- `tests/unit/{world-visits,recontinue,dsh-journal,sleep}.test.ts`：安全投影、取消、调用归属、睡眠改期、重新继续保留生活事实，以及生活存储不能绕过成功输入资格。
- `scripts/smoke-world-0b.mjs`：实际 Electron、固定 DSH 与本机脚本模型的端到端验证；报告和稳定截图。WebGL 画面使用既有 photoReady 标记等待，避免把过渡帧当最终画面。
- 包格式、技术/测试文档、导航、0B 合同、台账与本回执同步。日记生产逻辑和原始美术均未改动。

## 退出条件和证据

最终输出均在 `test-results/world-goals/WB08/`，除明确保留的首轮失败外，下列命令退出 0：

| 检查 | 实际结果 | 输出 |
| --- | --- | --- |
| `pnpm typecheck` / `pnpm lint` | node/web 类型及全仓静态边界通过 | `typecheck-final.txt`、`lint-final.txt` |
| `pnpm test` | 154 文件、1140 测试通过；2 文件、8 项显式配置 PostgreSQL 集成测试跳过 | `unit-final.txt` |
| 补充 DSH 调用归属回归 | 56 项通过；覆盖 user/chat、work、自治、维护与取消边界 | `caller-final.txt` |
| `pnpm build` | main/preload/renderer 通过；之后仅测试脚本和文档调整 | `build-initial.txt` |
| `node scripts/smoke-electron.mjs` | 实际源码 Electron 启动/重启、CSP、字体、隔离和受限 IPC 通过 | `electron.txt` |
| `node scripts/smoke-world-0a.mjs .../legacy` | 海岸、秋千、缺失地点三组旧日志原字节、规范投影、书页和小窗通过 | `legacy/report.json`、6 张截图、`legacy.txt` |
| `node scripts/smoke-world-0b.mjs .../native-settled` | 8 天两地点、2 件实例；改期、无物品访问、模型实际请求、重新继续、重启、非空存档恢复全部通过 | `native-settled/report.json`、5 张截图、`native-settled.txt` |

原生组合脚本从真实 DSH 工具发起邀请和出发，核对回执后的实际模型请求，不只调用 life.dispatch。八次访问在两池间交替，同地点相邻细节不重复；访问有实际事件但不保证带物。日程只显示已经发生的文字，纸书签不借用贝壳图。已人工查看五张最终截图：改期、书店外出、返回见闻、两件纪念品、窗台纸条；布局可读且最终 WebGL 画面已稳定。

重新继续实际撤下当天选定对话，重启后生活访问/物品逐字相等；再导出非空 `.lca-save`，推进三十天、导入恢复并再次重启，八次访问/两件物品保持原样且回房间，没有补造恢复空档经历。旧物原字节兼容及未知包通过 legacy 脚本和单测验证。日记/记忆仍只使用既有允许输入；没有从存储补填材料。

首轮 `native-first/` 保留失败：测试等待了错误的重新继续阶段名，且仅跳调试时钟没有重开日志日。随后改为 ready 阶段和逐日真实重启，`native-second/` 通过。`native-final/` 的流程也通过，但截图捕捉了 WebGL 过渡；最后以明确 ready 信号得到 `native-settled/` 稳定截图。没有借这些合成重跑调用真实模型。

## 自审、回退和下一批

工程自审核对：只排除当前生活工具自身，不放宽实际工作/取消/维护；模型看不到计划事件；同世界过滤物品；旧记录缺字段仍不编故事；原生恢复/重新继续不重复取得物品；美术和日记规则保持既有边界。阶段汇总见 [0B 回执](../world-bubble-0b-receipt-20261110.md)。

最终 `git diff --check`、截图脚本单独 eslint 通过；10 份改动 Markdown 的 217 个本地链接检查无缺失。

所有 profile、模型和数据均为隔离合成；未访问日用凭据、未调用真实模型/付费生成、未安装发布。真实叙述质量、第二台 Windows 和长期使用未验收。DSH 仍固定 `0.2.1-rc.2`，下一批 EX01 才升级；编译产物不能替代安装验收。

回退使用新增 revert 提交并保留原历史；恢复测试存档可回到原测试状态。新字段不保证旧二进制可读，不改旧日志以强行降级。协调检出 `codex/world-places` 未移动；下一阶段从本批已验证提交创建独立分支，待独立审阅结论另留审阅节。

## 审阅
