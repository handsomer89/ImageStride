# ImageStride 第三方组件声明

[ImageStride](https://github.com/handsomer89/ImageStride) © 2026 handsomer89。除另有许可标注的材料外，本项目有权许可的自有代码、程序、文档和素材采用 [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)（SPDX `CC-BY-NC-SA-4.0`），见[许可全文](LICENSE)与[用户协议](USER_AGREEMENT.txt)。公开分享时请保留署名、来源、许可和免责说明，并标明改动。

第三方代码、库、模型、引擎、图标和示例照片等材料仍适用各自的许可。ImageStride 的非商业性使用和相同方式共享条件仅适用于本项目有权许可的自有部分。它们不限制上游独立授予的权利，也不扩大第三方授权。再分发前请按组件核对来源、版权声明、许可副本和对应源码，见[分发核对清单](docs/agreement.md#分发核对清单)。

桌面版使用 [Electron 45.8.2](https://github.com/electron/electron/tree/v45.8.2)，安装目录随附 Electron 和 Chromium 许可文件。原生 LibRaw 0.22.3、兼容解码器 LibRaw 0.22.1 与基于兼容版相机表生成的[离线相机索引](public/help/cameras.js)适用 [CDDL 1.0](desktop/raw/LICENSE.CDDL)，绑定、归属与对应源码见[分发声明](desktop/raw/NOTICE.md)。Windows x64 原生解码器使用微软 Visual C++ 静态运行库和随附的 OpenMP 运行库 `vcomp140.dll`，适用相应 Visual Studio 许可条款，见[微软再分发清单](https://learn.microsoft.com/en-us/visualstudio/releases/2022/redistribution)。离线原型内嵌的轻量人脸检测级联文件见 [pico 声明](third_party/pico/NOTICE)。可在应用帮助中查看「第三方组件许可」和「千问 2.1 生成模型与授权」。安装目录的 `resources/licenses/` 提供本声明、用户协议、软件许可证及各组件的随附文件。

Linux x64 原生解码器静态链接 [GCC libgomp](https://gcc.gnu.org/git/?p=gcc.git;a=tree;f=libgomp)，采用 [GPLv3](third_party/openmp/COPYING3) 加 [GCC Runtime Library Exception 3.1](third_party/openmp/COPYING.RUNTIME)。AppImage 使用 [type2-runtime 20251108](https://github.com/AppImage/type2-runtime/tree/20251108)，见[许可、作者与静态依赖](third_party/appimage/LICENSE)。macOS arm64 随附 [LLVM OpenMP](https://github.com/llvm/llvm-project/tree/main/openmp)，见 [Apache-2.0 with LLVM Exceptions](third_party/openmp/LICENSE.llvm)。具体分发前请记录实际编译器和运行库版本，按上游许可提供相应源码、重链接材料及声明。

## 图库缩略图

[sharp 0.35.6](https://github.com/lovell/sharp/tree/v0.35.6) 由 Lovell Fuller 和贡献者开发，采用 Apache-2.0。图库缩图使用该组件与 [libvips 8.18.8](https://github.com/libvips/libvips/tree/v8.18.8)。各平台预编译组件由 [sharp-libvips](https://github.com/lovell/sharp-libvips) 提供，包含 LGPLv3 组件。安装目录 `resources/licenses/sharp/` 中提供 sharp 许可、各平台组件的上游声明和版本清单。随 Electron 提供的 `LICENSES.chromium.html` 包含 GNU GPL 与 GNU LGPL 第 3 版全文。重新分发前请按实际平台和版本检查组件清单、对应源码与重新链接材料。

## 桌面本地推理运行库

- Windows 和 Linux 的可选 CUDA 执行器使用 Microsoft ONNX Runtime 1.31.1，需用户确认后下载。常规 AI 基础包不含 CUDA、cuDNN 或 NVIDIA 驱动。macOS 版通过系统 Core ML 框架工作，见[运行库清单](third_party/onnxruntime/NOTICE.md)。

- [@mediapipe/tasks-vision 1.5.0](https://www.npmjs.com/package/@mediapipe/tasks-vision/v/1.5.0) 采用 Apache-2.0，用于面部、姿态和分区推理。`resources/licenses/mediapipe/` 内提供上游 LICENSE 和完整 NOTICE，含相关依赖声明与隐私说明。
- [ONNX Runtime Node 1.31.1](https://www.npmjs.com/package/onnxruntime-node/v/1.31.1) 采用 MIT 许可。微软 DirectML 1.15.4 采用[独立许可](third_party/onnxruntime/DirectML-LICENSE.txt)，其中第 1、3 节规定平台与分发范围，第 2 节说明微软可能收集和使用的数据。组件版本、适用条款和依赖声明详见 [本地推理组件声明](third_party/onnxruntime/NOTICE.md)及安装目录 `resources/licenses/onnxruntime/`。

## 按需安装的视觉模型

各平台基础包提供运行库、计算图模板和许可声明。下列 19 份模型权重由用户选装或从本地导入，许可独立于应用和运行库。照片推理在本机执行。模型下载由主进程按清单发起，来源与网络设置见[模型安装与来源指南](docs/model-sources.md)。

| 模型 | 权重许可及随附声明 |
| --- | --- |
| Google MediaPipe Face Landmarker、Pose Landmarker Lite 和 Heavy、Selfie Multiclass | [Apache-2.0](third_party/mediapipe/LICENSE) · [四份模型归属](third_party/mediapipe/NOTICE.md) |
| OpenCV SFace 2021dec | [Apache-2.0](third_party/vision-models/LICENSE.apache) · [OpenCV 模型目录](https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface) |
| Meta SAM 2.1 Hiera Small 编码器与解码器 | [Apache-2.0](third_party/vision-models/LICENSE.apache) · [上游模型许可](https://github.com/facebookresearch/sam2#license) · [agriggio 的 ONNX 转换与说明](https://huggingface.co/agriggio/smart-onnx-models) |
| Depth Anything V2 **Small** FP32 与 FP16 | [Apache-2.0](third_party/vision-models/LICENSE.apache) · [上游仓库](https://github.com/DepthAnything/Depth-Anything-V2#license) |
| DRUNet Color | [MIT](third_party/vision-models/LICENSE.drunet) · [转换及训练数据说明](https://huggingface.co/synthscript/drunet-color-onnx) |
| NAFNet SIDD width32 | [MIT 与基础组件声明](third_party/vision-models/LICENSE.nafnet) · [ONNX 来源](https://huggingface.co/tomfl/obscura-models) |
| AIMET QuickSRNet Large 原始浮点训练权重 | [BSD-3-Clause](third_party/vision-models/LICENSE.quicksrnet) · [原模型许可指引](https://huggingface.co/qualcomm/QuickSRNetLarge/blob/main/LICENSE) |
| OpenCV YuNet 2023mar | [MIT](third_party/vision-models/LICENSE.yunet)，Copyright (c) 2020 Shiqi Yu |
| BiRefNet 通用版和轻量版 FP16 | [MIT](third_party/vision-models/LICENSE.birefnet)，Copyright (c) 2024 ZhengPeng · ONNX Community 的[通用版](https://huggingface.co/onnx-community/BiRefNet-ONNX)和[轻量版](https://huggingface.co/onnx-community/BiRefNet_lite-ONNX) |
| MODNet，Xenova 发布的 ONNX 文件 | [Apache-2.0](third_party/vision-models/LICENSE.apache) |
| Qualcomm 发布的 Real-ESRGAN General x4v3 ONNX 文件 | [BSD-3-Clause](third_party/vision-models/LICENSE.realesrgan)，Copyright (c) 2021, Xintao Wang |
| ModelScope 人像美肤模型中的匀肤与祛瑕两份权重 | [Apache-2.0](third_party/vision-models/LICENSE.apache)，见[模型卡](https://www.modelscope.cn/models/iic/cv_unet_skin_retouching_torch/summary) |

以上标记依据对应仓库或模型卡。训练数据和肖像等权利需按部署场景另行核对。有关适用范围的未决问题见 [SFace 来源](docs/matching.md)及 [DRUNet 训练数据](docs/neural-denoise.md)。本项目不随安装包分发上述权重。

ImageStride 基于 Alibaba, Inc. and its affiliates 的 [ModelScope 美肤实现](https://github.com/modelscope/modelscope/tree/055496c59786022f8ecaf6b241cb8ea4b3a00d63/modelscope/models/cv/skin_retouching)改写了部分计算图和局部处理逻辑。上游代码采用 [Apache-2.0](third_party/vision-models/LICENSE.apache)。改动、来源和校验值见[视觉模型声明](third_party/vision-models/NOTICE.md)。Windows 安装目录 `resources/licenses/mediapipe-models/` 与 `resources/licenses/vision-models/` 分别提供上述模型的归属和许可原文。

## 可选的千问图像生成模型

「生成模型」单独管理[六份可选权重](docs/qwen-weights.md)，每个方案使用其中三份。权重由用户自行关联或确认下载，各平台安装包与本仓库均不提供这些权重。

| 组件 | 文件发布者与许可依据 |
| --- | --- |
| Qwen-Image 2.1 和 Turbo 的两份 INT8 扩散权重、Qwen3-VL 8B INT8 编码器、BF16 VAE | [Comfy-Org 拆分版](https://huggingface.co/Comfy-Org/Qwen-Image-2.1)，模型卡标注 `qwen-research` |
| Turbo INT4 扩散权重、Qwen3-VL 8B INT4 编码器（实验） | toxicdog 发布的[主模型](https://huggingface.co/toxicdog/Qwen-Image-2.1-Turbo-INT4-ConvRot)和[编码器所在仓库](https://huggingface.co/toxicdog/Qwen-Image-2.1-INT4ConvRot-ComfyUI)，两处均标注 `qwen-research` |

[标准版](https://huggingface.co/Qwen/Qwen-Image-2.1/blob/main/LICENSE)和 [Turbo](https://huggingface.co/Qwen/Qwen-Image-2.1-Turbo/blob/main/LICENSE) 的公开许可将用途限定为**非商业研究或评估**。个人使用也须满足这一目的限制。量化、使用镜像、离线运行或复用已有文件均不会扩大许可。[Qwen3-VL-8B-Instruct 基础模型](https://huggingface.co/Qwen/Qwen3-VL-8B-Instruct)标注的 Apache-2.0 不能单独授权整个图像生成方案。商业使用千问材料须向模型提供方另行取得许可。该许可不改变 ImageStride 自有内容的授权范围。

安装目录 `resources/licenses/qwen-image/` 随附[许可全文](third_party/qwen-image/LICENSE)、[署名文件](third_party/qwen-image/Notice)及[上游说明](third_party/qwen-image/NOTICE.md)。如另行分发千问材料或衍生物，请核对协议第 3、4 条关于协议副本、修改标记、署名和使用条件的要求。

## 专用生成引擎与解压工具

各平台安装包提供本项目的[本机 Python 适配器](desktop/generation/qwen_worker.py)和引擎管理工具。用户可在程序内确认[按需安装或导入](docs/generation-runtime.md)。Windows x64 采用 [Comfy-Org 发布的 Windows 便携包](https://github.com/Comfy-Org/ComfyUI/releases/tag/v0.50.0)。Linux x64 和 Apple 芯片 Mac 根据应用内[版本与来源清单](desktop/generation/runtime-lock.json)获取 [Astral 构建的 CPython 3.12.16](https://github.com/astral-sh/python-build-standalone/releases/tag/20261215)、ComfyUI 源码、[PyTorch 2.14.1](https://github.com/pytorch/pytorch/tree/v2.14.1)、[torchvision 0.29.1](https://github.com/pytorch/vision/tree/v0.29.1) 和对应依赖，不随应用分发这些归档。

桌面程序另起 Python 进程，适配器在该进程中直接导入 ComfyUI 模块。请在组合分发适配器与引擎前核对 GPLv3 的适用范围及源码提供义务。CC BY-NC-SA 4.0 未提供向 GPLv3 转换的[兼容许可机制](https://creativecommons.org/compatible-licenses/)。

- [ComfyUI 0.50.0](https://github.com/Comfy-Org/ComfyUI/tree/v0.50.0)采用 [GNU GPL 第 3 版](https://github.com/Comfy-Org/ComfyUI/blob/v0.50.0/LICENSE)。安装后的 `ComfyUI/LICENSE` 保留上游许可原文。[comfy-kitchen](https://github.com/Comfy-Org/comfy-kitchen) 0.2.45 采用 Apache-2.0，原文和 NOTICE 位于专用引擎的 `site-packages/comfy_kitchen-0.2.45.dist-info/licenses/`。Windows 的 `site-packages` 在 `python_embeded/Lib/` 下，Linux 和 Mac 在 `python/lib/python3.12/` 下。
- Linux 和 Mac 安装后可在 `python/lib/python3.12/LICENSE.txt` 查看 Python 许可，在 `site-packages` 内的各包 `.dist-info` 目录查看 wheel 随附许可及声明。Linux CUDA 方案包含 NVIDIA 用户态计算库，使用和分发须遵守对应组件的协议。
- [Python](https://docs.python.org/3/license.html)、[PyTorch](https://github.com/pytorch/pytorch/blob/main/LICENSE)、[psutil](https://github.com/giampaolo/psutil/blob/master/LICENSE)、[NVIDIA CUDA](https://docs.nvidia.com/cuda/eula/index.html)、[AMD ROCm](https://rocm.docs.amd.com/en/latest/about/license.html) 和 Intel XPU 运行库等分别适用其许可及所含依赖的声明。另行组合、修改或分发运行环境时，须核对相关组件的分发条件。
- Windows 版随附 [7-Zip 24.09 控制台程序](https://github.com/ip7z/7zip/releases/tag/24.09) `7za.exe`，Copyright © 1999–2024 Igor Pavlov。未修改的文件取自 [electron-builder 的 Windows 工具集](https://github.com/electron-userland/electron-builder-binaries/releases/tag/7zip%401.0.0)。随附 GNU LGPL 等许可原文见 `resources/licenses/7zip/COPYING` 和 `resources/licenses/7zip/LICENSE.txt`。可从[上游源代码](https://github.com/ip7z/7zip/tree/24.09)获取对应版本。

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
