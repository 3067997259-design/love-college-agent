# 书店地点底图 v2（Argon / Gemini 级结构化提示词与第一关实测配方）

状态：**第一关 `board-day` 已按用户 D3 授权在 `art/retouch/2026-11-11-bookstore-v2-gate1/` 完成首张实测出图与账本归档（`1 / 18` 次，`$0.0715`）；候选图暂存本地维护目录等待主创微调拍板，尚未采用入运行时目录。**

## 针对 WB11 两项核心质量缺陷的修正与实测验证

1. **解决全身立绘脸型偏窄、脱离已采用表情差分的问题**：
   - 根因定位：旧版 `ref-identity.png` 左侧竖栏带有一尊刘海偏短、眼距偏窄、双脚并拢的全身立正设定小人，`gpt-image` 在画全身中景时直接照搬了该小人的脸型与站姿；同时 `coast-day.png` 中的丝带绘制在右侧，易干扰丝带朝向。
   - 修正为纯净双锚点参考分工：
     - `Image 1`（`ref-heads-anchor.png`）：剔除左侧立正全身小人，由已采用近景平静表情原图 `src/renderer/src/assets/character/taozi/approved/facing-user_calm.png` 与 `design-sheet-v2` 右侧四组多角度无字头像拼合，专门锁定齐眉碎刘海、柔和圆润的脸颊—下颌弧线、偏灰琥珀瞳色 `#9C8C83` 与她自身左侧深藏青细丝带；
     - `Image 2`（`src/renderer/src/assets/character/taozi/away/swing-day.png`）：同时具备标准深藏青短披肩外出服、左侧丝带与斑驳树影动画电影关键帧光感，统一承担外出服形制与淡彩光影参考。
2. **解决站姿僵硬、照搬设定图立正军姿的问题**：
   - 去掉原提示词中诱发模型照搬三视图的 `faces mostly forward` + `hands rest naturally, empty` 以及裸写的浮点坐标框。
   - 改用自然重心偏置（`front-three-quarter-left` contrapposto）：躯干朝左侧秋叶窗光微转约 25°，重心落在右腿、左膝放松半步前探，右手轻触深藏青披肩金扣下缘、左手轻搭身侧木书架中层隔板，消除立正感，同时避免虚构购书或正在阅读某本书。

## 本地编译与静态校验命令（零外部调用）

```powershell
node art/tools/place-workflow.mjs compile-prompt art/prompts/2026-11-11-bookstore-v2/board-day-spec.json art/prompts/2026-11-11-bookstore-v2/board-day.txt
node art/tools/place-workflow.mjs audit-prompt art/prompts/2026-11-11-bookstore-v2/board-day.txt character-board
```
