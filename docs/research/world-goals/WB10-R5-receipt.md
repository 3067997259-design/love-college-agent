# WB10-R5 修订回执：地点美术自动批跑、遮罩预检与 VLM 初筛工作流

- **Goal ID**：`WB10-R5`（离线制作与校验流水线修订）
- **仓库与分支**：`love-college-agent` / `codex/modloader-v2`
- **Base SHA**：`7f8ced2`（`CP-CAFE-02`）
- **本批提交**：`SELF`（`工具：升级地点美术自动批跑、遮罩预检与视觉初筛工作流`）
- **核心边界**：`src/**`、`packs/builtin/**` 与运行时资产 **零修改**；现有 `place-workflow-core.ts` 账本哈希链、并发锁与 D3/D4 门禁保持完整未削弱
- **结构化证据**：[world-wb10-r5-20261201.json](../evidence/world-wb10-r5-20261201.json)
- **关联文档**：[离线制作与审图说明](../../place-art-workflow.md)、[测试说明](../../testing.md)

## 1. 交付内容

| 模块 | 文件 | 实际能力与边界 |
| --- | --- | --- |
| 像素预检、内羽化合成与汇总审图板 | [place_pixels.py](../../../art/tools/place_pixels.py)、[place-workflow-cli.ts](../../../art/tools/place-workflow-cli.ts) | 新增 `preflight-mask` 离线硬门禁（校验槽位边界、保护区重叠、`minProtectedMarginPx` 安全距离、`forbiddenRectsPx` 禁改框与轮廓亮度梯度，输出红绿色弱友好的 Okabe-Ito + 虚/实/点线型 + 像素标尺诊断图 `preflight-overlay.png` / `preflight-crop.png`，违例返回退出码 `2` 并保留诊断图）；`compose` 支持可选 `featherPx`（`0..48` 仅在 `mask > 0` 内余弦羽化，数学保证 `compositeOutside.changedPixels === 0`）并改用明度单调递增的色弱友好差值热图；新增 `review-pack` 高对比度汇总审图板（含透明图标棋盘格底纹与 `sha256[:10]` 标牌） |
| 串行 DAG 批跑器 | [openai-batch-runner.mjs](../../../art/tools/openai-batch-runner.mjs) | 面向已获 D3 批准的 `BATCH_DIR`，启动时单次编译 `place-workflow-cli.ts` 复用执行：`preflight-mask`（失败在 `begin` 前中止，零调用/零花费）→ `begin` → `openai-place-single.mjs` → `finish` → 自动 `compose` / `normalize-icon` 派生落账 → 自动生成 `review-pack.png` 与 `batch-run-summary.json`。严守串行、`retry: never`、首错即停；`--dry-run` 零调用预检；`--adapter` 仅允许用于 `mode: "fixture"`，生产清单硬拒绝 |
| VLM 视觉初筛器 | [openai-vlm-critic.mjs](../../../art/tools/openai-vlm-critic.mjs) | 面向 `character-board` / `detail-edit` / `transparent-icon` 三种模式调用 OpenAI 多模态严格 JSON schema 输出 `severity`（`pass-to-human` / `warn` / `red-flag`）、结构化缺陷列表与成本估算，`transparent-icon` 附带本机透明通道/贴边检查。固定 `advisoryOnly: true` / `replacesHumanAdoption: false`，不写入 `journal.jsonl`，不替代 D4 人审或 `director` 门槛；支持 `--dry-run` 与仅限 `127.0.0.1` 的本地 mock 测试开关 |
| 离线测试与文档 | [place-pixels-check.py](../../../scripts/fixtures/place-pixels-check.py)、[place-workflow-check.mjs](../../../scripts/place-workflow-check.mjs)、[place-art-automation.test.ts](../../../tests/unit/place-art-automation.test.ts)、[place-art-workflow.md](../../place-art-workflow.md)、[testing.md](../../testing.md) | 新增 3 项 Python 像素单测、2 项 CLI 像素门禁与 4 项离线自动化单测（覆盖生产拒绝 `--adapter`、`--dry-run`、`forbiddenRectsPx` 阻断在 `begin` 之前、完整 DAG 派生落账与首错停止、VLM `--dry-run`/非本机端点拒绝/本地 mock HTTP 往返） |

## 2. 验证证据与真实 API 阻塞实录

### 离线静态、像素与自动化验证（全部通过）

| 检查 | 结果 |
| --- | --- |
| `pnpm typecheck` | 通过（退出码 `0`） |
| `pnpm lint` | 通过（ESLint `0` 错误、`0` 警告） |
| `pnpm test:place-art`（`LCA_ART_PYTHON`） | 通过：`13/13` Python 像素测试 + 全部 6 种 CLI 像素模式 + 归档/派生/并发原子锁检查全绿（`0` 外部调用） |
| `npx vitest run tests/unit/place-workflow.test.ts tests/unit/place-art-automation.test.ts` | 通过：`2` 文件 `17/17` 用例全绿（`0` 外部调用） |
| 咖啡馆真实素材离线基准（`CP-CAFE-01` 正负对照） | `preflight-mask` 对花瓶瓶身禁改框 `[195, 406, 290, 560]` 精确拦下 `vase-r1` 坏遮罩（退出码 `2`，重叠 `12,635` px），放行 `vase-r2` 锁框遮罩（退出码 `0`，重叠 `0` px）；`review-pack` 生成 4 联高对比审图板并已人工打开核验色弱友好标尺与棋盘格效果 |

### 真实 OpenAI Platform API 探针与阻塞记录（实际计费 `$0.00`）

- 在用户 `2026-12-01` 授予的 `$10.00 USD` 专项测试额度内，先通过只读 `GET /v1/models` 确认 Key 与模型列表可见（`HTTP 200`，`103` 个模型，含 `gpt-image-2.6-sunburst` / `gpt-image-2.6-flare`，`x-request-id: 07a5d9c8-971e-41cb-b0aa-1d37c12b1034`）。
- 随后对 `openai-vlm-critic.mjs`（`gpt-5.4`）执行真实接口基准测试时，网关返回 **`HTTP 429` (`type: "insufficient_quota"`, `code: "credit_balance_exhausted"`, `x-request-id: req_6a2ef5a93a024680a4d6104156be7b8d`)**，提示账户当前无可用 API Credit（原赠金可能已到期或随 Pro 订阅结束失效）。
- 按停损规则已立即停止所有外部 API 调用，本次实耗 **`$0.00`**；保留真实失败证据，不以本地 mock 结果冒充真实 VLM 基准通过。待账户恢复可用余额后，即可零改动直接运行 `openai-vlm-critic.mjs` 实测与 `CP-ROOFTOP-01` 天台生产。

## 审阅

- 执行模型工程自审：通过（离线工程与静态检查完整；真实 OpenAI API 基准因账户 `credit_balance_exhausted` 暂阻塞，已如实记录）。
- 独立审阅：待安排补充。
