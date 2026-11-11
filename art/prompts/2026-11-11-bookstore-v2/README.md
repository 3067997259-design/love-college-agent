# 书店地点底图 v2（Argon / Gemini 级结构化提示词模板）

状态：**离线准备模板，已通过 `compile-prompt` 与 `audit-prompt` 静态检查；未发出任何外部生图请求，未声明新的 D3 授权。**

## 针对 WB11 两项核心质量缺陷的修正

1. **解决全身立绘脸型偏窄、脱离已采用表情差分的问题**：
   - 不再把整张带排字与色卡的 `4115×3571` `design-sheet-v2.webp` 单独喂给 `gpt-image`。
   - 改为三锚点参考分工：
     - `Image 1`：从 `design-sheet-v2` 裁出的无文字外出服与多角度头像拼图（锁定披肩、裙长、鞋袜与左侧深藏青丝带结构）；
     - `Image 2`：已采用的近景平静表情原图 `src/renderer/src/assets/character/taozi/approved/facing-user_calm.png`（锁定柔和圆润的脸颊—下颌弧线、眼距与偏灰琥珀瞳色 `#9C8C83`）；
     - `Image 3`：已采用的外景图 `src/renderer/src/assets/character/taozi/away/coast-day.png`（锁定彩色细线稿、淡彩纸面感与单层薰衣草阴影，不借海岸构图）。
2. **解决站姿僵硬、照搬设定图立正军姿的问题**：
   - 去掉原提示词中诱发模型照搬三视图的 `faces mostly forward` + `hands rest naturally, empty` 以及裸写的 `x=0.47..0.69` 浮点框。
   - 明确声明不照搬参考图的三视图立正 A-pose，改用自然重心偏置（contrapposto）：躯干呈微侧的前四分之三角度，重心落在右腿、左膝微松微前探，左手轻搭身侧木书架隔板边缘、右手自然轻触裙褶，头部朝窗光微倾，同时不暗示已购书或正在读某本书。

## 本地校验命令（零外部调用）

```powershell
node art/tools/place-workflow.mjs audit-prompt art/prompts/2026-11-11-bookstore-v2/board-day.txt character-board
```
