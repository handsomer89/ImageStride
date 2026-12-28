# 本地练习文件

[人像练习包](ImageStride-Portrait.ispack) · [色调练习包](ImageStride-Tone.ispack) · [基础预设](../looks.md) · [预设文件与共享口令](../preset-files.md) · [生成工作流](../workflows.md)

可直接使用上面的两份公开练习包。想取齐下列 10 份练习文件，在源码根目录运行 `npm run samples`，然后打开 `release/<版本号>/samples/`。用内置「夏日原野」即可试修。原生文件附公开练习图的前后缩略图，不含原始文件、照片路径或人物定位数据。

## 先比较两套效果

1. 按 Shift+S 打开「预设 → 导入」，从本机选择 `ImageStride-Portrait.ispack` 和 `ImageStride-Tone.ispack`。两组练习预设的名称均有「练习 · 」前缀，可与原有预设区分。导入时不改图。
2. 点「练习 · 合照自然精修」。按住空格看原图，检查脸颊、衣料和头发。点「明细」可只取皮肤或衣物设置。按 Ctrl+Z 撤销，换「练习 · 轻修留纹」比较。
3. 要搭配色调和肤质，可在「组合」选择「练习 · 晨雾白纱」与「练习 · 轻修留纹」，分别调节强度再应用。没有所需视觉模型时，先看哪些步骤被跳过，按需补装。

## 文件清单

| 文件 | 用途 |
| --- | --- |
| `ImageStride-Portrait.ispack` | 「人像练习」3 款，合照自然精修、轻修留纹、人像精修。 |
| `ImageStride-Tone.ispack` | 「色调练习」4 款，晨雾白纱、落日余温、奶油柔光、经典黑白。 |
| `ImageStride-Portrait.islook` | 人像练习包首款，合照自然精修。 |
| `ImageStride-Tone.islook` | 色调练习包首款，晨雾白纱。 |
| `ImageStride-Tone.xmp` | 晨雾白纱中可映射的通用调色项。 |
| `ImageStride-Group-IS2.txt` | `IS2.P.group-portrait.1`，定位共享库的「合照自然精修」。 |
| `ImageStride-Skin-IS2.txt` | `IS2.P.natural-skin.1`，定位共享库的「轻修留纹」。 |
| `ImageStride-Light.isflow` | 指令修图，使用「自然光调整」。 |
| `ImageStride-Studio.isflow` | 更换背景，使用「影棚布景」。 |
| `ImageStride-Flower.isflow` | 添加物件，使用「添加花饰」。 |

两个文本文件各含一条单款口令，复制到预设导入窗口先预览，首次访问[共享库](../hub.md)需要联网。离线练习请直接使用 `.ispack` 或 `.islook`。

三份工作流采用 768 档、固定种子 42。在「AI 生成 → 导入 → 从文件导入」中载入后可检查指令，不会自动运行。需要真实出图时先安装[生成引擎](../generation-runtime.md)和[相应权重](../qwen-weights.md)。
