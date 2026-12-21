# 地点画面与场景描述合同

WB09 定义 `src/shared/world-scenes.ts` 和纯函数 `world-scene-facts.ts`。内置旧书店包（`lca.place.bookstore` `1.2.0`）与咖啡馆包（`lca.place.cafe` `1.2.0`）均已附带经校验的 `scene.json`（`PlaceSceneLayout`），由主进程在注册时核对 3 张时段主图与 9 张局部细节合成图的 SHA-256，并在出行观察到对应 `detail` 时按时段切换对应静态合成板。书店与咖啡馆的一页纸及采用说明分别见 [书店一页纸](research/world-bookstore-brief-20261110.md) / [书店 v2 说明](../art/prompts/2026-11-11-bookstore-v2/README.md) 与 [咖啡馆一页纸](research/world-cafe-brief-20261114.md) / [咖啡馆采用说明](../art/prompts/2026-11-14-cafe-cp01/README.md)。

## 布局与引用

`PlaceSceneLayout` 锁定 world/place/pack/version/layout 身份、有限镜头、画布、锚点、保护区和层次。图片复用既有内置素材 ID+SHA-256 或 IM02 `ArtifactRef`，没有 URL、绝对路径、可执行组件或脚本字段。

- 背景正好三个时段：day / evening / night；morning 沿用 day。夜景已烘焙光照，不再次叠夜色。
- 最多四个局部细节槽，每个变体引用地点的既有 detail template。槽位必须落在锚点内，不能碰到脸、丝带、服装和结构保护区。实际像素遮罩及合成检查属于 WB10。
- book / mini / history 各有裁切范围、输出尺寸和保留锚点。范围必须包含完整安全锚点，预览以 contain 保持比例；此合同不预先宣称现有 renderer 已采用这些裁切。
- 层次与遮挡只引用已声明锚点，不接受任意渲染代码。新包的实际资产和画面仍需 D4 人审。

## SceneBrief 与有效事实

`place-board` 只描述可复用的地点背景与模板变体，不允许携带出行、事件或个人材料。`visit-scene` 带确切 visit ID、已观察 detail/event occurrence IDs 和已取得的物品实例；固定 `depictsCharacter: false`，只能画她看到的景物与物件。两者均为 `worldEffect: none`。

主进程先取得可信地点/出行/物品快照及核验过的布局摘要，再调用 `validateSceneBrief`。函数核对世界、地点、包版本、背景时段、模板与锚点。未来 plannedEvent 不算已发生事件；物品必须属于本次出行、来自已发生且匹配物品类型的事件，并已取得。旧记录没有见闻字段时不能补造一份来通过检查。调用不得修改原事实。

这只是数据一致性检查，不能代替当前用户/角色/数据根、来源租约、隐私路由、生成预算或批准。布局摘要由可信调用方从实际布局计算，不能接受模型自行声称已验证。Brief 没有聊天、日记、记忆、任意 prompt 或其他原文字段；正式 prompt 由后续有限编译器生成。

## 两种缓存

`place-board` 缓存包含世界、地点、包/布局版本、布局摘要、背景/时段、排序后的槽位变体、素材集摘要和合成版本。它不承载个人事件，可以复用已采用的静态地点板。

`visit-scene` 缓存包装 IM02 的 `ArtifactCacheKey`，保留完整 owner/profile/dataRoot/world scope、provider/version/binding、生成输入与参数摘要及精确 visit ID，另加授权 brief 摘要和事件实例 ID。`sceneCacheKeyForBrief` 拒绝世界或 visit 不一致。相同名字、不同世界/出行/事件/批准输入不能当成同一张图。授权 brief 摘要与实际 provider 输入摘要分别保存：prompt 编译后文本与引用可能不同，不能把两者强行视为相等。

`SceneArtifact` 绑定实际 ArtifactRef、布局与 brief 摘要、缓存身份、图像格式和尺寸。格式检查不证明字节已读到、不证明来源当前有效，也不证明素材获采用；这些分别由 IM02 与制作/采用入口核验。

## 观察、判定与采用

`SceneObservation` 只记录可见人数、身份外观、成人比例、丝带在画面哪侧、朝向、书本方向、手、透视、光线及文字等观察，保留 image hash、观察者、请求 ID 和时间，不含通过或采用字段。

