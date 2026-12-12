# 地点素材离线制作与审图

WB10 已实现维护者工具与本地夹具验收。它使用 [WB09 场景合同](world-scenes.md)，不启动应用、不读凭据、不调用外部模型、不写运行时素材。正式生产仍需[执行路径 D3](research/world-bubble-goal-execution-path-20261109.md#31-只在相关批次前收齐的决定)；采用需要 D4 的确切文件 hash 和人审。书店方向见[一页纸](research/world-bookstore-brief-20261110.md)。

## 入口与依赖

- [命令入口](../art/tools/place-workflow.mjs)：`node art/tools/place-workflow.mjs help`。复用仓库 Vite 编译维护者 TypeScript，临时编译产物留在忽略的 `test-results/`，不运行 Electron。
- [账本与归档](../art/tools/place-workflow-core.ts)：实际 schema 为 `productionManifestSchema`，集成适配器调用 `runSingle`。CLI 的 `begin` / `finish` 用于工具调用无法放进 Node 回调时的人工交接。
- [像素处理](../art/tools/place_pixels.py)：Python、Pillow、NumPy。设置 `LCA_ART_PYTHON`，不自动安装包。像素处理限单帧 PNG、边长 8192 以内、总像素 8 Mi 以内。
- `pnpm test:place-art`：确定性几何夹具、实际 CLI、两个进程争一个请求名额、派生图归档与采用 hash 检查。没有正式人物素材或真实服务调用。

```powershell
$env:LCA_ART_PYTHON = (Get-Command python).Source # 选择已安装 Pillow / NumPy 的解释器
pnpm test:place-art
node art/tools/place-workflow.mjs help
node art/tools/place-workflow.mjs compile-prompt art/prompts/2026-11-11-bookstore-v2/board-day-spec.json NEW_PROMPT.txt
node art/tools/place-workflow.mjs audit-prompt art/prompts/2026-11-11-bookstore-v2/board-day.txt character-board
node art/tools/place-workflow.mjs audit-manifest . MANIFEST.json
```

## 主创模型门槛、双锚点参考与提示词纪律

结合 [2026-11-09 生图探针](research/world-image-probe-20261109.md) 与 [WB11 回执](research/world-goals/WB11-receipt.md) 的实测对照，地点人物底图的提示词编写、视觉审图与局部修改配方由 [place-prompt-spec.ts](../art/tools/place-prompt-spec.ts) 提供结构化编译与静态预检：

1. **主创与审图模型层级门槛（`director`）**：涉及角色立绘与场景关系的提示词撰写、审图观察（`SceneObservation`）和精修配方，统一由 Argon 或同级以上 Gemini Pro 多模态模型负责（`tier: 'argon' | 'gemini-pro-or-above'`）。新人物生产清单记录 `manifest.director`；声明了 `director` 的批次在落盘模型观察回执时，若 `reportedModel` 不在允许层级内则直接拒绝归档。
2. **全身 / 中远景人物双锚点参考**：整张 `4115×3571` 的 `design-sheet-v2.webp` 带有中文排字、色卡和二十余个小分格，单独传给 `gpt-image` 会在服务端内部缩放后丢失五官细节，导致中远景脸型缩窄为尖下巴大众脸，并诱发模型照搬三视图的立正 A-pose。人物底图至少附上两类互补参考：
   - 从 `design-sheet-v2` 裁出的**无文字服装与多角度头像拼图**（锁定披肩、裙长、鞋袜和左侧深藏青丝带结构）；
   - 已采用的**近景表情原图**（如 `approved/facing-user_calm.png`，锁定柔和圆润的脸颊—下颌弧线与偏灰琥珀瞳色 `#9C8C83`）及外景画风基准（如 `away/coast-day.png`）。
3. **反军姿体态与自然构图描述**：
   - 提示词明确声明不照搬角色参考图的三视图立正姿势，写出微侧的前四分之三躯干角度、重心落在一侧腿上的松弛站姿（contrapposto）、手部与身旁木架或窗台的轻搭关系，以及自然的头部微倾；不暗示尚未发生的购书或阅读完成事实。
   - 归一化浮点框（如 `x=0.47..0.69`）只留在 `PlaceSceneLayout` 交由像素与锚点 QA 校验，禁止直接写进自然语言提示词，改用前中后景与三分法方位描述。
   - `character.postureMode` 可选 `standing`、`seated`、`railing-lean` 或 `medium-framed`。倚栏或中景构图使用连贯的躯干支撑线，省去站姿的双脚落地指令。静态预检会标记侧向扭腰的 S 形指令。既有规格可继续省略该字段，坐姿仍可从姿态描述识别。
4. **脸部轮廓跑偏的处理边界**：全身底图若出现脸颊或下颌比例失真，优先用双锚点参考重出底图，再向傍晚和夜晚扩展；若做局部遮罩修脸，遮罩须包含发丝内缘与颈部领口衔接并附上近景表情参考，避免 ~84px 紧贴小框锁死下颌外轮廓（见 [书店底图 v2 模板](../art/prompts/2026-11-11-bookstore-v2/README.md)）。

## 固定一个生产批次

在新的自有目录准备 manifest。不要把旧探针目录作为新批次继续执行。每批最多 64 项请求，串行发出。新地点可以使用制作侧 `stage: blueprint`：背景和变体只声明槽位，不写不存在的 asset/hash；复用 WB09 的几何与裁切规则。blueprint 不是可安装的 PlaceSceneLayout，WB12 必须另建真实资产绑定和最终布局，D4 按最终清单核对制作与安装布局的来源对应。

manifest 记录：

| 内容 | 必填信息 |
| --- | --- |
| 批次 | ID、`fixture` 或 `production`、USD 或 tool-quota 计量、调用上限、费用上限（USD 为整数微美元，tool-quota 必须为 null） |
| 行为 | 失败和未知都占次数、失败停止、`retry: never` |
| 布局 | 受控本地文件、实际字节数 / SHA-256、来源、许可、对应授权证据 |
| 每项请求 | ID、图片或观察、供应者、请求模型（可为空）、提示词文件、place-board brief、固定审图规则、参数、该次费用预留 |
| 参考 | identity / edit-target / mask / scene；精确本地文件，或同一 manifest 中先前图片请求的结果 ID |

文件引用都带 `path / sha256 / bytes / origin / license / permissionRef`。原文只放在维护者选定的输入根内；路径不得逃出根、经过符号链接 / junction 或多重硬链接。不接受密钥、任意供应者参数字典、签名 URL、原始错误正文或运行时聊天 / 日记。提示词最多 32,000 字节。

从前项结果取参考时，D3 预先批准的是明确的依赖请求 ID；发出时再把该结果的实际 hash 和字节数写入本项回执。不能引用将来请求、观察 JSON 或其他批次未声明的输出。输入及提示词会复制到批次的内容寻址 `blobs/`；原始文件后来变化不影响这份冻结输入，归档被改动则拒绝发出或采用。

1. `hash-manifest MANIFEST.json` 得到规范化 manifest 摘要。
2. 在用户明确批准 D3 后，维护者记录 `APPROVAL.json`：`manifestHash / reference / reviewerAlias / atMs`。`reference` 指向该次用户答复或审阅记录。填写文件不是凭空授予权限，执行模型不能替用户批准。
3. `init EXISTING_PARENT INPUT_ROOT MANIFEST.json APPROVAL.json` 创建全新批次。`null` 允许归档未批准方案，但之后 `begin` 一定拒绝。初始化失败也保留目录，核对后另建批次，不能覆盖。
4. 请求模型与返回模型分别保存。返回没有报告型号、token 或实际费用时保留 `null`，不猜测、不填 0。

USD 生产批次每项费用预留必须大于 0。预留是 D3 批准的保守上界，不是价格预测或服务商账单保证；适配器若不能约束该上界，不能把本地检查称为服务商的硬消费限制，需先解决具体调用预算。

`tool-quota` 只允许 `builtin-image-gen` 的图片请求，不允许收费 API、另选模型或 VLM。它按 D3 明确批准的内置工具次数计量，费用预留、费用上限和累计美元值都为 `null`，不冒充“0 元”或免费；不读取 API key，也不切换到按美元计费的服务。工具意外报告正数美元费用时停止后续请求。用户应单独批准具体计量模式，不能由执行者拿次数批准替代 API 费用批准。

## 单次请求、停止与未知结果

`runSingle(batch, requestId, send)` 在调用 `send` **之前**完成：批准摘要、剩余次数 / 费用、输入与 brief / 布局、依赖回执检查；独占写锁下 append + fsync `issued`，带随机 ticket 和实际输入摘要，然后至多调用一次适配器。

成功、失败、未知都保留原费用预留；如服务商报告更高费用，按更高值计入并停止超额后的请求。不会把未知费用当免费，也不会因失败释放次数。适配器抛错变成 `unknown`，日志不保存可能带凭据的异常正文。后续请求全部停止，无自动重试。

服务商返回成功但视觉审查不通过时，用 `halt BATCH_DIR visual-review EVIDENCE_REF` 追加停止记录；同 D3 组的其他未发出账本也用 `operator-stop` 停止。原成功回执不改成伪造的接口失败，已用次数保留。停止记录不能隐式恢复；修订输入后需要明确批准的新清单和新生产目录。

进程退出、输出校验失败或回执保存失败时，已落盘的 `issued-unresolved` 留下并阻止下一次发出。同 ID 再次 `begin` 总是拒绝。对仍未终结的确切原请求，可以用原 ticket `finish` 补记真实回执；已经写为 failed / unknown 的结果不覆写，新调用需要新的明确授权。外部工具超时、取消等待都不能证明外部没有执行。

```text
begin BATCH_DIR REQUEST_ID
# 获得 ticket；维护者按冻结输入只调用一次明确获准的工具
finish BATCH_DIR REQUEST_ID TICKET RESULT.json OUTPUT_ROOT
status BATCH_DIR
```

CLI 不替维护者调用外部工具，也无法约束绕过它的手工请求。调用前必须使用 `begin`，不能在真实调用之后补一个“已批准”账本。`finish` 的成功回执包含 `outputPath` 与 `receipt`；后者只接受 reportedModel、providerRequestId、inputTokens / outputTokens / costMicros 和 evidenceRef。合法图片先检查 PNG 头和尺寸，完整解码由像素 QA 完成；这不是图像语义通过证明。原始工具输出另行保留，不因校验失败删除。

无人物透明图标若返回了不同画布，维护者可以在成功封套中明确声明 `canvasNormalization: contain-transparent-icon`。账本归档原始 PNG 字节，并记录实际宽高与偏差；不得把缩放结果冒充原始返回。输入仍限单边 8192、总计 8 Mi 像素，人物场景不能使用这个例外。尺寸不符的原图不能通过采用检查；后续必须单独记录标准化派生图，并针对派生 hash 重新审阅。这个本地尺寸修正不发出新的外部调用。

账本使用连续编号和 SHA-256 链，截断行或链摘要损坏即停止。独占锁遗留时不自动抢锁；先确认原进程和外部请求状态，保留证据再人工处理。哈希链检测意外损坏，不是防止有文件系统权限的操作者重写全部档案的签名系统。

## 对齐、局部合成与窗口预览

像素 job 的文件引用为 `path / sha256 / bytes`，先校验实际字节。CLI 还按 WB09 校验完整布局。受控处理每次写新目录，失败目录和旧输出均不覆盖。

- `compose`：layout、base、edited、mask、slotId、alignment，及可选 `featherPx`（`0–48` 整数，默认 `0`）。显式 scale 限 0.9–1.1，dx / dy 限 ±64 像素；不自动翻转或调整尺寸。启用 `featherPx > 0` 时仅在 `mask > 0` 内部执行余弦内羽化，遮罩外始终严格为 `0`，保证 `compositeOutside.changedPixels === 0` 不变条件。比较图差值热图采用明度单调递增的色弱友好色阶（深靛→蓝→琥珀→暖白）并附文字标注，不单独依赖红绿色相。
- `preflight-mask`：发 API 之前的离线硬门禁。核验 `mask` 严格落在 `slotId` 内、与全部 `protectedRegions` 零重叠、满足可选 `minProtectedMarginPx` 安全距离及可选 `forbiddenRectsPx` 禁改框（如花瓶本体、吧台折角），同时输出边缘亮度梯度提醒及色弱友好双图（`preflight-overlay.png` 与带像素坐标标尺的 `preflight-crop.png`）。任何违例返回非零退出码 `2` 并保留诊断图，阻断在 `begin` 之前（`0` 调用、`$0` 费用）。
- `review-pack`：将 `1–24` 项候选或局部裁切拼成高对比度汇总审图板（`review-pack.png`），自动标注原图尺寸与 `sha256[:10]`，透明图标可选叠加灰白棋盘格底纹，便于快速人审。
- `normalize-icon`：layout、image、width、height、paddingFraction（0–0.25）。完整保留原画布的长宽比，用 Lanczos contain 缩放并居中加透明留边；不裁切、不去背、不改透明阈值、不重画。输入必须有非空内容和真实透明像素。报告记录源尺寸、缩放尺寸、偏移、透明范围；可随批次 / 请求登记为派生图，目标尺寸必须等于原清单，且请求必须是无人物透明图标。
- 遮罩是同尺寸、无透明通道含义的灰度图：0 保留原图，255 用编辑图，中间值混合。与服务商的上传遮罩格式是两个合同，适配器必须明确转换，不能直接假定相同。
- 有效遮罩必须完全处于所选 detail slot 内，不能触及任何保护区；允许区取整向内、保护区取整向外。变换有效覆盖至少 80%，所有遮罩像素必须有有效来源。
- 保存 aligned、composite、comparison 和 target-review。比较图从左到右为原图、合成图、对齐图与原图的差异热图；局部审图页按遮罩包围框外扩 24 像素，展示原图、对齐后的服务输出、最终合成图，方便检查修改目标和接缝。原输出和对齐输出分别统计遮罩外差异；漂移统计阈值为单通道差 > 8；**最终合成的遮罩外所有 RGBA 字节须完全一致**。`targetDifference` 另记遮罩内 RGBA 差异，像素发生变化不等于语义目标实现，仍需查看实际图片。
- 透明像素的不可见 RGB 在插值中可能变化，差异报告仍保留这些差异；不能把它们解释为人物结构变化。合成外部字节保持验证不忽略 alpha 或透明 RGB。
- `previews`：layout 和 day / evening / night 的三个文件。对 book / mini / history 各出一张精确目标尺寸 PNG，并附九宫对照页；使用 contain，按 safeAnchorIds 检查裁切，保留透明留边。
- `preview`：layout、一个明确的 daypart 和现有 image，先对单张候选输出同样三个窗口尺寸及一行审图页，方便逐次生产后立即复查。报告列出 `availableDayparts` 与 `completeDaypartSet: false`；它不能代替三个时段齐全的 `previews` 验收，不填充或伪造缺少的时段。

```text
pixels INPUT_ROOT COMPOSE.json NEW_OUTPUT_DIR [BATCH_DIR REQUEST_ID]
pixels INPUT_ROOT PREFLIGHT_MASK.json NEW_OUTPUT_DIR
pixels INPUT_ROOT REVIEW_PACK.json NEW_OUTPUT_DIR
pixels INPUT_ROOT PREVIEW.json NEW_OUTPUT_DIR
pixels INPUT_ROOT PREVIEWS.json NEW_OUTPUT_DIR
```

## 自动化批跑与 VLM 初筛（WB10-R5）

- **串行 DAG 批跑器（[openai-batch-runner.mjs](../art/tools/openai-batch-runner.mjs)）**：面向已获 D3 批准初始化的 `BATCH_DIR`，按清单顺序自动串行执行 `preflight-mask 预检 → begin → 供应者单次调用 → finish → 自动 compose / normalize-icon 派生落账 → 生成 review-pack.png` 与汇总账单 `batch-run-summary.json`。
  - **双通道自动路由**：`currency: "USD"` 走 [openai-place-single.mjs](../art/tools/openai-place-single.mjs)（OpenAI Images API）；`currency: "tool-quota"` 且 `provider: "builtin-image-gen"` 自动路由至 [codex-place-single.mjs](../art/tools/codex-place-single.mjs)，使用本机 Codex CLI 订阅内置 `image_gen`（`--ignore-user-config --ignore-rules -s read-only --enable image_generation --disable memories`，并将全部 `-i` 参考图暂存到无逗号临时目录以规避 Codex CLI 参数逗号切分，按 `$CODEX_HOME/generated_images/<thread_id>/` 自动回收 PNG，`costMicros: null`）。
  - 始终遵守单次串行、`retry: never`、首错即停、不修改运行时资产；支持 `--dry-run` 零调用预检与预算核对；`--adapter` 仅允许用于 `mode: "fixture"` 离线单测，生产清单严格拒绝。
  - 若任一遮罩编辑项未通过 `preflight-mask`，批跑器在调用 `begin` 之前直接中止，不消耗任何调用次数或 API 费用。
- **VLM 视觉红旗初筛器（[openai-vlm-critic.mjs](../art/tools/openai-vlm-critic.mjs)）**：调用 OpenAI 多模态接口（严格 JSON schema，默认 `gpt-5.4`，支持 `character-board` / `detail-edit` / `transparent-icon` 三种模式及 `--dry-run`），输出 `severity`（`pass-to-human` / `warn` / `red-flag`）、结构化缺陷项与估算微美元花费，并在 `transparent-icon` 模式自动附带本机透明通道与裁边检查。
  - **严格顾问边界**：输出固定标注 `advisoryOnly: true`、`replacesHumanAdoption: false`、`candidateOnly: true`，不写入 `journal.jsonl` 的 `human-review` 或 `adoption`，不削弱现有 `director` 层级门槛，也不替代用户的 D4 拍板。

局部合成的可选批次参数会把实际 composite、recipe、report 的 hash 追加为派生记录。base、edited、mask 必须已在该批次获授权的归档中，edited 必须是该请求当前候选；base 和 mask 还必须分别等于该请求 `issued` 中唯一的 `edit-target` 和 `mask`，不能拿同批其他请求的已归档输入替换。这样 D4 审的是最终合成图，不会误用模型原输出的旧 hash。只做外部合成而不登记派生图，不能拿原候选的采用记录覆盖新文件。

## 观察与采用

模型观察必须来自独立登记的 observation 请求，返回 WB09 `SceneObservation`；观察的 imageHash、返回模型和 providerRequestId 必须匹配。只有观察，不接受 pass / adopt 字段。未知识别送人工；当前没有证明模型可靠识别人物朝向、丝带侧别或书本朝向。

`human-review` 只能由可信维护者入口转录真实人审，并写明确证据引用。D4 应逐项看：身份、成年比例、丝带侧别与形状、服装、手、书本朝向、透视、遮挡、光照、画风、可读文字，以及全部窗口裁切。几何夹具不证明这些人物识别能力。

动作图另按[动作与空间关系](art-spec.md#动作与空间关系)检查“物件朝向观众”的风险。不要只问书或桌子单独有没有畸形，要结合操作者和相机判断：阅读面是否朝向实际读书的角色，视线 / 翻页 / 支撑是否一致；家具各面的透视、接触和遮挡是否成立。过肩视角、向观众展示物件、家具独立旋转都是需要保留的合理情况。

观察沿用现有 `bookOrientation`（`toward-reader` 指正在读书的角色）、`hands`、`perspective` 和 `notes`，并在新人物清单中启用 `reviewPolicy.requireCharacterFidelityGates: true`，逐项记录：

- `faceProportionFidelity`：对照已采用近景表情差分核查脸颊饱满度、下颌弧度与五官间距（`matches-expression-sheet` / `narrowed-or-drifted` / `uncertain`）；
- `poseNaturalness`：核查重心偏置、肩颈角度与手部落点是否自然鲜活（`natural-lived-in`），出现双脚并拢正对镜头的对称立正姿态记为 `stiff-symmetric` 并拒绝采用；
- `surfaceRelation`：核查桌面、书架隔板与持物透视是否与同一房间相机自洽（`coherent-with-camera`），出现脱离场景透视强行翻向镜头的平面记为 `flattened-toward-viewer` 并拒绝采用。

逐项写出依据或不确定之处，不只给笼统的“物理正确”。相同视角的修改前后用相同标准复查；像素保护通过与动作方向修正成功分别记账。这里细化审图结构与准入关口，尚未把模型自动观察等同于人工定稿。

`check-adoption` 要求图片 / brief / layout hash 匹配、输入来源和字节仍完整、所选人审包含该图片最新一次人审且属于同一审阅者；不确定不能 adopt。审图规则固定在已批准请求里，不允许为了过审临时放宽。`record-adoption` 追加明确的 D4 决定与证据；**它仍不复制运行时文件**，采用接入由 WB12 完成。`fixture` 永远只是夹具，不能作为生产采用证据。

`export` 只把当前候选复制到明确的新文件路径，拒绝覆盖。导出、像素不变、模型观察通过、目录中有图，均不等于用户采用。

本工具处理维护者静态地点板。运行时 visit / event 事实、权限、隐私路由与预算仍由主进程和 IM02 / 后续 IM03 负责，不能拿此工具绕过它们。
