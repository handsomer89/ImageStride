# Windows 本地生成式修图的商用模型调研

[项目首页](../README.md) · [当前千问权重与校验](qwen-weights.md) · [项目许可](../LICENSE)

2026 年 12 月 26 日核对。此次只查阅公开协议、模型卡、工作流和文件元数据。**保留现有千问配置，没有下载、运行或接入候选模型。** 以下为选型建议，尚无 ImageStride 在这些候选上的效果、耗时或显存实测。

## 建议先验证哪一款

1. **日常修图先测 FLUX.2 [klein] 4B 蒸馏版。** [原厂明确允许按 Apache 2.0 商用](https://huggingface.co/black-forest-labs/FLUX.2-klein-4B)，同一套模型能生成、编辑和使用多张参考图。它在下表中的整套原版权重最小。先用 16 GB 显卡试背景补景、去杂物和衣物局部修复，再测试 12 GB 和 8 GB。
2. **人像一致性用 Qwen-Image-Edit-2511 对照。** [原厂示例](https://huggingface.co/Qwen/Qwen-Image-Edit-2511)重点展示人物特征保留、多人编辑和减少画面漂移。若要求使用 INT8 主模型，可优先验证它的 [Comfy-Org 量化版](https://huggingface.co/Comfy-Org/Qwen-Image-Edit/blob/main/split_files/diffusion_models/qwen_image_edit_2511_int8_convrot.safetensors)，但磁盘和内存负担较高。
3. **中文改字优先比较 LongCat-Image-Edit 及 Turbo。** [美团原厂模型卡](https://huggingface.co/meituan-longcat/LongCat-Image-Edit)明确支持中英文指令、局部修改和文字替换。可先测[八步 Turbo](https://huggingface.co/meituan-longcat/LongCat-Image-Edit-Turbo)，再用原版复查难例。两者的原厂显存指引均高于 16 GB。

## 现有千问的商用边界

[Qwen-Image 2.1 标准版协议](https://huggingface.co/Qwen/Qwen-Image-2.1/blob/main/LICENSE)与 [Turbo 协议](https://huggingface.co/Qwen/Qwen-Image-2.1-Turbo/blob/main/LICENSE)第 1(i)、2 条把公开许可限定在非商业研究或评估。收费修图、影楼生产或随商业产品提供该能力，均应先向模型方申请单独商业许可。协议列出的联系邮箱为 `model-business@notice.qwencloud.com`。建议书面确认具体版本、量化格式、使用主体、本地部署、客户交付及再分发范围，再决定是否用于生产。

[Comfy-Org 的 2.1 打包页](https://huggingface.co/Comfy-Org/Qwen-Image-2.1)也标注 `qwen-research`。本机离线、从镜像下载或改成 INT8 都不会自动扩大许可。当前选用 INT8 扩散模型、INT8 Qwen3-VL 8B 编码器和 BF16 VAE，单套约 **16.10 GiB**，详见[本地清单](qwen-weights.md)。使用其他版本的模型时需分别核对授权。

## 候选权重、组件与显存

磁盘数字按对应原厂文件清单中的 `transformer/`、`text_encoder/`、`vae/` 三组 `.safetensors` 相加，1 GiB 为 2³⁰ 字节。下表各数值独立四舍五入。未计分词器、配置、运行环境、缓存和可选 LoRA，也没有重复计入仓库根目录的另一份主模型。**磁盘体积不能直接推算显存。**

| 原厂型号与授权证据 | 原版主模型 + 编码器 + VAE，单位 GiB | 编辑组件 | 显存依据及取舍 |
| --- | --- | --- | --- |
| [FLUX.2 [klein] 4B](https://huggingface.co/black-forest-labs/FLUX.2-klein-4B) · [Apache-2.0 原文](https://huggingface.co/black-forest-labs/FLUX.2-klein-4B/blob/main/LICENSE.md) | 7.22 + 7.49 + 0.16，合计 [14.87](https://huggingface.co/black-forest-labs/FLUX.2-klein-4B/tree/e7b7dc27f91deacad38e78976d1f2b499d76a294) | [Flux2KleinPipeline](https://huggingface.co/black-forest-labs/FLUX.2-klein-4B/blob/main/model_index.json)，[Qwen3 4B](https://github.com/black-forest-labs/flux2/blob/main/src/flux2/util.py)，FLUX.2 VAE | [发布说明](https://bfl.ai/blog/flux2-klein-towards-interactive-visual-intelligence)和模型卡列约 13 GB，[代码仓库](https://github.com/black-forest-labs/flux2)另列约 8 GB。两份资料没有给出可直接对齐的测试条件，暂不承诺 8 GB 可用。 |
| [Qwen-Image-Edit-2511](https://huggingface.co/Qwen/Qwen-Image-Edit-2511) · 原厂权重标注 Apache-2.0 | 38.05 + 15.45 + 0.24，合计 [53.74](https://huggingface.co/Qwen/Qwen-Image-Edit-2511/tree/6f3ccc0b56e431dc6a0c2b2039706d7d26f22cb9) | [QwenImageEditPlusPipeline](https://huggingface.co/Qwen/Qwen-Image-Edit-2511/blob/main/model_index.json)，Qwen2.5-VL、图文处理器和 Qwen-Image VAE | [原厂示例](https://huggingface.co/Qwen/Qwen-Image-Edit-2511#quick-start)采用 BF16，未找到针对本项目 8–16 GB 显卡的可靠最低值。需要另测量化和分阶段卸载。 |
| [LongCat-Image-Edit](https://huggingface.co/meituan-longcat/LongCat-Image-Edit) / [Turbo](https://huggingface.co/meituan-longcat/LongCat-Image-Edit-Turbo) · 两张原厂卡均标注 Apache-2.0 | 11.68 + 15.45 + 0.16，[标准版](https://huggingface.co/meituan-longcat/LongCat-Image-Edit/tree/7b54ef423aa7854be7861600024be5c56ab7875a)及 [Turbo](https://huggingface.co/meituan-longcat/LongCat-Image-Edit-Turbo/tree/6a7262de5549f0bf0ec54c08ef7d283ef41f3214)各约 27.28 | [LongCatImageEditPipeline](https://huggingface.co/meituan-longcat/LongCat-Image-Edit/blob/main/model_index.json)，Qwen2.5-VL、图文处理器与 AutoencoderKL | [原版 50 步示例](https://huggingface.co/meituan-longcat/LongCat-Image-Edit#run-image-editing)与 [Turbo 8 步示例](https://huggingface.co/meituan-longcat/LongCat-Image-Edit-Turbo#run-image-editing)开启 CPU 卸载后均标约 18 GB。减少步数并没有减小权重。 |
| [FireRed-Image-Edit-1.1](https://huggingface.co/FireRedTeam/FireRed-Image-Edit-1.1) · 原厂权重标注 Apache-2.0 | 38.05 + 15.45 + 0.24，合计 [53.74](https://huggingface.co/FireRedTeam/FireRed-Image-Edit-1.1/tree/3bc3f2a12722fd9883eb6357500de191d56baaf5) | [QwenImageEditPlusPipeline](https://huggingface.co/FireRedTeam/FireRed-Image-Edit-1.1/blob/main/model_index.json)，Qwen2.5-VL 与 Qwen-Image VAE | [原厂](https://huggingface.co/FireRedTeam/FireRed-Image-Edit-1.1)展示人像、妆容与多图合成，提及约 30 GB 显存的优化方案。部分妆容示例另用 LoRA，列作高配备选。 |

### 量化与工作流的实际差别

- **FLUX.2**　[4B 蒸馏版](https://huggingface.co/black-forest-labs/FLUX.2-klein-4B)示例用 4 步。[ComfyUI 4B 编辑蓝图](https://github.com/Comfy-Org/workflow_templates/blob/main/blueprints/image_edit_flux_2_klein_4b.json)指向 **Base** 版，采样配置要按具体模型核对。[9B 版许可不同](https://github.com/black-forest-labs/flux2)，不可沿用 4B 的商用判断。BFL 还发布了 [FP8](https://huggingface.co/black-forest-labs/FLUX.2-klein-4b-fp8) 和 [NVFP4](https://huggingface.co/black-forest-labs/FLUX.2-klein-4b-nvfp4) 主模型，分别约 3.79 和 2.29 GiB，仍需配套编码器与 VAE。两者均为浮点量化，与 INT8 不同。
- **千问 2511**　[ComfyUI 的 2511 工作流](https://docs.comfy.org/tutorials/image/qwen/qwen-image-edit-2511)可用 [INT8 ConvRot 主模型](https://huggingface.co/Comfy-Org/Qwen-Image-Edit/blob/main/split_files/diffusion_models/qwen_image_edit_2511_int8_convrot.safetensors)、[Qwen2.5-VL 7B FP8 编码器和配套 VAE](https://huggingface.co/Comfy-Org/Qwen-Image)。主模型约 19.09 GiB，三项共约 28.07 GiB，属于混合精度。即使 16 GB 显卡也要处理权重驻留问题。当前 2.1 的 Qwen3-VL、VAE 和采样配置不能直接套用。[模板引用的 Lightning LoRA](https://github.com/Comfy-Org/workflow_templates/blob/main/templates/image_qwen_image_edit_2511_int8.json)未计入体积，需单独审核。
- **LongCat**　[Comfy-Org 拆分仓库](https://huggingface.co/Comfy-Org/LongCat-Image)列出两款编辑主模型的 BF16 版本。[编辑蓝图](https://github.com/Comfy-Org/workflow_templates/blob/main/blueprints/image_edit_longcat_image_edit.json)还引用其他仓库的编码器、主模型和 `ae.safetensors`。优先用美团同一版本的完整组件作对照，不能只凭文件名推断来源或许可。
- **本地兼容性**　后续替换模型时，建议整体切换主权重、编码器、分词器、VAE、参考图编码方式和采样配置。[当前清单](../desktop/generation/catalog.cjs)仅适用于已核验的千问 2.1 组合。试用量化版本前要确认 Windows 推理引擎、显卡架构和量化算子支持，并与原精度对照。

### 国内来源与许可复核

还需核对实际使用的编码器文件。[BFL 的参考实现](https://github.com/black-forest-labs/flux2/blob/main/src/flux2/text_encoder.py)能加载 [Qwen3-4B-FP8](https://huggingface.co/Qwen/Qwen3-4B-FP8)。该型号、[Qwen3-4B](https://huggingface.co/Qwen/Qwen3-4B) 和 [Qwen2.5-VL-7B-Instruct](https://huggingface.co/Qwen/Qwen2.5-VL-7B-Instruct) 各自的原厂卡均标注 Apache-2.0。对重打包或微调版本，需另核对发行人、对应版本、许可和文件摘要。

魔搭的 [BFL 4B](https://www.modelscope.cn/models/black-forest-labs/FLUX.2-klein-4B/files)、[千问 2511](https://www.modelscope.cn/models/Qwen/Qwen-Image-Edit-2511/files)、[LongCat](https://www.modelscope.cn/models/meituan-longcat/LongCat-Image-Edit/files)、[LongCat Turbo](https://www.modelscope.cn/models/meituan-longcat/LongCat-Image-Edit-Turbo/files)和 [FireRed](https://www.modelscope.cn/models/FireRedTeam/FireRed-Image-Edit-1.1/files)目录元数据此次均可直连，原版三组权重的合计字节数与上表一致。未请求权重内容，下载速度、长期可用性与文件完整性仍需在获准试用后单独验证。

[Apache 2.0 第 2–4、6 条](https://www.apache.org/licenses/LICENSE-2.0)允许商业使用。再分发时须附许可证、标明修改并按条款保留相关声明和 NOTICE。商标使用有单独限制。发版前应逐项核对编码器、VAE、量化发行物、LoRA、插件和运行库。[ComfyUI](https://github.com/Comfy-Org/ComfyUI/blob/master/LICENSE)、[Diffusers](https://github.com/huggingface/diffusers/blob/main/LICENSE)与 [ImageStride](../LICENSE) 各有许可，需按实际集成及分发方式复核。客户肖像、样片、参考图和成片交付范围另行确认。本文是技术选型记录，不构成法律意见。

## 获准试用后的中文人像评测方案

选取获授权的测试素材或合成样片，每类至少四张，含单人、双人、侧脸和遮挡。使用同一构图、目标区域和中文指令，每种配置运行三组固定种子，先按各原厂推荐步数生成，另做相同耗时预算的比较。保留失败结果，避免只展示成功样片。

| 任务 | 示例指令 | 重点复核 |
| --- | --- | --- |
| 婚礼背景清理 | 去掉右后方路人，保持新人的脸、头纱和门框不变。 | 双人身份、发丝、门框直线和阴影 |
| 红色宴会厅 | 只减弱脸颊上的红色反光，保留口红、肤质和红色背景。 | 对照已有局部调色，检查皮肤纹理及越界改色 |
| 衣料修整 | 抚平衣袖大褶，保持蕾丝纹理、手指和戒指不变。 | 织物纹理、边缘、手指数量 |
| 中文改字 | 只把立牌上的“夏日”改为“春日”，保留原字体、间距和透视。 | 逐字核对、平面透视、其他文字是否变化。按 [LongCat 官方说明](https://huggingface.co/meituan-longcat/LongCat-Image-Edit)用引号包住目标字 |
| 画面扩展 | 向左延展墙面和地砖，保持现有画面不动。 | 接缝、线条延续、重复纹理、原画幅保护 |

- **效果**　盲评指令完成度、身份与五官、肤质和接缝。保留模型直接输出及蒙版合成后的两份结果。单独统计保护区像素变化，检查遮罩外是否误改，记录错脸、错字和新增人物等严重失败。文字排版同时与普通文字图层对比。
- **资源**　先测 16 GB 显存与 32 GB 内存，再分测 12 GB、8 GB 显卡及 16 GB 内存。分别记录不同分辨率、单张与连续处理的首次加载、热启动、每张耗时、显存峰值、进程工作集、系统提交量和磁盘换页。把内存不足、取消和恢复也计入结果。
- **上线判断**　优先选择在目标机器上稳定完成任务、经人工复核能保留身份与非编辑区域的组合。若已有局部调色、修补或抠图就能完成任务，继续保留这些操作作为直接入口。
