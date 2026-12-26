# 本地人像精修方案对照

[项目首页](../README.md) · [模型来源与许可](model-sources.md) · [渲染实测](rendering.md)

ImageStride 0.5 把面部和姿态定位、瑕疵检测与修补、肤色调整、背景分离和超清拆成可选步骤。详见[当前可选权重及来源](model-sources.md)。传统算法和模型可在同一张照片上对照。保留手动点修，便于处理遮挡、雀斑、痣和妆容。

## 同一张人像的对照

[实测脚本](../tests/desktop/retouch-effects.mjs)使用 1122 × 1402 的 AI 生成测试图，包含脸颊深色小点、下巴红痘和细纹。对同尺寸导出 PNG 逐像素比较，祛痘与祛斑均为 85，质感保留为 0。以下颜色取左上角为原点的 5 × 5 邻域平均，每个数值为 8 位 RGB。

| 处理 | 相对原图有变化的像素 | 下巴红痘 (582, 1027) | 脸颊深色点 (712, 760) |
| --- | ---: | --- | --- |
| 原图 | 0 | 128 / 38 / 41 | 92 / 69 / 64 |
| 经典 | 2,837 | 128 / 38 / 41 | 151 / 121 / 113 |
| AI 祛瑕，保护开 | 12,522 | 156 / 104 / 95 | 92 / 69 / 64 |
| 混合，保护开 | 12,293 | 151 / 92 / 85 | 92 / 69 / 64 |

同样的混合设置关闭保护后，深色点升至 180 / 147 / 139。开启保护时该点保持原值。模型修补对这处红痘更有效，较长的线状瑕疵仍可能留下，保护也可能保留不想要的暗斑。变化像素数量仅用于比较处理范围。

再独立打开匀肤。传统「均匀肤色」65 改动 295,778 个像素，单像素 RGB 绝对差之和最大为 11。AI 匀肤 65、肌理 40 改动 121,553 个像素，最大为 88。AI 匀肤 100、肌理 0 改动 144,145 个像素，最大为 144。该样片中模型校正更集中，默认先用 65。另见[频率分离对照](skin-frequency.md)、[合照](yunet.md)、[身形](pose-compare.md)和[二倍超清](detail.md)。所有结论仅针对列出的样片。未直接获取商业软件的同图输出。

### 转换精度

使用魔搭原始 1.0.4 联合权重和上游 DetectionUNet、RetouchingNet 的 PyTorch CPU 输出作参考。把同一人像缩放并标准化为 768 × 768，修补另用 576 × 576 示例与人工测试遮罩。直接比较模型输出浮点值，DirectML 的检测概率、修补结果最大绝对偏差分别约 3.67 × 10⁻⁶ 和 1.30 × 10⁻⁶，ONNX Runtime CPU 分别约 3.16 × 10⁻⁶ 和 1.49 × 10⁻⁶。检测阈值 0.35 下两种后端在 589,824 个位置的二值判断均与参考一致。这只验证适配的两个网络，不能代表整套美肤效果。

## 采用与暂缓的实现

下表基于上游模型卡、论文和公开代码。前两项已接入相应组件，其余三项暂缓。尺寸指相应处理阶段的输入，不能据此推断成片分辨率。

