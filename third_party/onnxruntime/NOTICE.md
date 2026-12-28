# 桌面本地推理组件

Windows x64、Linux x64 和 macOS arm64 只随附对应平台的 Node 绑定及运行库。常规 AI 的可选 CUDA 执行器来自 [Microsoft.ML.OnnxRuntime.Gpu.Windows](https://www.nuget.org/packages/Microsoft.ML.OnnxRuntime.Gpu.Windows/1.31.1) 或 [Microsoft.ML.OnnxRuntime.Gpu.Linux](https://www.nuget.org/packages/Microsoft.ML.OnnxRuntime.Gpu.Linux/1.31.1)，版本均为 1.31.1。ORT 头文件和运行库采用 MIT 许可，见本目录 LICENSE 和 ThirdPartyNotices.txt。CUDA Toolkit、cuDNN 与显卡驱动由用户另行取得并遵守 [NVIDIA 许可](https://docs.nvidia.com/cuda/eula/index.html)。Apple Core ML 是 macOS 系统框架。

本目录随程序复制到 `resources/licenses/onnxruntime/`。以下条款按上游组件分别适用，模型权重的许可另列。

| 组件与核对依据 | 随附文件 |
| --- | --- |
| [onnxruntime-node 1.31.1](https://www.npmjs.com/package/onnxruntime-node/v/1.31.1)、[onnxruntime-common 1.31.1](https://www.npmjs.com/package/onnxruntime-common/v/1.31.1) 及微软 ONNX Runtime 原生库 | [MIT 原文](LICENSE)、[上游第三方声明](ThirdPartyNotices.txt)。[v1.31.1 标签](https://github.com/microsoft/onnxruntime/tree/v1.31.1)与本次 DLL 标明的[构建提交](https://github.com/microsoft/onnxruntime/tree/41d4d61)提供相同的这两份文件。 |
| 上述 npm 包的安装依赖 | [NPM-ThirdPartyNotices.txt](NPM-ThirdPartyNotices.txt) 按锁定版本汇集各包自带的版权与许可声明。 |
| DirectML.dll 1.15.4，Windows 推理加速 | [微软 DirectML 条款](DirectML-LICENSE.txt)、[第三方声明](DirectML-ThirdPartyNotices.txt)。取自 [Microsoft.AI.DirectML 1.15.4](https://www.nuget.org/packages/Microsoft.AI.DirectML/1.15.4) 对应的 NuGet 包。包内 README 将 `bin/` 下的文件列入 [Microsoft 软件许可](https://www.nuget.org/packages/Microsoft.AI.DirectML/1.15.4/License)。 |
| 上游 npm 附带的可选 dxcompiler.dll 1.8.2502.8 | [DXC-Notices.txt](DXC-Notices.txt) 收录 [Microsoft.Direct3D.DXC](https://www.nuget.org/packages/Microsoft.Direct3D.DXC/1.8.2502.8) 的分发清单、许可及[对应版本的第三方声明](https://github.com/microsoft/DirectXShaderCompiler/blob/b4711839e/ThirdPartyNotices.txt)。DirectML 和 CPU 路径均已在不带此 DLL 的环境下验证。 |

发布时保留 ONNX Runtime 的版权、许可及依赖声明。DirectML 仅随 Windows 应用提供，适用范围和限制见其许可第 1、3 节，数据说明见第 2 节。若启用额外的 DXC 组件，还需核对 `LICENSE-MS.txt` 的分发条件，包括对分销方与最终用户的条款要求。

本次按 npm 实际附带的 DLL 产品版本核对对应发布文档。NuGet 包仅用于查验文件和取得声明。原文保留英文内容，统一换行并去除部分行尾空格。
