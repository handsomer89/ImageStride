# 本地 AI 模型安装、来源与许可

在 Windows 桌面版打开「设置 → 常用模型」，手动选择轻量或精细模型。生成引擎和千问权重在「设置 → 常用模型 → 生成模型」单独管理。修图、识别和导出在本机执行，模型下载请求不包含照片、提示词、关键点或项目内容。

| 页面 | 用途 | 从空库开始的文件体积 |
| --- | --- | --- |
| 常用模型 | 选择固定清单，复用已校验的相同文件 | 轻量模型 6 个文件，约 54.6 MiB。精细模型 8 个文件，约 185.4 MiB |
| 模型下载 | 人像、选区、景深、降噪、超清等视觉模型 | [19 份文件](../desktop/models/manifest.cjs)合计 1,509,768,406 字节，约 1439.8 MiB |
| 算法选择 | 调整各功能的首选方案和所需依赖 | 按需勾选缺少的视觉模型 |
| 生成模型 | 在本机安装和检查[专用生成引擎](generation-runtime.md)，另行管理千问图像 2.1 权重 | [六份权重](qwen-weights.md)每套取三份，INT8 约 16.10 GiB，实验性双 INT4 约 10.45 GiB。引擎另计 |

**使用范围**　ImageStride 自有内容采用 [CC BY-NC-SA 4.0](../LICENSE)。第三方模型各有条款。[千问公开许可](../third_party/qwen-image/LICENSE)将用途限定为非商业研究或评估。应用与模型须分别符合各自的许可。请一并阅读[用户协议](../USER_AGREEMENT.txt)和[第三方声明](../THIRD_PARTY_NOTICES.md)。

## 选装视觉模型

