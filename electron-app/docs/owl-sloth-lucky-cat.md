# 夜读猫头鹰、慢悠悠树懒与招财猫

三个新外形已加入软件设置和宠物右键菜单，现有选项共 27 种。当前为 32×32 像素版（与青蛙、企鹅同一套绘制方式），立即可用；立体版素材生成后可直接替换，用户选择的 ID 不变。

| ID | 名称 | 像素版特征 | 专属台词 |
|---|---|---|---|
| owl | 夜读猫头鹰 | 圆框眼镜、耳羽、奶油色面盘与人字纹肚皮；开心时扑翅 | “夜里读书最安静。”等 5 句 |
| sloth | 慢悠悠树懒 | 眼罩花纹、抱着带叶小树枝；身体随帧缓慢摆动 | “慢慢来，比较快。”等 5 句 |
| lucky-cat | 招财猫 | 三花斑、红项圈金铃铛、金币；右爪举在头侧，四帧之间上下招手 | “招招手，好运来。”等 5 句 |

像素版沿用所有心情与道具：开心爱心、困倦 Z、工作电脑、阅读书本、吃饭、运动、休闲。预览：[owl-sloth-lucky-cat-preview.png](owl-sloth-lucky-cat-preview.png)（每只两行为浅/深背景，列依次为普通、开心、困倦、工作、阅读各 4 帧）。

## 立体版素材

提示词沿用考拉等自然风格宠物的模板（4 列 × 9 行，每格约 256×256，动作顺序 idle、right、left、wave、jump、failed、waiting、working、review），并新增“边缘不得有彩色杂边”的要求：

- [owl-prompt.txt](owl-prompt.txt)：圆框眼镜贯穿所有帧，忙碌行翻书、推眼镜，好奇行转头。
- [sloth-prompt.txt](sloth-prompt.txt)：动作整体放慢，忙碌行嚼叶子，好奇行从树枝后探头。
- [lucky-cat-prompt.txt](lucky-cat-prompt.txt)：招手行为经典招财动作（右爪下勾），忙碌行一手抱金币一手招手；金币无文字。

生成时使用透明背景。拿到 PNG 后的接入步骤：

1. 放到 `assets/pets/<id>/spritesheet-natural.png`（id 为 `owl`、`sloth`、`lucky-cat`），并在 `tools/index-companion-atlases.py` 的文件名映射中登记（默认名为 `spritesheet-engineer.png`）。
2. 运行 `python3 tools/index-companion-atlases.py`（需 Pillow）生成逐帧裁切坐标。
3. 在 `src/pet-atlas.js` 中加入 `companion('<id>', ...)` 及心情映射，并把 id 加入 `fallback` 列表：立体素材加载失败时自动回退到本像素版。
4. 在 `src/pet-picker.js` 的 `characterActions` 中填写动作名（如猫头鹰忙碌为“翻书”）。
5. 运行 `npm test` 与 `DM_PET_QA_ANIMAL=<id> node test/e2e-pet-atlas.mjs` 验证。

## 验证

- `node --test test/desktop-pet.test.js test/pet-package.test.js test/pet-atlas.test.js`：新增检查三只宠物已注册、可保存、像素完整、彼此及与猫不同、各有台词，招财猫招手帧确实变化。
- 发布打包检查改为核对“注册的宠物全部进入目录”，不再写死数量。