`assessSceneObservation` 按固定规则返回 reject / needs-human / eligible-for-human-adoption。人物身份、朝向和丝带即使被模型报告为符合，仍需要人工核查；旧探针没有证明朝向识别可靠。未知不能当作通过。最后一种状态也只是可以交给人决定，不会自动采用。

`SceneAdoption` 记录用户对确切 image/brief/layout hash 的采用或拒绝、审图 ID、网名和时间。它必须由可信采用入口根据明确用户决定写入；解析一份 JSON、目录里出现图片或模型给出好评都不产生权限。WB11 初版候选保留未采用状态；书店 v2 与咖啡馆 `CP-CAFE-01/02` 批次各自的全部 14 张资产均已按 D4 审图记录写入生产账本并接入运行时。

## 运行时场景小图与书页恢复（WB12 / IM03-I1 / IM03 / IM04）

- **阅读材料（WB12）**：D2 已选择“绑定合格真实材料后参与阅读”，见 [world-reading.md](world-reading.md)。
- **接口与开关（IM03-I1 / D5）**：[world-scenes.ts](../src/shared/world-scenes.ts) 提供 `WorldSceneLimitConfig`（`count` / `cost` / `unlimited`）、`WorldSceneImageTarget`、`WorldSceneSettingsView`、`WorldSceneVignetteView`、`WorldScenesView` 与 `WorldSceneCommand`（`world.scenes.configure` / `world.scenes.regenerate`）；`ModelSettingsView` 提供可选 `services.image` 与脱敏 `imageService`；`DiaryRead` 提供可选 `sceneVisitIds`。运行时场景小图默认关闭（`enabled: false`）；启用须同时选定已配置生图模型/供应者与每日上限（`SceneVignetteControls` 在模型设置修订未变时保留表单未保存修改，并要求可用目标就绪后才允许保存）。
- **SceneBrief 编译与生图适配（IM03）**：主进程从世界外出事实编译空景 `SceneBrief`（强制 `zero people`、`depictsCharacter: false`），不读取聊天原文、日记正文、私有文件、邮件或本机凭据；宿主通过 OpenAI / Flare 兼容 `/images/generations` 适配生成 PNG，剥离 PNG 元数据块，并由 `ensureExtensionCatalogIds` 持久化 `profileId` / `dataRootId` 以保证跨重启归属一致。
- **书页展示、日记联动与 `.lca-save` 恢复（IM04）**：日程页与只读日记页通过 `VisitSceneVignette` 消费主进程投影的场景小图，支持单次 `artifact.hide` / `artifact.show` 与活跃条目的 `world.scenes.regenerate`。`.lca-save` 将当前归属下的合格场景小图记录与 PNG 字节归档至 `world-scenes-history/`，并在恢复时通过只读历史视图标记 `historical: true` 与 `canRegenerate: false`（缺失字节时安全回退为静态已采用场景底图）；私有聊天原文、日记私文、服务密钥与上游元信息均不随该历史包外泄或回灌模型。

## 书签特写与展示限制

[第 05 批](research/world-book-05.md)收紧了上面 IM03 和 IM04 的运行时规则。书店桌上的环境细节继续跟随地点板。桃子实际带回的书签另用物品实例、获得事件和外观版本定位。生图默认关闭，日程和日记可在静态底图旁显示本地书签示意。

打开生图后，当前应用仅为可核验的书签请求桌面纹理。主进程提取逐行亮度，在保护区外合成，重新解码核对纸型、时段和每个像素后才入库。没有独立观察器的其他场景沿用静态底图。未经核验的旧小图不会自动恢复展示或随新存档导出。个人书页通过核验不会改变公共素材的采用记录。

[Atelier 画室的接入调研](research/lca-atelier-20261214.md)用同一枚书签说明如何保存结构稿、候选和历史版本。现有纹理入口不会保留画室的整幅构图，完整插画的预览和复核仍待接入。

## 从礼物架翻回旧页

[第 06 批](research/world-book-06.md)在礼物页为有来源画面的书签提供「看拿到那天」。上方按当前时段展示这件物品，下方展开当时的只读小图。旧画面继续引用原有外观版本和出行时段。折角只影响发生之后的当前视图，日程和日记保留取得时的样子。缺少可信外观、来源页或已隐藏的小图时，不补画旧页。

书页一次最多接收 64 次出行的小图。主进程先保留最近一次和有折痕的书签，再按已有书签来源和最近的其他出行补足。超出显示范围的条目留在日志中。
