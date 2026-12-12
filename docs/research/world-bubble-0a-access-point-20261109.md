# 世界泡 0A：世界接入点（执行计划）

状态：执行计划，初版 2026-11-09；0A 工程实现、合成验收与执行模型自审已于 2026-11-10 完成，详见[阶段回执](world-bubble-0a-receipt-20261110.md)。独立协调者/用户审阅另记，尚未发布。总体安排见[世界泡总计划](world-bubble-master-plan-20261109.md)。

分批执行见[完整 /goal 路径](world-bubble-goal-execution-path-20261109.md)：WB01–WB05 分别对应本文第 5 节的五个提交，每个 goal 只完成一批。具体施工和验收要求仍以本文为准；该路径补充单批回执、交接及后续阶段的排程。

## 0. 给执行者

- 先读 [AGENTS.md](../../AGENTS.md)。这一阶段需要的决定都写在本计划里。[扩展总图](extension-map-20261109.md)和 [Place Pack 讨论稿](world-image-workflow-proposal-20261109.md)只是来由，读不读都不影响执行。
- 从 `codex/world-places` 当前提交开新分支 `codex/world-0a`，在单独的 worktree 里做，放在 `D:\lca-workspace\` 下。不要在主检出 `D:\love, college&agent` 里切分支：那里有别的会话没提交的文件，路径里的逗号和 `&` 也会让部分脚本出错。新 worktree 先跑 `pnpm install --frozen-lockfile`、`pnpm setup:electron`、`pnpm rebuild:native`。
- 提交只包含本计划涉及的路径，不用 `git add -A`，不推送，不改别的分支。
- 不读 `secrets/`，不调用真实模型，不做付费调用，不读用户的日用数据目录。测试只用夹具和临时目录。
- 计划没写到、又必须决定的地方，选改动最小、最容易回退的做法，写进回执第 3 项。不要扩大范围。
- 做完写回执（第 9 节）。

## 1. 目标

地点从代码里的枚举变成内容包里注册的数据。出行和带回来的东西，每条都写明属于哪个世界、来自哪个包、谁说了算。

用户看到的行为和画面一点不变。

完成后：

1. 新增一个地点只需要加一个内容包，不用改 TypeScript 联合类型、zod 枚举、工具的 JSON schema 或图片对照表。
2. 旧日志原样可读，包括写着 `coast`、`shell` 的行。
3. 日志里出现一个没有注册的地点（以后卸掉了包），应用照常启动，书页不报错。
4. 第 4.9 节列出的“不变的东西”全部成立。

## 2. 不做

- 不加新地点、新美术、新事件或新纪念品。散步仍只去海岸和秋千，每天选哪处的结果不变。
- 不做第三方包安装、插件页入口和指纹批准。
- 不做 DSH 桥上的世界接入点，不接花语乡或任何远端世界。
- 不生成图片，不接图片供应者。
- 不改番茄、新手引导、日记、记忆和礼物的行为。

## 3. 现状（2026-11-09 核对）

写死地点和物品的地方：

| 位置 | 现在的写法 |
| --- | --- |
| `src/shared/state.ts` | `OutingPlace` 联合类型和 `OUTING_PLACES`。`LifeView.locationId` 是 `'room' \| OutingPlace`。`OutingView.item` 是 `'shell' \| 'leaf' \| null`。物品的 `place` 是 `OutingPlace`，`kind` 是 `'shell' \| 'leaf'` |
| `src/main/life/schema.ts` | 地点、`locationId`、物品种类都是 zod 枚举 |
| `src/main/journal/schema.ts` | `life/state` 行用 `lifeSchema` 校验 |
| `src/main/journal/file.ts` | 启动时逐行解析整本日志，任何一行不合格都会让加载失败 |
| `src/main/life/service.ts` | `makeOuting` 没指定地点时按摘要选：`parseInt(digest.slice(0, 2), 16) % 2` 为 1 选海岸，为 0 选秋千。海岸带贝壳，秋千带叶子，其余地点不带东西。每次保存都追加一整份 `life/state` 快照 |
| `src/main/life/tools.ts` | 她的 `life_outing` 工具，zod 枚举和 JSON schema 枚举各写了一遍六个地点 |
| `src/main/bridge/controller.ts` | `life.propose` 命令的地点枚举 |
| `src/main/life/reference.ts` | 给模型的出行事实只有 `place`，物品只有 `kind` |
| `src/main/validation/life.ts` | 生活探针用 `place: 'coast'` |
| `src/renderer/src/book/life/awayArt.ts` | 六张外景的对照表，只认 `coast` 和 `swing` |
| `src/renderer/src/book/LeftPage.tsx`、`book/life/AwayScene.tsx` | 调 `resolveAwayArt`，纸条文字按地点查 `copy.note.went` |
| `src/renderer/src/companion/MiniCompanion.tsx` | 迷你窗，调 `resolveAwayArt`，用 `locationLabel` 拼“她去……了” |
| `src/renderer/src/book/life/SillItems.tsx`、`book/life/objects.tsx` | 窗台按 `kind` 画线稿。`ObjectSketch` 的种类和礼物共用（`GiftObjectId`） |
| `src/renderer/src/book/labels.ts` | `LOCATION_LABEL`，含旧别名 `shore` |
| `src/renderer/src/tools/LifeControls.tsx`、`book/sheets/ScheduleSheet.tsx` | 各自一份地点名 |
| `src/renderer/src/voice/book.zh.json` | `places`、`note.went`（六个地点的纸条）、`objects.shell`、`objects.leaf` |
| `src/renderer/src/dev/scenarios.ts`、`dev/fake-bridge.ts` | 开发场景里的 `coast`、`shell` |

外景图在 `src/renderer/src/assets/character/taozi/away/`，共六张 PNG，来源和哈希在同目录的 `manifest.json`。

相关测试：`tests/unit/` 下的 `away-art`、`life`、`life-tools`、`life-reference`、`journal`、`room-projection`。

动手前用 grep 再查一遍 `OutingPlace`、`OUTING_PLACES`、`resolveAwayArt`、`awaySceneSrc`、`locationLabel`、`copy.places`、`note.went`、`'shell'`、`'leaf'`，把找到的调用方列进回执。表里漏掉的也要改。

## 4. 设计（已定）

### 4.1 编号

- 世界编号 `worldId`：LCA 自己的世界固定为 `local`。远端世界以后各用自己的编号，这一阶段只出现 `local`。
- 包编号：沿用 v1 插件的规则 `^[a-z][a-z0-9.-]{0,63}$`。
- 内置六个包，一个地点一个包：`lca.place.coast`、`lca.place.swing`、`lca.place.bookstore`、`lca.place.cafe`、`lca.place.rooftop`、`lca.place.store`。
- 地点编号：等于包编号，或者以“包编号.”开头（一个包里有几个地点时）。内置地点的编号就是包编号。
- 纪念品编号：以“地点编号.”开头。内置只有 `lca.place.coast.shell` 和 `lca.place.swing.leaf`。
- 地点的全局身份是 `(worldId, placeId)`。本地咖啡馆和以后花语乡的咖啡馆是两个地方。
- 旧名对照只放在一处，别的地方引用它：
  - 地点：`coast`、`swing`、`bookstore`、`cafe`、`rooftop`、`store` 分别对应 `lca.place.` 加同名。renderer 里的旧别名 `shore` 也对应海岸。
  - 物品：`shell` 对应 `lca.place.coast.shell`，`leaf` 对应 `lca.place.swing.leaf`。
  - 对照表只用来读旧记录、接受旧输入，不用来生成新数据。

### 4.2 谁说了算

`authority` 固定四个值，类型里四个都要有：

| 值 | 含义 | 这一阶段 |
| --- | --- | --- |
| `local-rule` | 本地规则确认的虚构事件 | 现有出行和带回物都是这一种 |
| `external-observation` | 外部服务的观察，如以后的花语乡、Student Hub | 只定义 |
| `work-receipt` | 真实工作的回执 | 只定义 |
| `presentation` | 只用于表现的画面，不能当事实引用 | 只定义 |

每条出行和物品都带 `worldId`、`authority`、`source` 三个字段。`source` 这一阶段只有一种：`{ kind: 'pack', packId, packVersion }`，记下写入时这个地点由哪个包的哪个版本定义。

### 4.3 包清单

```json
{
  "lca": 2,
  "id": "lca.place.coast",
  "version": "1.0.0",
  "uses": ["world"],
  "content": { "places": ["place.json"], "assets": "assets.json" }
}
```

- `lca` 必须是 2。`version` 是 `x.y.z`。`uses` 这一阶段只接受 `["world"]`。
- 只允许 `content`。出现 `dsh`、`service`、`entry` 字段，或任何 `.js`、`.cjs`、`.mjs` 文件，整包拒绝。
- 路径沿用 v1 插件 `relativeFile` 的规则（`src/main/plugins/manifest.ts`）：不许反斜杠、开头的 `/`、冒号、`..`、`.` 和空段。
- 内置包放在仓库根目录 `packs/builtin/<包编号>/`，和以后可安装的包同一个形状。主进程构建时用 `import.meta.glob` 把这些 JSON 收进来（electron-vite 6 支持），交给和以后安装包相同的解析函数。地点数据不写成 TypeScript 对象。

### 4.4 地点数据和素材

`place.json`：

```json
{
  "id": "lca.place.coast",
  "name": { "zh": "海岸" },
  "note": { "zh": "去海边走走" },
  "walk": true,
  "art": { "day": "coast-day", "evening": "coast-evening", "night": "coast-night" },
  "souvenirs": [{ "id": "lca.place.coast.shell", "name": { "zh": "贝壳" }, "sketch": "shell" }]
}
```

- `name`：取现在 `labels.ts` 的叫法（海岸、秋千、旧书店、咖啡馆、天台、便利店）。
- `note`：她出门留的纸条，原样搬 `book.zh.json` 里 `note.went` 对应地点的那句。
- `walk`：散步时可以选这里。内置只有海岸和秋千是 `true`。
- `art`：三个时段各对应 `assets.json` 里的一个素材编号。没有外景的地点不写 `art`，书页照旧显示空房间加纸条。
- `souvenirs`：这里可以带回的东西。`sketch` 必须是 LCA 已有的线稿种类（`ObjectSketch` 认得的值）。内置只用 `shell` 和 `leaf`。
- 文字字段都按语言分开，这一阶段只有 `zh`。

`assets.json`：

```json
{
  "assets": [
    { "id": "coast-day", "builtin": "coast-day", "sha256": "…", "focus": "48% 58%", "align": "xMidYMid", "lighting": "ambient" }
  ]
}
```

- 内置包的图不移动，仍在 `src/renderer/src/assets/character/taozi/away/`。`builtin` 是 renderer 现有取图函数用的名字。只有 `packs/builtin/` 下的包可以用 `builtin`。
- `sha256` 和 `away/manifest.json` 里的一致，单测核对。
- `focus`、`align`、`lighting` 原样搬 `awayArt.ts` 的表。
- 以后安装的包用 `file` 字段指向包里的文件，按哈希经 `lca-media` 提供。这一阶段只在 schema 里留 `file`，解析器遇到 `file` 时拒绝并说明“暂不支持”。

### 4.5 注册表

- 放在主进程新目录（建议 `src/main/world/`）。负责解析、校验、注册，提供这些查询：全部地点、按编号取地点（也接受旧名）、可以散步的地点、按编号取纪念品、某地点某时段的外景。
- 以下情况拒绝注册：
  - 清单或地点数据不合 schema。
  - 地点编号不在包的命名空间里。
  - 两个包声明同一个地点编号，后来的被拒。
  - `art` 引用了不存在的素材。
  - 纪念品编号不以地点编号开头。
- 内置包校验失败：开发模式和测试里直接报错，正式运行时跳过这个包、写日志，其余照常。
- 注册表只在主进程。renderer 只从快照拿投影。

### 4.6 记录与旧日志

`lifeSchema` 必须同时接受旧行和新行：

- 地点字段接受旧名，或任何格式合法的地点编号。schema 里不查是否已注册。否则卸掉一个包，整本日志就读不出来，应用无法启动。
- `worldId`、`authority`、`source` 在旧行上允许缺省。
- 出行带回的东西和物品种类，旧行是 `shell`、`leaf`，新行写纪念品编号。字段名可以改（比如 `souvenirId`），旧字段名照样能读。用哪种写进回执。
- `locationId` 仍保留 `room`。

读入时规范化：

- 旧名换成新编号。
- 缺的字段补上：`worldId: 'local'`，`authority: 'local-rule'`，`source: { kind: 'pack', packId: <对应的内置包>, packVersion: '0.0.0' }`。`0.0.0` 表示早于包格式的旧记录。
- 新保存的 `life/state` 一律写新编号和新字段。旧行不改写，日志只追加。
- 出行和物品的 `id` 规则不变（`outing:` 加摘要，`item:` 加出行编号）。改名不能造成同一天出现两次出行。

### 4.7 生活服务

- 没指定地点时，从可以散步的地点里选。顺序和取模要让每一天选出的地点和现在一模一样。单测拿旧算法和新算法对比连续 1000 天。
- 带回的东西：取这个地点的第一个纪念品，没有就是 null。结果和现在一样：海岸是贝壳，秋千是叶子，其余不带。
- `life.propose`：接受已注册的地点编号和旧名，统一换成新编号。没注册的地点返回 `invalid-command`。命令 schema（`bridge/controller.ts`）只校验格式，是否注册在生活服务里查。
- 散步窗口、离线补算、返回、提前结束的时间规则全部不变。

### 4.8 她的工具、模型看到的事实、快照和书页

她的工具：

- `life_outing` 的 `place` 枚举从注册表生成。说明里写出编号和中文名，例如 `lca.place.coast（海岸）`。校验时也接受旧名。
- 注册表只随应用版本变化，所以工具定义每个版本最多变一次。DSH 的提示缓存会因此失效一次，这在预期之内。

模型看到的事实（`reference.ts`）：

- 出行加 `placeName`、`worldId`、`authority`。物品加 `name`。
- 保留 `fictional: true` 和现有的说明文字。
- 不把包的文件路径、哈希交给模型。

快照：

- 新增 `world`：已注册地点的安全投影，包括编号、世界、名字、纸条、纪念品（编号、名字、线稿种类）、有没有外景。不含文件路径。
- `companion` 新增当前外景：主进程按当前地点和时段从注册表算出 `{ key, focus, align, lighting }`，没有外景时是 `null`。renderer 不再自己写地点到图片的对照。

书页：

- `LeftPage`、`AwayScene`、迷你窗、窗台、日程页、开发工具里的地点选择、`locationLabel`，都改读快照里的 `world` 和外景字段。
- 未注册的地点：名字显示“别处”，不显示外景，纸条用 `note.wentOther`。认不出的纪念品不画在窗台上，数据保留。不能报错或白屏。
- `book.zh.json` 里六个地点的名字、纸条，以及 `objects.shell`、`objects.leaf` 这两种带回物的叫法，搬进内置包。`objects` 里礼物的叫法不动。界面通用文字（`note.wentOther`、`note.back`、`note.title` 等）留在 `book.zh.json`。
- `data-art` 等测试钩子的值保持原样（`coast-day` 等），现有截图和测试的期望不用改。

### 4.9 不变的东西

审阅时逐条核对：

1. 同一天散步去的地点和以前一样。
2. 六张外景在三个时段的取图、取景焦点、夜间光照和以前一样。
3. 窗台上贝壳和叶子的画法、位置、点开后的纸条和以前一样。
4. 用旧日志启动，书页、迷你窗和她的事实里，地点名和以前一样。
5. 她的工具用旧名调用照样成功。
6. 历史照片照常选出出行照片。房间投影里的 `catalog.json` 照常生成（会多出新字段）。
7. 私人存档导出再恢复后，出行和物品都在。

## 5. 提交顺序

1. `接口：世界接入点的地点、包清单与生活记录类型`：`src/shared/` 里的新类型和 `authority` 常量，包清单与地点数据的 schema。不接任何消费方。
2. `世界：内置地点包与注册表`：`packs/builtin/` 六个包，解析和注册，单测。
3. `生活：出行与物品改用注册的地点，兼容旧日志`：`life/schema.ts`、`life/service.ts`、`life/tools.ts`、`life/reference.ts`、`bridge/controller.ts` 的命令、`validation/life.ts`，单测。
4. `书页：外景、窗台和地点名改读快照里的世界投影`：renderer、`book.zh.json`、开发场景，单测。
5. `文档：地点包格式与世界接入点 0A 回执`：
   - 新文档 `docs/place-packs.md`，写包清单、地点数据、素材、编号规则和旧名对照，按实际实现写。
   - 在 `docs/README.md` 导航表和 `docs/plugins.md` 里各加一个入口。
   - 更新 `docs/tech-design.md` 里“生活事实由代码定”那一段（2026-11-09 时在第 137 行附近）。
   - 回执。

## 6. 测试

新增单测：

- 旧日志夹具：放在 `tests/fixtures/`，按现在的 schema 手写几行 `life/state`，覆盖 `coast`、`swing`、`bookstore`、`shell`、`leaf`，以及出门中、提前结束、离线补算三种出行。验证能加载、规范化后的编号和字段正确、再保存写的是新编号，而且整本日志重新读一遍仍然全部通过。
- 未注册地点：夹具里有一行地点是 `acme.place.pier`。验证能加载，快照里名字是“别处”、外景为空，她的工具不能提议去那里。
- 注册表：六个内置包注册成功。分别拒绝带 `entry`、带 `.cjs` 文件、路径含 `..`、地点编号不在命名空间里、两个包同一地点、`art` 指向不存在的素材、`file` 字段。
- 散步选址：新旧算法连续 1000 天结果相同。
- 工具：枚举等于注册表里的编号。旧名能调用成功，未注册的编号被拒。
- 外景：主进程算出的外景描述，六个地点乘三个时段，和旧 `resolveAwayArt` 的结果逐项相同。
- 素材：内置包 `assets.json` 的哈希和 `away/manifest.json` 一致。

要跑的检查：

- `pnpm typecheck`、`pnpm lint`、`pnpm test`。
- `pnpm test:electron`。
- `pnpm probe:life`、`pnpm probe:journal`、`pnpm probe:backup`。这三个只用临时数据目录，不连真实服务。

截图：能开窗口的话，用开发场景在改动前后各截一组：海岸白天、秋千夜里、窗台上一枚贝壳和一片叶子。存进 `test-results/`（不提交），回执里写路径。开不了窗口就在回执里说明，由协调者补看。

## 7. 风险

| 风险 | 后果 | 对策 |
| --- | --- | --- |
| schema 收紧，旧行读不出来 | 应用启动失败 | 旧日志夹具测试，第 4.6 节的规则 |
| 地点在 schema 里查注册 | 卸包后启动失败 | schema 只查格式 |
| 工具定义变化 | DSH 提示缓存失效一次 | 预期内，回执里注明 |
| 主进程构建不支持 `import.meta.glob` | 内置包读不进来 | 改成显式 import，写进回执 |
| 漏改某个调用方 | 某处还显示英文编号 | 第 3 节的 grep 清单 |

## 8. 交付物

- 分支 `codex/world-0a` 上第 5 节的五个提交。
- `packs/builtin/` 六个内置包。
- `docs/place-packs.md`。
- 回执。

## 9. 回执

文件：`docs/research/world-bubble-0a-receipt-<完成日期>.md`。内容：

1. 提交列表：哈希和标题。
2. 证据：第 1 节“完成后”四条和第 4.9 节七条，每条写怎么验证的，包括命令、结果数字、测试名或截图路径。
3. 偏离计划和自己做的决定，每条一句理由。
4. 没做完的事和发现的问题。
5. 第 3 节 grep 找到的调用方清单。
6. 末尾留一节空的“审阅”，由协调者填写。
