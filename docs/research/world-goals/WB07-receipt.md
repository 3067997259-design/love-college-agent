# WB07：访问决定、内容轮换与六处文字池

状态：本批完成，2026-11-10。提交 `SELF`。分支 `codex/world-0b`；worktree `D:\lca-workspace\worktrees\lca-world-0b`；base / 前置 WB06：`2e679c13324afafa3b713809a8a6226ad021a602`。工程自审完成，未冒称独立审阅。D1 允许婉拒/改期并说明原因已经落实。

## 实际改动

- `src/main/life/service.ts`：邀请决定、接受后计划、拒绝/改期无计划、过期计划、出发创建访问、阈值事件、返回取得物品。原有 outing/item ID、一次/日、自动散步窗口和 idle 门槛保留。每次保存同步观察水位，恢复不补做未来事件；决定有界保留时保护未出发计划的接受记录。
- `src/main/life/visits.ts`：按 owner/世界/地点/日期/outing/规则版本确定种子；稳定排序、权重、冷却、最久未见回退、时段/细节兼容过滤。实际选择与文本快照保存，模板 ID 和事实实例 ID 分开。
- 六包各 `manifest.json`/`place.json`：版本 1.1.0，各三条细节、四条事件、一个含三种外观的物品模板，六处均可自动散步。贝壳、落叶、纸书签、纸杯垫、天台落叶和留言纸只作为虚构生活物品；不创建书桌阅读材料。原有背景、线稿和 `art/` 均无变化。
- `src/main/validation/{life,backup,world-fixture}.ts`：合成必得物品池专门验证 acquisition/storage/recovery，明确与真实六池的轮换测试区分。非空存档保留实际服务产生的丰富访问/物品实例。
- 单测 `world-visits` 新增规则、恢复和容量场景，`life`、`world-life`、`world-registry` 更新有意改变的断言；注册表仅修改解释性注释。相关说明为[事实合同](../world-bubble-0b-facts-20261110.md)和[包格式](../../place-packs.md)。

## 退出条件与检查

同输入/规则版本可重现；六处各 12 次连续访问，邻次细节/事件轮换，存在有物品和无物品访问；旧冷却耗尽与空池、条件不匹配分别测。1000 天真实 life 服务选址覆盖六处，outing ID 保持原算法，新的地点序列 hash 为 `6a888d5f0918171f09ad8dab620f523edd4320535daf5308b08575f266ea7f17`。原 0A 二选一基线和素材哈希继续保留，不能把新行为冒称与 0A 完全相同。

新访问出发前无见闻，阈值前提前返回无事件/物品；达到阈值产生事件、返回时只取得一次。婉拒、改期、冲突、到期未出发都不变成经历。来源、事件实例引用和物品 ID 稳定；缺包/重启/恢复后文本不重选，恢复空档不补工作。旧日志原字节与旧物兼容测试仍通过。

所有最终检查退出 0，证据在 `test-results/world-goals/WB07/`：

| 检查 | 结果 | 文件 |
| --- | --- | --- |
| pnpm typecheck | node/web 均通过 | typecheck-final.txt |
| 变更文件 eslint | 通过 | lint-final.txt |
| 九套世界/生活/外景单测 | 115 通过 | regression-final.txt |
| 满 500 出行/物品/决定投影 | 内置内容低于 2 MiB 单行上限 | storage-window.txt（13 项规则测试） |
| pnpm build | 主进程、preload、renderer 构建通过 | build-final.txt |
| node scripts/probe-electron.mjs life | 真实 Electron/SQLite，合成取得池、重启/恢复/过期/离线去重通过 | life-final.txt |
| node scripts/probe-electron.mjs backup | 非空实际导出恢复、其他用户隔离、崩溃回滚等通过 | backup-final.txt |

初次回归的 9 项失败保存在 `baseline-regression.txt`：均来自原二选一、每次必有物品及旧版本号断言，按明确的 0B 扩展更新；没有删除旧基线。自审发现延后出发的保存水位和冷却历史冗余，已在本批修复并新增边界测试。冷却只保存实际所需窗口，内置为两次；第三方更大池的总量预算在 PK 安装阶段仍需验证。

## 边界与下一批

这是规则/存储中间态，WB08 尚未完成工具回执、模型事实、纸条与礼物架的完整丰富表达；不宣称产品体验或独立审阅通过。只运行隔离合成 profile（端口 5381/5383/9531），未调用真实模型或付费生成、未安装发布。全仓回归、Electron 界面和重新继续组合留 0B 的 WB08 统一验收。

回退：保留历史，代码可以 revert；新字段保存后不承诺旧二进制能读新日志，不改写既有记录以实现降级。必要时恢复独立测试存档，日用数据与主检出未参与。本批与 WB06 串行独立提交，后续 WB08 从 `SELF` 继续。

## 审阅
