# 本地人像精修方案对照

[项目首页](../README.md) · [模型来源与许可](model-sources.md) · [渲染实测](rendering.md)

ImageStride 选用 **MediaPipe 关键点定位 + 自研局部处理**。人脸模型提供五官和脸部轮廓，姿态模型提供关节位置。[皮肤修饰](../src/engine/portrait/skin.ts)分别估计局部红色和暗色异常，[美型](../src/engine/portrait/shape.ts)用受限的位移场调整轮廓。这样可以分别控制祛痘、淡斑和形变强度，无需训练模型。红点也可能是妆容，暗点也可能是痣或雀斑，建议放大检查后再批量应用。

## 候选实现

下表基于上游模型卡、论文和公开代码。备选模型未在本项目中运行或打包。尺寸指相应处理阶段的输入，不能据此推断成片分辨率。

| 方案 | 代码与权重许可 | 实际输入与接入判断 |
| --- | --- | --- |
| 当前方案 · MediaPipe | [项目代码](https://github.com/google-ai-edge/mediapipe/blob/master/LICENSE)及 [Face Landmarker](https://huggingface.co/litert-community/MediaPipe-FaceLandmarker)、[Pose Landmarker Lite](https://huggingface.co/litert-community/MediaPipe-PoseLandmarker-Lite) 两份模型包均标注 Apache-2.0。 | 固定版本中，脸部检测为 128²，姿态检测为 224²，两个关键点网络均处理 256² 区域。只把坐标映射回照片。侧脸、遮挡或多人重叠时要检查定位。 |
| 阿里 ABPN 人像美肤 · 祛瑕疵 | [ModelScope 代码](https://github.com/modelscope/modelscope/blob/master/LICENSE)和 [美肤模型卡](https://www.modelscope.cn/models/iic/cv_unet_skin-retouching/summary)标注 Apache-2.0。管线另调 [RetinaFace](https://www.modelscope.cn/models/iic/cv_resnet50_face-detection_retinaface/summary)，其模型页标注 MIT。 | [官方推理代码](https://github.com/modelscope/modelscope/blob/055496c59786022f8ecaf6b241cb8ea4b3a00d63/modelscope/pipelines/cv/skin_retouching_pipeline.py#L205-L285)将瑕疵检测区域缩放至 768²，修补按 512² 分块，[各边补 32 像素](https://github.com/modelscope/modelscope/blob/055496c59786022f8ecaf6b241cb8ea4b3a00d63/modelscope/models/cv/skin_retouching/utils.py#L102-L128)。优先考虑单独验证检测蒙版，先确认能否区分痣和痘。完整管线还依赖 PyTorch、TensorFlow 和多组权重。 |
| RetouchFormer · 面部修复 | [官方预训练权重](https://huggingface.co/Davidscut/RetouchFormer)标注 MIT。核对的[代码版本](https://github.com/Davidcoach/RetouchFormer_AAAI_24/tree/1a40a2eb594cadb33de2ca812d020f62e496df3c)未见单独的代码许可证，暂不引入其实现。 | [论文实验](https://ojs.aaai.org/index.php/AAAI/article/download/28404/28790#page=5)通常使用 512²。[示例加载器](https://github.com/Davidcoach/RetouchFormer_AAAI_24/blob/1a40a2eb594cadb33de2ca812d020f62e496df3c/core/dataset.py#L124-L140)将短边缩至 512。需另做多人裁切、纹理保留和高分辨率回贴测试。 |
| RapidRetouch · 祛痘交互参考 | [代码](https://github.com/crispin81/RapidRetouch/blob/master/README.md)采用 AGPL-3.0-only。[祛痘工具](https://github.com/crispin81/RapidRetouch/blob/d6f9a848fa5ba5628239b568777c5be3e7851a8e/engine/src/rapidretouch_engine/tools/skin.py#L507-L614)使用传统图像处理，没有独立的祛痘权重。人脸与皮肤分割模型各自标注 Apache-2.0。 | 2048 像素是预览尺寸。斑点尺度随脸宽变化。参考分开调节痘印与暗斑的操作方式，不复制其引擎代码。 |
| FlowBasedBodyReshaping · 身体美型 | [作者说明](https://github.com/JianqiangRen/FlowBasedBodyReshaping#license)限定学术及非商业用途。未找到美型权重另行放宽的许可，还需独立取得 OpenPose 权重。 | [形变网络](https://github.com/JianqiangRen/FlowBasedBodyReshaping/blob/c07035f9fb6bc02c54cbca2c979118c22cc0e05e/reshape_base_algos/person_info.py#L165-L206)处理 256² 的人体区域，再放大位移场。跳过该代码与权重，继续验证自研方案的背景直线和相邻人物保护。 |

## 8 GB 和 12–16 GB 怎么选

[本机 0.3.0 大图测试](rendering.md)的进程专用显存采样最高值低于 1 GiB，当前优先保留 8 GB 显存目标。**目前没有足够依据按这两档显存划分可用功能。** 在本次查阅的资料中，未找到与 ImageStride 相同输入、并发和后端条件下的显存峰值对照。

- [阿里模型卡原文](https://www.modelscope.cn/api/v1/models/iic/cv_unet_skin-retouching/repo?Revision=master&FilePath=README.md)的 `widgets.inferencespec.gpu_memory` 为 `16000`，描述在线示例的资源配置。它没有给出本地推理峰值或最低显存。
- [RapidRetouch 人脸清单](https://github.com/crispin81/RapidRetouch/blob/master/engine/src/rapidretouch_engine/manifests/face_landmarker.yaml)和[人体分割清单](https://github.com/crispin81/RapidRetouch/blob/master/engine/src/rapidretouch_engine/manifests/selfie_multiclass.yaml)把最低专用显存列为 0，允许 CPU 运行。[RetouchFormer 的 690 MB](https://huggingface.co/Davidscut/RetouchFormer/tree/main)是权重文件大小。两者都无法说明大图运行时的显存占用。

要给出硬件建议，应在 8、12 和 16 GB 设备上使用同一组单人和合照，分别测量首次定位、连续调参、全尺寸批量导出以及预览和导出并行时的显存峰值、系统内存、延迟和 CPU 回退次数。记录设备与驱动版本，区分模型推理、图像渲染和编码。单张示例图测试未覆盖长时间连续使用和并发场景。
