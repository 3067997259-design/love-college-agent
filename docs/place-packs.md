# 地点内容包

世界泡将六个已有地点放在 `packs/builtin/`，由主进程注册。0A 的兼容与画面证据见 [0A 回执](research/world-bubble-0a-receipt-20261110.md)；0B 已接入访问决定、六处文字池、见闻和纪念品实例表达，并完成源码合成验收，见 [0B 回执](research/world-bubble-0b-receipt-20261110.md)；第三方可安装内容包（含版本缓存、`lca-media://content/<sha256>` 与缺包恢复）见 [可安装内容包合同](content-packs.md)；默认关闭的运行时场景小图见 [地点画面合同](world-scenes.md)。

WB09 定义了[地点画面与场景描述合同](world-scenes.md)，包括布局、事实引用、两种缓存和人工采用记录。旧书店包（`lca.place.bookstore` `1.2.0`）与咖啡馆包（`lca.place.cafe` `1.2.0`）均已完成全部 14 张候选资产的 D4 人审采用并接入运行时（含三时段主图、`scene.json` 局部细节变体、`animations.json` 有限动画与两件透明 PNG 纪念品图标），归档分别见 [书店 v2 说明](../art/prompts/2026-11-11-bookstore-v2/README.md) 与 [咖啡馆制作与采用说明](../art/prompts/2026-11-14-cafe-cp01/README.md)；WB12 已为旧书店薄旧书实例启用 `reading: bind-local-text`，规则见 [书本实例与真实阅读材料](world-reading.md)。

## 文件与清单

一个内置地点包是一个目录，例如 [海岸包](../packs/builtin/lca.place.coast/manifest.json)：

```text
packs/builtin/lca.place.coast/
  manifest.json
  place.json
  assets.json
```

```json
{
  "lca": 2,
  "id": "lca.place.coast",
  "version": "1.1.0",
  "uses": ["world"],
  "content": { "places": ["place.json"], "assets": "assets.json" }
}
```

- `id` 必须与目录名相同，满足 `[a-z][a-z0-9.-]{0,63}`。版本为三个数字段，例如 `1.0.0`。
- 0A 只接受上述严格字段；`entry`、`dsh`、`service` 或其他未定义字段均拒绝。它不是现有 v1 本地代码插件或 DSH bundle 的导入格式。
- `content.places` 是 1–32 个不同的 JSON 相对路径，`content.assets` 是一个 JSON 相对路径。路径最多 160 字符，不能含反斜线、冒号、控制字符、空段、`.` / `..` 段或以 `/` 开头。
- 读取完整包清单，包括隐藏目录内的文件；拒绝任何 `.js` / `.cjs` / `.mjs`（不分大小写）和其他非 JSON 文件。包内数据不会被作为模块执行。

## 地点与纪念品

```json
{
  "id": "lca.place.coast",
  "name": { "zh": "海岸" },
  "note": { "zh": "去海边走走" },
  "walk": true,
  "art": { "day": "coast-day", "evening": "coast-evening", "night": "coast-night" },
  "souvenirs": [
    { "id": "lca.place.coast.shell", "name": { "zh": "贝壳" }, "sketch": "shell" }
  ]
}
```

地点 ID 只能使用小写字母开头的字母、数字、点和连字符，最多 192 字符；它必须等于包 ID 或以 `包ID.` 开头。`room` 保留给房间，不是包内地点，旧简称也不能用作新定义。纪念品 ID 最多 256 字符，必须以 `地点ID.` 开头并有非空后缀；同一包与注册表均拒绝重复编号。

`name.zh` 是 1–120 字符的单行名称，`note.zh` 是 1–1000 字符的纸条。`walk` 标记自动散步候选；0A 只有秋千和海岸，0B 的六处均为 true。选择使用规范 ID 倒序的稳定序列；0A 二选一基线作为历史测试保留，新六处的选择属于明确的行为扩展。

`art` 可省略；有外景时必须给齐 day/evening/night 三个素材 ID。morning 使用 day。上例是兼容的最小地点结构；`souvenirs` 是已有线稿映射，可以为空，最多 64 项。0B 使用下面的内容池决定见闻和物品，声明有纪念品并不表示已取得。

