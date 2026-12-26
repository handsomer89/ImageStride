# ImageStride 第三方组件声明

以下组件各自保留原有版权声明和许可条款。Windows 桌面版使用 [Electron](https://github.com/electron/electron)，安装目录随附 Electron 和 Chromium 许可文件。桌面专用的 LibRaw 解码器与绑定见[分发声明及对应源码](desktop/raw/NOTICE.md)。内嵌的轻量人脸检测级联文件见 [pico 声明](third_party/pico/NOTICE)。

## Windows 本地推理运行库

- [@mediapipe/tasks-vision 1.5.0](https://www.npmjs.com/package/@mediapipe/tasks-vision/v/1.5.0) 采用 Apache-2.0，用于面部、姿态和分区推理。`resources/licenses/mediapipe/` 内提供上游 LICENSE 和完整 NOTICE，含相关依赖声明与隐私说明。
- [ONNX Runtime Node 1.31.1](https://www.npmjs.com/package/onnxruntime-node/v/1.31.1) 采用 MIT 许可。微软 DirectML 1.15.4 采用[独立许可](third_party/onnxruntime/DirectML-LICENSE.txt)。组件版本、适用条款和依赖声明详见 [Windows 推理组件声明](third_party/onnxruntime/NOTICE.md)及安装目录 `resources/licenses/onnxruntime/`。

## 按需安装的视觉模型

Windows 安装包提供运行库、计算图模板和许可声明。下列 15 份模型权重由用户选装或从本地导入，许可独立于应用和运行库。照片推理在本机执行。模型下载由主进程按清单发起，来源与网络设置见[模型安装与来源指南](docs/model-sources.md)。

| 模型 | 权重许可及随附声明 |
| --- | --- |
| Google MediaPipe Face Landmarker、Pose Landmarker Lite 和 Heavy、Selfie Multiclass | [Apache-2.0](third_party/mediapipe/LICENSE) · [四份模型归属](third_party/mediapipe/NOTICE.md) |
| OpenCV SFace 2021dec | [Apache-2.0](third_party/vision-models/LICENSE.apache) · [OpenCV 模型目录](https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface) |
| Depth Anything V2 **Small** FP32 与 FP16 | [Apache-2.0](third_party/vision-models/LICENSE.apache) · [上游仓库](https://github.com/DepthAnything/Depth-Anything-V2#license) |
| DRUNet Color | [MIT](third_party/vision-models/LICENSE.drunet) · [转换及训练数据说明](https://huggingface.co/synthscript/drunet-color-onnx) |
| NAFNet SIDD width32 | [MIT 与基础组件声明](third_party/vision-models/LICENSE.nafnet) · [ONNX 来源](https://huggingface.co/tomfl/obscura-models) |
| AIMET QuickSRNet Large 原始浮点训练权重 | [BSD-3-Clause](third_party/vision-models/LICENSE.quicksrnet) · [原模型许可指引](https://huggingface.co/qualcomm/QuickSRNetLarge/blob/main/LICENSE) |
| OpenCV YuNet 2023mar | [MIT](third_party/vision-models/LICENSE.yunet)，Copyright (c) 2020 Shiqi Yu |
| MODNet，Xenova 发布的 ONNX 文件 | [Apache-2.0](third_party/vision-models/LICENSE.apache) |
| Qualcomm 发布的 Real-ESRGAN General x4v3 ONNX 文件 | [BSD-3-Clause](third_party/vision-models/LICENSE.realesrgan)，Copyright (c) 2021, Xintao Wang |
| ModelScope 人像美肤模型中的匀肤与祛瑕两份权重 | [Apache-2.0](third_party/vision-models/LICENSE.apache)，见[模型卡](https://www.modelscope.cn/models/iic/cv_unet_skin_retouching_torch/summary) |

以上标记依据对应仓库或模型卡。训练数据和肖像等权利需按部署场景另行核对。有关适用范围的未决问题见 [SFace 来源](docs/matching.md)及 [DRUNet 训练数据](docs/neural-denoise.md)。本项目不随安装包分发上述权重。

ImageStride 基于 Alibaba, Inc. and its affiliates 的 [ModelScope 美肤实现](https://github.com/modelscope/modelscope/tree/055496c59786022f8ecaf6b241cb8ea4b3a00d63/modelscope/models/cv/skin_retouching)改写了部分计算图和局部处理逻辑。上游代码采用 [Apache-2.0](third_party/vision-models/LICENSE.apache)。改动、来源和校验值见[视觉模型声明](third_party/vision-models/NOTICE.md)。Windows 安装目录 `resources/licenses/mediapipe-models/` 与 `resources/licenses/vision-models/` 分别提供上述模型的归属和许可原文。

## React、React DOM 与 Scheduler

[react 19.3.1](https://www.npmjs.com/package/react/v/19.3.1) · [react-dom 19.3.1](https://www.npmjs.com/package/react-dom/v/19.3.1) · [scheduler 0.28.0](https://www.npmjs.com/package/scheduler/v/0.28.0) · [源代码](https://github.com/react/react)

这三个组件的许可文本相同。

~~~text
MIT License

Copyright (c) Meta Platforms, Inc. and affiliates.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
~~~

## Lucide 图标

[lucide-react 0.577.0](https://www.npmjs.com/package/lucide-react/v/0.577.0) · [源代码](https://github.com/lucide-icons/lucide)

~~~text
ISC License

Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2026 as part of Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2026.

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

---

The MIT License (MIT) (for portions derived from Feather)

Copyright (c) 2013-2026 Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
~~~

## fflate 压缩与打包

[fflate 0.8.4](https://www.npmjs.com/package/fflate/v/0.8.4) · [源代码](https://github.com/101arrowz/fflate)

~~~text
MIT License

Copyright (c) 2026 Arjun Barrett

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
~~~

## Vite 模块预加载兼容代码

[vite 7.3.8](https://www.npmjs.com/package/vite/v/7.3.8) · [源代码](https://github.com/vitejs/vite)

~~~text
MIT License

Copyright (c) 2019-present, VoidZero Inc. and Vite contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
~~~