| 方案 | 代码与权重许可 | 实际输入与接入判断 |
| --- | --- | --- |
| 当前方案 · MediaPipe | [项目代码](https://github.com/google-ai-edge/mediapipe/blob/master/LICENSE)及 [Face Landmarker](https://huggingface.co/litert-community/MediaPipe-FaceLandmarker)、[Pose Landmarker Lite](https://huggingface.co/litert-community/MediaPipe-PoseLandmarker-Lite) 两份模型包均标注 Apache-2.0。 | 固定版本中，脸部检测为 128²，姿态检测为 224²，两个关键点网络均处理 256² 区域。只把坐标映射回照片。侧脸、遮挡或多人重叠时要检查定位。 |
| 阿里人像美肤 · 祛瑕与匀肤 | [ModelScope 代码](https://github.com/modelscope/modelscope/blob/master/LICENSE)和 [美肤模型卡](https://www.modelscope.cn/models/iic/cv_unet_skin_retouching_torch)标注 Apache-2.0。管线另调 [RetinaFace](https://www.modelscope.cn/models/iic/cv_resnet50_face-detection_retinaface/summary)，其模型页标注 MIT。 | [官方推理代码](https://github.com/modelscope/modelscope/blob/055496c59786022f8ecaf6b241cb8ea4b3a00d63/modelscope/pipelines/cv/skin_retouching_pipeline.py#L205-L285)将瑕疵检测区域缩放至 768²，修补按 512² 分块，[各边补 32 像素](https://github.com/modelscope/modelscope/blob/055496c59786022f8ecaf6b241cb8ea4b3a00d63/modelscope/models/cv/skin_retouching/utils.py#L102-L128)。0.4 只接入瑕疵检测、局部修补和匀肤网络，结合本地已有面部定位。未接入上游的其他美白或检测流程。 |
| RetouchFormer · 面部修复 | [官方预训练权重](https://huggingface.co/Davidscut/RetouchFormer)标注 MIT。核对的[代码版本](https://github.com/Davidcoach/RetouchFormer_AAAI_24/tree/1a40a2eb594cadb33de2ca812d020f62e496df3c)未见单独的代码许可证，暂不引入其实现。 | [论文实验](https://ojs.aaai.org/index.php/AAAI/article/download/28404/28790#page=5)通常使用 512²。[示例加载器](https://github.com/Davidcoach/RetouchFormer_AAAI_24/blob/1a40a2eb594cadb33de2ca812d020f62e496df3c/core/dataset.py#L124-L140)将短边缩至 512。需另做多人裁切、纹理保留和高分辨率回贴测试。 |
| RapidRetouch · 祛痘交互参考 | [代码](https://github.com/crispin81/RapidRetouch/blob/master/README.md)采用 AGPL-3.0-only。[祛痘工具](https://github.com/crispin81/RapidRetouch/blob/d6f9a848fa5ba5628239b568777c5be3e7851a8e/engine/src/rapidretouch_engine/tools/skin.py#L507-L614)使用传统图像处理，没有独立的祛痘权重。人脸与皮肤分割模型各自标注 Apache-2.0。 | 2048 像素是预览尺寸。斑点尺度随脸宽变化。参考分开调节痘印与暗斑的操作方式，不复制其引擎代码。 |
| FlowBasedBodyReshaping · 身体美型 | [作者说明](https://github.com/JianqiangRen/FlowBasedBodyReshaping#license)限定学术及非商业用途。未找到美型权重另行放宽的许可，还需独立取得 OpenPose 权重。 | [形变网络](https://github.com/JianqiangRen/FlowBasedBodyReshaping/blob/c07035f9fb6bc02c54cbca2c979118c22cc0e05e/reshape_base_algos/person_info.py#L165-L206)处理 256² 的人体区域，再放大位移场。跳过该代码与权重，继续验证自研方案的背景直线和相邻人物保护。 |

## 8 GB 和 12–16 GB 怎么选

[本机 0.5.0 大图测试](rendering.md)在 2400 万像素上叠加美肤、形变保护、双灯、景深和降噪，专用显存采样最高读数约 2.60 GiB，节省模式约 1.67 GiB。当前优先保留 8 GB 显存目标。**仍需在 8 GB 显存与 16 GB 内存的设备上复验。** 采样间隔、桌面占用和不同显卡的内存分配都可能影响结果。

- [阿里模型卡原文](https://www.modelscope.cn/api/v1/models/iic/cv_unet_skin-retouching/repo?Revision=master&FilePath=README.md)的 `widgets.inferencespec.gpu_memory` 为 `16000`，描述在线示例的资源配置。它没有给出本地推理峰值或最低显存。
- [RapidRetouch 人脸清单](https://github.com/crispin81/RapidRetouch/blob/master/engine/src/rapidretouch_engine/manifests/face_landmarker.yaml)和[人体分割清单](https://github.com/crispin81/RapidRetouch/blob/master/engine/src/rapidretouch_engine/manifests/selfie_multiclass.yaml)把最低专用显存列为 0，允许 CPU 运行。[RetouchFormer 的 690 MB](https://huggingface.co/Davidscut/RetouchFormer/tree/main)是权重文件大小。两者都无法说明大图运行时的显存占用。

要给出硬件建议，应在 8、12 和 16 GB 设备上使用同一组单人和合照，分别测量首次定位、连续调参、全尺寸批量导出以及预览和导出并行时的显存峰值、系统内存、延迟和 CPU 回退次数。记录设备与驱动版本，区分模型推理、图像渲染和编码。单张示例图测试未覆盖长时间连续使用和并发场景。