`sketch` 只选择 LCA 已有的固定线稿：`cup`、`paper-bridge`、`leaf`、`shell`、`quill`，没有脚本、表达式或任意 SVG 入口；纪念品可另由 `art` 绑定包内声明的栅格图标（如旧书店的纸书签与薄旧书透明 PNG），缺图时回退到 `sketch` 线稿。

地点可选 `content` 为 schemaVersion 1，含 details、events、souvenirs。细节/事件有 id、text.zh、1–100 整数 weight 和 0–30 cooldownVisits；事件另有 detailIds、dayparts、souvenirId（可为 null）；物品模板有 id、name.zh、appearances（1–16 条 zh 文本）。细节最多 32 条，事件/物品模板各最多 64 条；所有引用和地点命名空间必须合法，不支持表达式。海岸、秋千、天台、便利店各有三条细节、四条事件和一个物品模板；旧书店（`1.2.0`）与咖啡馆（`1.2.0`）均含三条细节、五条事件和两个物品模板（旧书店为纸书签与薄旧书；咖啡馆为纸杯垫与纸杯套）。

访问只在出发时选择内容，未来事件达到阈值才转为事实；返回后才把事件对应物品加入持有列表。无物品事件和提前返回都不会凭空取得物品。旧记录不补故事；新实例冻结名称、外观、来历、事件 ID 和包版本。规则及数据合同详见 [0B 事实说明](research/world-bubble-0b-facts-20261110.md)。

## 素材

`assets.json` 的顶层是 `{ "assets": [...] }`，最多 256 项。以下是海岸白天的实际条目：

```json
{
  "id": "coast-day",
  "builtin": "coast-day",
  "sha256": "0571c4585c5bef3f225994911cab3138e0c8f0e9bf0a50627eeab70ab0eec85a",
  "focus": "48% 58%",
  "align": "xMidYMid",
  "lighting": "ambient"
}
```

素材 ID 最多 64 字符，规则同包 ID；`builtin` 引用已经打包的外景 key，SHA-256 必须与 [外景素材 manifest](../src/renderer/src/assets/character/taozi/away/manifest.json) 一致。内置包还可在 `assets.json` 的可选 `souvenirs` 数组中声明透明纪念品图标，其文件、尺寸与 SHA-256 必须与 [纪念品素材 manifest](../src/renderer/src/assets/character/taozi/souvenirs/manifest.json) 一致；若包目录同时附带 `scene.json`（符合 `PlaceSceneLayout`），主进程会在注册时核对背景与局部细节变体的素材哈希，并在出行已观察到对应 `detail` 时优先选用该时段的局部细节合成图。单测会读取实际 PNG 验证全部字节哈希。

`focus` 是两个 0–100 的百分数；`align` 为 `xMinYMid`、`xMidYMid` 或 `xMaxYMid`；`lighting` 为 `ambient` 或 `baked-night`。秋千、海岸、旧书店与咖啡馆的夜景都使用 `baked-night`，不重复叠加时段调色。

只有随应用编译的内置包可以使用 `builtin`。第三方安装包在同一 v2 清单下使用 `file` 资源引用、`name` / `description` / `hostApi` / `dependencies` / `retention` 可选扩展字段及 `lca-media://content/<sha256>` 受控投影，主进程安装器、版本缓存、按 hash 供图与 `PluginCenter` 接入已于 `PK02` 交付，详见 [可安装内容包合同](content-packs.md)。地点引用的素材必须存在于同包 assets 中。

## 注册与进程边界

`src/main/world/builtin.ts` 以 Vite raw glob 将全部内置 JSON 打进主进程。每包完整校验后才原子加入注册表；重复包、地点或纪念品不会造成半包注册。开发/未打包运行及测试失败即报错；正式安装包跳过失败包，只记录包 ID 和固定错误码，其余包继续注册。

主进程拥有注册表。当前只有 `worldId: local`；对其他 worldId 的查询不回退到本地同名地点。现有六包为海岸、秋千、旧书店、咖啡馆、天台、便利店；增加仅文字的内置地点可只增加 JSON 包，不修改 TypeScript 联合类型、命令枚举或工具定义代码。本阶段不实际增加第七处正式地点，扩展能力用测试包验证。

renderer 的 `snapshot.world` 只含地点 ID、世界、名称、纸条、纪念品 ID/名称/线稿与 hasArt。`companion.awayArt` 是主进程在地点、世界和时段更新后算出的 `{ key, focus, align, lighting }` 或 null。renderer 只按 key 找已打包图片，不读包路径、文件哈希或执行内容。

