# EX04-I2：激活适配器的来源绑定标识

状态：接口完成，2026-11-10，提交 `SELF`；base 为 EX04-I1 `0dbbe9cbf193b0ab7db659fc0f4d7e23febb8a53`，执行模型工程自审，独立审阅留空。当前 worktree 的 EX04 实现仍在开发，本提交只暂存本接口、合同测试与本文档。

EX04 双包合成验收准备发现 `ExtensionActivation` 未提供来源元数据所需的 `bindingId`。新增只读宿主绑定 ID；不从 `instanceId`、配置或插件声明推断，也不暴露 capability lease。Cordis 在 EX04 实现中从已验证的 active lease 提供该值，所有调用仍由服务构造信封，适配器不能自改作用域。

两个接口测试文件 15 项通过；接口文件和测试的 ESLint 通过。首轮工作树 typecheck 失败：尚未提交的 EX04 夹具缺少 `input-gate.js` 声明，以及默认 UUID 参数推导过窄；这些错误不在本接口提交范围内。输出保留在 `test-results/world-goals/EX04-I2/typecheck.txt`。该轮结果在接口提交时被误记为通过，本段明确更正；修复后的工作树结果由 EX04 回执另行登记，不作为本接口已有运行时证据。没有外部服务调用、安装或发布。新 revert 可回退本接口；先处理后续消费者。

## 审阅
