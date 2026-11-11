# REVIEW-R1：场景与阅读契约复核

基线：`1621137`；分支：`codex/world-stage-review`。外部报告 `world-bubble-stage-review.md`（2026-11-11）及其 `scratch/review/WB09-12.md` 为待核实线索。

- WB-F01 成立：可选的书仍必须处理已观察到的朝向异常；不确定进入人审，必需但不可见拒绝。此字段表达角色使用中的操作面关系；故意展示书本、无操作者的静物按美术规范解释，不能仅凭镜头能看见书页判错。
- WB-F03 成立：阅读块拒绝孤立 UTF-16 代理项，完整增补平面字符仍可用。未实现真实阅读消费方。
- WB-F04 在主报告中缺少定义；分阶段附件明确指左向人物的丝带可见性，与现有美术规范一致，补充契约约束。

验证：`pnpm exec vitest run tests/unit/world-scenes.test.ts tests/unit/world-reading.test.ts`，2 文件、15 测试通过。未发起生图或真实服务请求，未采用候选素材。