缺失地点显示“别处”、空外景和通用纸条；未知物品数据保留。新实例优先显示记录中冻结的名称、外观和来历；没有实例资料的旧物才从注册表取名，仍未知时使用通用名称。窗台只画已有线稿，不将纸书签等文字物品误画成其他物品；它们仍列在礼物架。礼物制作仍有自己的名称与生成流程。

`life_outing` 的 propose 返回接受、婉拒或改期的决定，accepted 也仅代表计划；改期需要届时重新邀请。模型引用和工具回执只给实际 details/events 及已取得实例，不给未来 plannedEvent、选择种子或冷却历史。日程页显示邀请解释和已发生见闻，窗台纸条与礼物架显示同一实例资料。日记和记忆仍只消费既有允许来源，不能从整个生活存储补造成功输入。

## 日志与旧名

出行与取得物品的规范记录都含：

```json
{
  "worldId": "local",
  "authority": "local-rule",
  "source": { "kind": "pack", "packId": "lca.place.coast", "packVersion": "1.0.0" }
}
```

authority 合同预留 `local-rule`、`external-observation`、`work-receipt`、`presentation` 四类；当前出行由 local-rule 产生。预留其他值不表示已经有远端世界、实际工作回执或表现层事实写入能力。模型事实保留 `fictional: true`，并明确计划物品与实际取得物品的区别。

唯一旧名表在 `src/shared/world.ts`：

| 旧名 | 规范编号 |
| --- | --- |
| coast、shore | lca.place.coast |
| swing | lca.place.swing |
| bookstore | lca.place.bookstore |
| cafe | lca.place.cafe |
| rooftop | lca.place.rooftop |
| store | lca.place.store |
| shell | lca.place.coast.shell |
| leaf | lca.place.swing.leaf |

日志读取只检查格式，不查询注册表。旧行原字节保留；生活服务加载时规范化当前投影，旧已知地点补 `local` / `local-rule` / 对应内置包 `0.0.0`，已有来源字段原样保留。未知旧地点又缺来源时使用 `lca.legacy-unknown@0.0.0`，不猜包归属。以后保存只追加规范新行。

命令与工具接受已注册规范编号及旧名；未知地点的新提议返回 invalid-command。历史中的未知地点仍能加载。包缺失不删除出行、物品、照片或存档；新版本新增的日志字段不保证旧二进制可读取。

## 地点动画清单与静态回退

- **可选清单入口**：地点包可在 `manifest.json` 的 `content.animations` 字段指向可选的 `animations.json`（目前 `lca.place.bookstore`、`lca.place.swing`、`lca.place.coast` 与 `lca.place.cafe` 已启用），同时可在 `assets.json` 中声明 `animationLayers`（相对 `away/layers/` 解析的分层图像或透明 WebM），并继续以现有静态资产作为默认底图。
- **静态回退契约**：每个动画定义必须绑定已存在的 `staticFallbackAssetId`。当用户开启系统减弱动态、窗口隐藏/进入 `static-fallback` 遮挡策略、系统熄灯（主动中止外出并回房），或运行期任一动画层文件缺失/解码失败时，主界面立即释放对应 `<canvas>` / `<video>` 并回退到静态底图或仅保留已就绪的外景层，确保包内文本、角色交互与背景底图始终可用。

## 开发验证

```text
node scripts/generate-world-preview.mjs
pnpm typecheck
pnpm lint
pnpm test
pnpm test:electron
pnpm probe:life
pnpm probe:journal
pnpm probe:backup
node scripts/smoke-world-0a.mjs
node scripts/smoke-world-0b.mjs
pnpm test:world-wb12
pnpm test:world-animations
pnpm test:world-an04
pnpm test:world-pk02
pnpm test:world-cp-cafe
```

浏览器演示使用从主进程生成的 `dev/world-preview.ts`，单测核对它与当前注册表一致；更新包后需重新生成。截图脚本 `scripts/capture-world-0a.mjs <输出目录> [旧截图目录]` 验证海岸、秋千夜景、窗台、未知内容、迷你窗与动态切换。`pnpm test:world-animations` 与 `pnpm test:world-an04` 分别覆盖动画契约/播放单测与 Electron 生产包分层合成、缺失层降级及静态回退。所有上述验收使用隔离合成数据，不构成实际安装升级或真实服务验收。