视觉模型随功能选择。普通 ONNX 网络共用一套权重，应用在 Windows 上通过 DirectML 使用兼容的 NVIDIA、AMD、Intel 独显或核显，无法使用时回退 CPU。MediaPipe 人脸、姿态和分区另走 WebGL 或 CPU。可在[常规 AI 设备](algorithms.md#常规-ai-设备)查看具体后端。使用这些功能无需另装千问、Python 或 CUDA。

### 下载常用模型或只补齐当前功能

1. 首次交互安装时，请在「轻量模型」「精细模型」「暂不下载」中选一项。向导不预选，只记录选择。选了模型后，首次打开并[接受协议](agreement.md#首次下载与跳过)即可核对清单。选「暂不下载」会跳过确认清单，不连接模型下载源。升级和静默安装跳过模型页，免安装版直接从设置开始。
2. 随时可在「设置 → 常用模型」选择或切换档位。两档都有面部精修、合照增强、智能选区和 MODNet 精细抠图。轻量模型另含 Lite 姿态和 QuickSRNet 超清。精细模型另含 Heavy 姿态、Real-ESRGAN 超清、NAFNet 降噪和 AI 匀肤。
3. 核对已安装项和待下载体积，点「下载所选模型」。只复用同一模型 ID 且校验通过的文件。假如只装过完整的轻量模型，切到精细模型时会保留原文件，复用两档共有的 4 个文件，另列出精细档的 4 个缺项。已装 Lite 姿态不会抵扣 Heavy 姿态。
4. 关闭面板后下载继续。点「取消下载」停止这一组的传输并保留已下载部分。再次打开时，可按提示点「继续下载」或「重试下载」。不支持续传的来源可能重新传输整个文件。页面会列出缺少文件的总大小，已保留的部分单独显示。

只需某项功能时，在原工具的「准备模型」核对依赖后点「下载所需模型」。也可点「自定义或导入」逐项选择。例如没有「面部精修」也没有保存的人脸定位时，可悬停或用 Tab 聚焦「自然美肤」核对缺少的模型。点击原有的「启用人脸和五官调整」核对 3.6 MiB 下载量，再选下载或「暂不下载」。缺少合照增强时基础识别仍能使用，缺少智能选区时可继续手动液化。已有定位、蒙版和修补结果仍按项目读取。

### 自选、导入和移除

1. 打开「设置 → 高级设置 → 模型与算法」。在「算法选择」调整[各功能的首选方案](algorithms.md)，在「模型下载」管理文件。可以用快捷选择，也可以在单项右侧点击「下载」。勾选多项后点击「下载所选」。展开「来源与校验值」可查看文件名、来源顺序、许可和完整 SHA-256。
2. 单项下载时，点击「取消」保留有效断点，点击「继续」尝试恢复下载。显示「已安装」后即可离线使用。点击垃圾桶并确认可移除权重，已保存的人像定位、修补和蒙版仍可使用。再次计算时需要相应模型。AI 降噪和二倍超清每次导出都会重新推理，请保留照片使用的权重。
3. 离线安装时，从下方链接取得指定版本的原文件。用「导入文件夹」一次载入匹配清单的全部模型，跳过已安装的文件和子目录。也可用模型行的文件夹按钮只导入一个文件。请按清单改好文件名，单独补齐依赖。显示「已损坏」时可重试下载、导入或移除。新文件大小和 SHA-256 均匹配后才会替换损坏的托管文件。请勿解压 `.task`、重新导出 ONNX 或用同名其他版本替代。

**从共享库选择模型**　在「模型下载 → 模型共享库」浏览[共享索引](https://github.com/handsomer89/ImageStride-Hub)，或搜索完整的 `IS2.M.` 口令。点「前往模型管理」后，核对勾选的模型、依赖和体积，再点「下载所选」。共享索引只能指向当前版本清单里已有的模型，安装文件仍按下表的固定来源和摘要核验。

| 需要的功能 | 选择项 | 首次下载约需 |
| --- | --- | ---: |
| 五官与轻量身形定位 | 人像基础 | 9.1 MiB |
| 合照、小脸、精细姿态、AI 祛瑕与匀肤 | 人像精修 | 301.3 MiB |
| 头发、皮肤等分区选择和人物透明边缘 | 选区与换底，含智能选区和 MODNet | 40.3 MiB |
| 完整前景与随身物件 | 通用抠图（BiRefNet） | 467.0 MiB |
| 较小的前景分离模型 | 轻量抠图（BiRefNet Lite） | 109.2 MiB |
| 在照片上点击花束、飞鸟等物体建立选区 | 点击选物 · SAM 2.1 Hiera Small 两份组件 | 147.4 MiB |
| 只放大低清照片 | Real-ESRGAN 或 QuickSRNet | 4.6 或 5.0 MiB |
| AI 降噪 | DRUNet 或 NAFNet | 124.5 或 56.2 MiB |
| 人物匹配 | SFace 和面部精修 | 40.5 MiB |
| 光影与景深 | 按首选深度和抠图方案组合。空库以 FP32 或 FP16 深度搭配 MODNet 为例 | 119.2 或 72.0 MiB |
| 按当前方案 | 按各功能的首选项补齐依赖。右列按空库选精细模型或轻量模型、算法为「自动」计算 | 518.2 或 447.7 MiB |

体积按每组从空库开始计算。最后两项取决于算法偏好。「按当前方案」在手选「画质优先」时约 1028.8 MiB，手选「轻量优先」时约 77.1 MiB。已通过校验的文件可复用。「跨照片人物匹配」「合照增强」「AI 匀肤」「AI 祛瑕」在线下载时会同时选择「面部精修」。两种姿态模型都就绪时，算法「自动」优先使用所选档位的版本，也可在「算法选择 → 全身美型」中指定。安装 YuNet 后可在「人脸定位」选择「合照增强」。已有自定义算法偏好会保留。要恢复自动选择，打开「算法选择」并点「自动」。

### 只安装「点击选物」

两档常用模型都不包含「点击选物」。打开「设置 → 高级设置 → 模型与算法 → 模型下载」，点击「点击选物」再点「下载所选」。两条记录会一起勾选，编码器先安装，解码器随后安装。行内显示「下载两项」时也可直接安装整组。从需要点选的工具也能打开「准备模型」，点击「下载所需模型」一次补齐。

编码器分析画面，解码器结合点击位置生成选区。两个文件都显示「已安装」后才能点击选物。若只剩一项未安装，重新点「点击选物」会只勾选缺少的文件。离线安装可把下表两份原文件放在同一文件夹中，再用「导入文件夹」一起校验。

该模型只负责圈选。比如想更换手中的花束，在「AI 生成 → 局部重绘」选择「点选物件」（W），先点花束，再用「加选」或「减选」（Alt + 单击）修正手部与花梗交界。边缘细碎、遮挡或透明材质容易误选，可用画笔修补。选物本身无需千问，执行生成式替换还需单独准备生成模型。只想手绘选区可以跳过这组下载。

## 单独准备生成模型

「常用模型」的两档清单和「按当前方案」只涉及常规视觉模型。千问引擎与权重单独准备，不随首次启动自动下载。只做传统修图和常规视觉处理可跳过这一步。

1. 在「设置 → 常用模型 → 生成模型」中阅读「引擎来源、许可与清理」和「查看许可与来源」。按硬件选择 NVIDIA CUDA、AMD ROCm、Intel XPU 或 CPU 兼容模式。软件负责[专用引擎](generation-runtime.md)的安装、校验和设备检查。不可用的设备或量化方式会置灰。
2. 在「设置 → 常用模型 → 模型存储位置」将千问目录设为存放权重的文件夹、ComfyUI 根目录或其 `models` 目录。旧版关联的可用目录会自动出现在这里，用户已选的位置优先。选择 Turbo INT8、标准 INT8 或实验性 Turbo INT4。若 INT4 主模型和编码器单独存放，可点「关联 INT4 文件夹」，继续共用 BF16 VAE。自备权重保持原位且只读。
3. 点击「校验已有文件」。确有缺口时，核对大小再点击下载。INT8 与 VAE 依次尝试魔搭、HF 镜像和 Hugging Face。两份社区 INT4 先试 HF 镜像，再试 Hugging Face。新增下载量需再次点击确认。应用自管的生成权重默认放在 `userData\diffusion`，另见[文件、摘要与实测范围](qwen-weights.md)。

## 视觉模型下载、直连和手动校验

- MediaPipe 四份模型依次尝试魔搭、HF 镜像、Google 原始文件。MODNet、BiRefNet 的两个版本与两种场景深度文件依次尝试魔搭、HF 镜像和 Hugging Face。YuNet、SFace、SAM 2.1 的两份文件、Real-ESRGAN、DRUNet 和 NAFNet 先试 HF 镜像，再试 Hugging Face。QuickSRNet 先试 GH-Proxy 的固定原件地址，再试 GitHub Release 原始文件。匀肤和祛瑕走魔搭的版本地址与固定文件修订地址。这两个入口都依赖魔搭。镜像可重定向至上游数据分发节点，不能保证每次都在境内完成传输。
- 默认使用独立的 Node HTTPS 连接，忽略 `HTTP_PROXY`、`HTTPS_PROXY`、`ALL_PROXY` 和 `NODE_USE_ENV_PROXY`。这能避开应用层代理。**系统级 VPN、TUN 或路由规则仍可能接管直连流量**。必须避免消耗 VPN 流量时，建议改用已核对的本地文件导入。
- 「常用模型」和「准备模型」使用直连。如需通过系统代理重试，可点「自定义或导入」进入「模型下载」，下载失败后勾选「直连全部失败后允许系统代理」。「模型下载」与「生成模型」分别控制代理重试，默认关闭。勾选相关选项后仍会先尝试全部直连地址，均失败后才通过独立的 Electron 临时会话按系统代理设置重试。该会话不使用浏览器的登录 Cookie。
- 超过 18 秒没有进展会中止当前请求。还有候选来源且剩余超过 256 KiB 时，连续 20 秒平均速度低于 32 KiB/s 会尝试下一来源。视觉模型的断点续传取决于服务器支持。只有返回的字节范围与本地断点、文件末尾和清单总长完全吻合时才会追加。服务器改发完整文件时，在收到第一段有效数据后从头写入。
- 下载中断不会直接启用暂存文件。文件完整后先核对长度和 SHA-256，再改名并复核。校验失败时可能需要从头重新下载该文件。千问文件另有[逐项下载量限制](../desktop/generation/weights/transfer.cjs)。下载器仅访问清单中的 HTTPS 地址和允许的重定向。部分镜像地址使用 `main`，文件内容仍按固定字节数和 SHA-256 校验。详见[清单](../desktop/models/manifest.cjs)、[网络策略](../desktop/models/transport.cjs)和[缓存实现](../desktop/models/store.cjs)。
- 默认 Windows 用户目录为 `%APPDATA%\ImageStride\models`。自定义配置目录时，以 Electron 的 `userData\models` 为准。以下 PowerShell 命令只读取本地文件，结果可与模型中心及下方声明对照。

```powershell
Get-ChildItem -LiteralPath "$env:APPDATA\ImageStride\models" -File |
  Get-FileHash -Algorithm SHA256 |
  Format-List Path, Hash
```

## 文件与上游依据

表中链接指向固定文件、对应模型卡或仓库文件清单。每份文件的完整 SHA-256、原作者与版本另见 [MediaPipe 四项声明](../third_party/mediapipe/NOTICE.md)及[其余 15 项声明](../third_party/vision-models/NOTICE.md)。镜像提交号与原仓库可能不同，校验对象为完整文件内容。

| 功能和 ID | 来源与固定版本 | 本地文件 | 字节数 | 权重许可 |
| --- | --- | --- | ---: | --- |
| 面部精修 `face` | [Google Face Landmarker · float16/1](https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task) | `face_landmarker.task` | 3,758,596 | Apache-2.0 |
| 合照增强 `yunet` | [OpenCV YuNet · 2023mar](https://huggingface.co/opencv/face_detection_yunet/blob/3cc26e7f1014a5ee5d74a42acee58bafc9d0a310/face_detection_yunet_2023mar.onnx) | `face_detection_yunet_2023mar.onnx` | 232,589 | MIT |
| 全身美型 · 轻量 `pose-lite` | [Google Pose Landmarker Lite · float16/1](https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task) | `pose_landmarker_lite.task` | 5,777,746 | Apache-2.0 |
| 全身美型 · 精细 `pose-heavy` | [Google Pose Landmarker Heavy · float16/1](https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_heavy/float16/1/pose_landmarker_heavy.task) | `pose_landmarker_heavy.task` | 30,664,242 | Apache-2.0 |
| 智能选区 `segment` | [Google Selfie Multiclass · float32/1](https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/1/selfie_multiclass_256x256.tflite) | `selfie_multiclass_256x256.tflite` | 16,371,837 | Apache-2.0 |
| 点击选物 · 编码器 `sam-encoder` | [SAM 2.1 Hiera Small 编码器](https://huggingface.co/agriggio/smart-onnx-models/blob/147fac7377264ca3a8942e681b8016a74d7d93bf/sam2.1_hiera_small_encoder.onnx) | `sam2.1_hiera_small_encoder.onnx` | 138,018,779 | Apache-2.0 |
| 点击选物 · 解码器 `sam-decoder` | [SAM 2.1 Hiera Small 解码器](https://huggingface.co/agriggio/smart-onnx-models/blob/147fac7377264ca3a8942e681b8016a74d7d93bf/sam2.1_hiera_small_decoder.onnx) | `sam2.1_hiera_small_decoder.onnx` | 16,508,159 | Apache-2.0 |
| 精细抠图 `matte` | [Xenova MODNet · onnx/model.onnx](https://huggingface.co/Xenova/modnet/blob/fa2fa546052fba4c08921230a26cc69a333fca12/onnx/model.onnx) | `modnet.onnx` | 25,888,640 | Apache-2.0 |
| 通用抠图 `biref` | [BiRefNet FP16](https://huggingface.co/onnx-community/BiRefNet-ONNX/blob/534d3c82d3bb8b2f0867db6dfbc3a525b8e42f67/onnx/model_fp16.onnx) | `birefnet_fp16.onnx` | 489,666,272 | [MIT](https://huggingface.co/onnx-community/BiRefNet-ONNX) |
| 轻量抠图 `biref-lite` | [BiRefNet Lite FP16](https://huggingface.co/onnx-community/BiRefNet_lite-ONNX/blob/de15b22ba131738a16dff04aab8bdf8dc32e3ac1/onnx/model_fp16.onnx) | `birefnet_lite_fp16.onnx` | 114,538,221 | [MIT](https://huggingface.co/onnx-community/BiRefNet_lite-ONNX) |
| AI 超清 `detail` | [Qualcomm Real-ESRGAN-General-x4v3.onnx](https://huggingface.co/qualcomm/Real-ESRGAN-General-x4v3/blob/8afb649e7a9db2636188a040918af9811593b98e/Real-ESRGAN-General-x4v3.onnx) | `realesr_general_x4v3.onnx` | 4,872,481 | BSD-3-Clause |
| AI 匀肤 `smooth` | [魔搭 iic 人像美肤 · v1.0.4](https://www.modelscope.cn/models/iic/cv_unet_skin_retouching_torch/files?Revision=v1.0.4) | `pytorch_model.pt` | 53,646,276 | Apache-2.0 |
| AI 祛瑕 `abpn` | [魔搭 iic 人像美肤 · v1.0.4](https://www.modelscope.cn/models/iic/cv_unet_skin_retouching_torch/files?Revision=v1.0.4) | `joint_20210926.pth` | 227,618,450 | Apache-2.0 |
| 人物匹配 `sface` | [OpenCV SFace](https://huggingface.co/opencv/face_recognition_sface/tree/89e1f6f89ab68a12ab974b5b65162abf464a461f) | `face_recognition_sface_2021dec.onnx` | 38,696,353 | Apache-2.0 |
| 场景深度 `depth-full` | [Depth Anything V2 Small FP32](https://huggingface.co/onnx-community/depth-anything-v2-small/blob/4472b7362082ad9968fee890ca0f1e5aca36b93d/onnx/model.onnx) | `depth_anything_v2_small.onnx` | 99,060,839 | Apache-2.0 |
| 场景深度 `depth` | [Depth Anything V2 Small FP16](https://huggingface.co/onnx-community/depth-anything-v2-small/blob/4472b7362082ad9968fee890ca0f1e5aca36b93d/onnx/model_fp16.onnx) | `depth_anything_v2_small_fp16.onnx` | 49,642,442 | Apache-2.0 |
| AI 降噪 `drunet` | [DRUNet Color](https://huggingface.co/synthscript/drunet-color-onnx/tree/a2b9fccfa27b197f44a3876c567f5e48970c44a7) | `drunet_color.onnx` | 130,589,232 | MIT |
| AI 降噪 `denoise` | [NAFNet SIDD](https://huggingface.co/tomfl/obscura-models/tree/d55684db2a6d43c29bed6223c6bbf0fb11bbcdae) | `nafnet-sidd-w32-fp16.onnx` | 58,957,563 | MIT |
| AI 超清 `quick` | [AIMET QuickSRNet Large](https://github.com/quic/aimet-model-zoo/releases/tag/phase_2_january_artifacts) | `quicksrnet_large_4x_checkpoint_float32.pth.tar` | 5,259,689 | BSD-3-Clause |

### 实际用途与限制

- [人物匹配](matching.md)和[本地降噪](neural-denoise.md)列出 SFace 与 DRUNet 的训练数据授权注意事项。表中许可依据模型卡和上游声明，未另行确认商业训练数据权限。
- [光影重塑](lighting.md)和[镜头虚化](lens.md)使用 [Depth Anything V2 Small](https://github.com/DepthAnything/Depth-Anything-V2#license)。其他尺寸的模型可能采用不同许可。

- [面部关键点](https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker)用于五官和轮廓定位。[YuNet](yunet.md)为远景或多人照片提供额外候选区域，候选框需要通过面部网格复核才能精修。遮挡和模糊仍可能造成漏检。
- 两种[姿态模型](https://ai.google.dev/edge/mediapipe/solutions/vision/pose_landmarker)均提供 33 个关键点。上游模型卡主要面向单人、头部可见的场景，多人和远景结果需人工复核。应用不以这些结果进行身份识别、监控或安全决策。
- [Selfie Multiclass](https://huggingface.co/litert-community/MediaPipe-ImageSegmenter-Selfie-Multiclass)区分背景、头发、身体皮肤、脸部皮肤、衣物和配饰。[MODNet](https://github.com/ZHKKKe/MODNet#license)估计人物透明度。BiRefNet 通用版与轻量版分离前景，两者在上游的文件名都是 `onnx/model_fp16.onnx`，从文件夹导入前请分别改成表中的本地文件名。发丝、纱裙与手持物需要放大复核。
- [AI 超清](detail.md)使用 [Real-ESRGAN v0.2.5.0](https://github.com/xinntao/Real-ESRGAN/releases/tag/v0.2.5.0)的通用网络或 [QuickSRNet](https://github.com/quic/aimet-model-zoo/tree/develop/aimet_zoo_torch/quicksrnet)。模型原生输出四倍，按块降采样至二倍后合成。纹理、睫毛和细字可能出现推测细节。
- [魔搭模型卡](https://www.modelscope.cn/models/iic/cv_unet_skin_retouching_torch/summary)介绍的美肤工作流含多个组件。ImageStride 只取混合图层预测、局部瑕疵检测和修补三个网络，使用本地关键点裁切和保护蒙版。未引入其 RetinaFace 检测器和独立皮肤分割美白流程。`abpn` 是本项目的祛瑕文件 ID，不能据此推断已复现 [ABPN 论文](https://openaccess.thecvf.com/content/CVPR2022/papers/Lei_ABPN_Adaptive_Blend_Pyramid_Network_for_Real-Time_Local_Retouching_of_CVPR_2022_paper.pdf)的完整方法。小脸可能效果有限，痣、雀斑和细小饰品请对照原片复查。

### 代码、权重与分发

[运行库声明](../THIRD_PARTY_NOTICES.md)分别说明 MediaPipe Tasks Vision、ONNX Runtime 和 DirectML 条款。模型卡和上游仓库单独给出权重许可。安装包包含 [MediaPipe 许可](../third_party/mediapipe/LICENSE)、[YuNet 许可](../third_party/vision-models/LICENSE.yunet)、[Real-ESRGAN 许可](../third_party/vision-models/LICENSE.realesrgan)和 [Apache License 2.0](../third_party/vision-models/LICENSE.apache)。重新分发时应保留适用的版权、许可及免责声明，并标明修改。模型权重的许可不能推及上游训练集、样片或其他独立资源。

## 开发者离线复验

运行 `npm run models` 只列出视觉模型 ID 和体积。需要测试时可显式运行 `npm run models -- face pose-lite` 准备人像基础，或运行 `npm run models -- sam-decoder` 依次准备点击选物的编码器和解码器。工具仅直连并写入仓库下的 `.local/models/`。此目录与已安装应用的个人模型库相互独立。不要将下载文件或带权重的图提交到 Git。

维护 [QuickSRNet 模板](../scripts/models/build_quick.py)时，使用 ONNX 1.19.1 和命令 `python scripts/models/build_quick.py .local/models/quicksrnet_large_4x_checkpoint_float32.pth.tar`。脚本核对训练文件，再按已知张量名读取 28 组原始字节，不执行归档中的 pickle。

仅在维护美肤网络模板时需要 [build_retouch.py](../scripts/models/build_retouch.py) 和 Python 环境。脚本按已验证的 PyTorch 2.11、ONNX 1.19.1 与 NumPy 组合编写。以下命令读取事先核对过的原始文件，并重建 `desktop/ai/abpn/` 中的三个 JSON 模板。普通安装、推理与打包都不需要执行它们。

```powershell
python scripts/models/build_retouch.py .local/models/pytorch_model.pt
python scripts/models/build_retouch.py .local/models/joint_20210926.pth
```

脚本先核对 SHA-256，再以 `weights_only=True` 和 CPU 模式读取模型。生成文件只含图结构、固定算子参数、张量偏移及校验值。桌面端用[本地装配代码](../desktop/ai/abpn/index.cjs)从已验证的原件按范围读取浮点张量，在内存组装 ONNX 并校验整图。运行时不执行 pickle、下载的 Python 代码或模型仓库脚本。
