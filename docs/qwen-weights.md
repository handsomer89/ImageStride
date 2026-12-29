# 本机复用和下载千问图像权重

[返回首页](../README.md) · [视觉模型与生成模型](model-sources.md) · [生成模型清单](../desktop/generation/catalog.cjs) · [本地权重服务](../desktop/generation/assets.cjs) · [第三方声明](../THIRD_PARTY_NOTICES.md)

**本版 ImageStride 与千问权重分别授权，使用时需同时满足两者的条件。**

- ImageStride 自有内容采用 [CC BY-NC-SA 4.0](../LICENSE)，允许为非商业目的复制、分享和改编。请一并阅读[用户协议](../USER_AGREEMENT.txt)。
- Qwen-Image 2.1 [标准版](https://huggingface.co/Qwen/Qwen-Image-2.1/blob/main/LICENSE)及 [Turbo](https://huggingface.co/Qwen/Qwen-Image-2.1-Turbo/blob/main/LICENSE) 的公开授权仅限**非商业研究或评估**。即使不收取费用，也要核对用途是否符合该范围。商业使用千问材料另需向模型方取得许可，联系 `model-business@notice.qwencloud.com`。更换精度或下载来源不会扩大授权。
- 在「生成模型」展开「查看许可与来源」，或在帮助中打开「千问 2.1 生成模型与授权」。安装目录 `resources/licenses/qwen-image/` 随附[协议原文](../third_party/qwen-image/LICENSE)、[署名文件](../third_party/qwen-image/Notice)及[授权说明](../third_party/qwen-image/NOTICE.md)。再分发相关材料前请核对协议第 3、4 条。

## 准备本机运行环境

千问生成仅在 Windows 桌面版提供。在「设置 → 常用模型 → 生成模型」分别准备**本地生成引擎**和**千问权重**。引擎包含执行程序与计算库，权重决定模型版本。仅做人像精修、选区、降噪或超清时，用[常规视觉模型](model-sources.md)即可。

1. 在「生成设备」查看本机选项。支持的 NVIDIA 显卡优先使用 CUDA。AMD ROCm 和 Intel XPU 还要符合当前引擎对 Windows 版本、型号、驱动和算子的要求。CPU 兼容模式速度较慢，可在没有兼容显卡时尝试。常规 AI 支持 DirectML 核显，不代表同一核显也能运行千问。
2. 查看「引擎来源、许可与清理」，核对本次下载量和安装临时空间，点「安装生成引擎」或按提示进行离线安装。软件在自己的目录管理固定版本的运行库，无需选择系统 Python、现有 ComfyUI 环境或启动外部服务。已有的外部权重目录仍可只读关联。[引擎管理说明](generation-runtime.md)
3. 启用前会用小规模运算检查设备和量化算子，检查本身不加载千问权重。无可用方案的设备会置灰，部分精度不可用时可选择兼容方案。只有选定的引擎、精度和对应的三份权重都就绪时才能生成。已有引擎可在设备列表切换，重新检查后以页面显示为准。

## 准备模型

初始首选 Turbo INT8。设备不支持原方案时，应用会在兼容性检查后尝试改选可用精度。选中方案卡可查看所需组件和缺口，点「设为默认」可更改首选。切换和关联目录本身不触发权重下载。每套只需三份文件。下表只统计权重的磁盘占用。

| 方案 | 主模型 | Qwen3-VL 8B 编码器 | 含 BF16 VAE 的磁盘占用 | 采样 |
| --- | --- | --- | ---: | --- |
| Turbo INT8（默认） | INT8 ConvRot | INT8 ConvRot | 16.10 GiB | 固定 8 步，CFG 1 |
| Turbo INT4（实验） | 社区 INT4 ConvRot | 社区 INT4 ConvRot | 10.45 GiB | 固定 8 步，CFG 1 |
| 标准 INT8 | INT8 ConvRot | INT8 ConvRot | 16.10 GiB | 默认 25 步，可调 |

引擎能通过算子检查，并不保证能完成指定分辨率的生成。硬件覆盖范围见[引擎与设备](generation-runtime.md#如何选设备)。[历史 CUDA 对照](qwen-low-memory.md#历史-cuda-对照)保留了同一台设备上 INT8、INT4 与分段载入的效果和显存差异。

Turbo INT4 需要 `convrot_w4a4` 支持。若当前设备仅通过 INT8 检查，改选可用的 INT8 方案。可先用「设置 → 高级设置 → 节省资源」和 512 档试修。

INT4 权重来自社区，沿用 Turbo 采样时间表，注意力前缀缓存仍使用 INT8。文件变小不保证运行更快，也不保证能在特定容量的显卡上完成。画幅、参考图数量、解码和采样缓存都会影响显存峰值。对比时固定输入、参考图、提示词、画幅和种子，分别查看五官、发丝、衣服纹理与中文文字，记录首张与连续生成的耗时和显存峰值。参见[连续生成时的权重复用](generation-cache.md)。

## 选择已有千问权重

在「设置 → 常用模型 → 存储管理」更改「千问生成模型」。可直接选权重平铺的文件夹，也可选择下列结构的 `models` 目录或直接包含它的上一级。只在此处设置主目录。仅检查指定位置和兼容旧版所需的目录，不扫描其他磁盘，也不会运行目录中的 Python 或节点。已有的自备权重只读。

升级时，若未在新版设置过位置，软件会自动沿用旧版关联的 ComfyUI 模型目录。它必须包含名称和大小符合清单的文件，并可安全读写。原默认目录中已有的组件仍可补齐缺项。升级无需复制文件或联网，使用前仍要校验内容。旧盘暂时离线或只读时，下载仍放在默认目录，可读取的旧文件仍能复用。重新启动时会重试。

「不迁移」保留旧目录中的全部文件。「迁移模型」只迁移缺项，先核对目标文件，再保存新位置，最后删除旧位置中已确认的托管副本，包括与目标相同的文件。两种选择都不会自动下载或移动生成引擎。

```text
models/
  diffusion_models/
    qwen_image_2.1_turbo_int8_convrot.safetensors
    qwen_image_2.1_turbo_int4_convrot.safetensors
    qwen_image_2.1_int8_convrot.safetensors
  text_encoders/
    qwen3vl_8b_int8_convrot.safetensors
    qwen3vl_8b_int4_convrot.safetensors
  vae/
    qwen_image_2.1_vae_bf16.safetensors
```

- 每套只选一个扩散模型，配同精度的编码器和共用的 [Comfy-Org BF16 VAE](https://huggingface.co/Comfy-Org/Qwen-Image-2.1)。无需下载 9B 提示词增强模型。
- 两种 INT8 方案共用编码器，互换时只需再准备约 6.76 GiB 的主模型。若已安装 INT8 方案，增装实验版需要两份 INT4 文件，共约 9.82 GiB。全部六个文件约 32.68 GiB。
- 列表发现文件后先按名称和大小判断。首次使用前在本机逐份读取并核对完整 SHA-256。首次校验可能需要等待。当前进程后续使用未变的文件时可复用校验结果。文件被替换、修改或删除后，程序会重新检查。校验失败不会交给推理引擎。
- ComfyUI 标准子目录和 INT4 补充文件夹只读，允许 Comfy Desktop 为磁盘缓存建立的普通文件硬链接。程序只检查指定的文件名，不枚举自定义节点、历史、输入输出照片和工作流。在选为千问位置的目录顶层，应用可以下载缺项，但不会覆盖或删除原有的自备权重。目录联接、文件符号链接或网络共享请改选真实本地目录。

## 已把 INT4 文件下载到其他位置

在「生成模型」中选择可用的「Turbo · INT4」，点「关联 INT4 文件夹」。千问模型目录和默认 INT8 方案都会保留。这个补充目录只读取下列两份权重，不读取其中的 VAE 或 INT8 文件。

| 组件 | 可直接放在所选文件夹内的文件 | 也支持的子目录 |
| --- | --- | --- |
| Turbo INT4 主模型 | `qwen_image_2.1_turbo_int4_convrot.safetensors` | `diffusion_models/` |
| INT4 编码器 | `qwen3vl_8b_int4_convrot.safetensors` | `text_encoders/` |

只补其中一份也可以。点击「校验已有文件」，程序在本机逐一核对 SHA-256。千问目录中已校验的组件仍可复用，包括 BF16 VAE。三项都可用后即可使用此方案，整个过程无需复制、移动或重新下载文件。

更换存放位置时点击「更换 INT4 文件夹」。若移动硬盘临时断开，重新连接后点击「重新检查生成环境」。点击「解除 INT4 关联」只清除补充目录设置，不会删除文件。

## 确认下载量和恢复中断

Windows 新安装默认将权重放在与 `app` 同级的 `diffusion`。只读位置和其他平台使用用户资料目录。升级保留旧版 `%APPDATA%\ImageStride\diffusion` 或已选目录。自选位置后，新下载写入所选目录顶层。自备文件和 INT4 补充目录只读。

1. 如果列表同时有「可校验」和缺失的文件，先点「校验已有文件」。这一步只读取本地文件。校验完成后，页面显示本方案还要下载的字节数，已保留的续传部分会从中扣除。
2. 点击下载后，程序逐份核对本次确认的大小与缓存盘可用空间。若文件被删除、校验失败或断点缩短，需要增加任一组件的下载量，程序会先暂停。核对更新后的大小，再点击下载。
3. 下载中断后可以继续。遇到不支持续传的来源，程序会优先保留已有部分并尝试其他来源。若必须重下整份文件，需要再次确认。取消发生在最终校验阶段时，点「校验并完成安装」即可离线检查完整暂存文件并安装。损坏的暂存文件不会触发自动重下。

页面统计的是程序需要接收的模型文件内容。连接握手、响应头、网络传输缓冲和底层重传也可能产生流量，运营商或 VPN 的统计可能不同。

## 释放应用缓存占用的磁盘空间

在「设置 → 常用模型 → 生成模型」选择方案，展开具体的文件名。只有 ImageStride 管理的文件会显示清理按钮。损坏的组件也可移除后再下载。若同时存在完整件和下载断点，可分别处理。

- 「移除本机组件」只删除该组件在应用缓存中的文件，保留未完成的下载。若没有其他可用副本，再次使用前需重新选择位置或下载。
- 「清理未完成下载」只删除所选组件的暂存文件，保留已安装的文件。清理后原来的下载进度无法恢复。

请先结束正在进行的生成、校验或下载。Windows 确认框会列出文件名、实际大小和依赖它的全部方案。两个 INT8 方案共用编码器，三个方案共用 VAE。默认选项为「取消」。确认后，程序会先释放驻留的生成引擎，再核对文件身份并永久删除选中的一份文件。若文件或目录已更换，需重新检查后再操作。

自备权重、INT4 补充文件夹、照片和生成结果均保留。要清理引擎占用，可在「引擎来源、许可与清理」里单独处理。

## 下载源与验证

- INT8 和 BF16 VAE 依次使用[魔搭 Comfy-Org 仓库](https://www.modelscope.cn/models/Comfy-Org/Qwen-Image-2.1/files)、[HF 镜像](https://hf-mirror.com/Comfy-Org/Qwen-Image-2.1)、[Hugging Face 原仓库](https://huggingface.co/Comfy-Org/Qwen-Image-2.1/tree/aacf31a6d48e707f352ecba714cee0680da3479b)。
- 两份 INT4 文件分别使用 [toxicdog 的 Turbo 主模型](https://huggingface.co/toxicdog/Qwen-Image-2.1-Turbo-INT4-ConvRot/tree/ff3c5cfb09e9c2fb7b6e2049539bc73ed28d7b10)和[同作者的编码器](https://huggingface.co/toxicdog/Qwen-Image-2.1-INT4ConvRot-ComfyUI/tree/24bc7ee4fa04a19a013df8d53f66d22f6e61dc0c)。两份都先尝试 HF 镜像，再直连 Hugging Face 社区仓库。使用前请一并核对社区说明和上游许可。

[固定权重清单](../desktop/generation/catalog.cjs)使用各仓库的修订号，核验标准为下表中的字节数和摘要。程序优先[直连](../desktop/models/transport.cjs)。勾选「引擎和模型直连失败后允许重试系统代理」后，直连来源均失败时才通过系统代理重试。系统级 VPN 或 TUN 仍可能接管网络路由。所需文件已在本机时，权重校验和读取可离线完成。

| 文件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| [Turbo INT8](https://huggingface.co/Comfy-Org/Qwen-Image-2.1/blob/aacf31a6d48e707f352ecba714cee0680da3479b/diffusion_models/qwen_image_2.1_turbo_int8_convrot.safetensors) | 7,256,787,829 | `8144a0182964aa8403ad6dbc011db837304167d235161b9aabaa8532e967314c` |
| [Turbo INT4（实验）](https://huggingface.co/toxicdog/Qwen-Image-2.1-Turbo-INT4-ConvRot/blob/ff3c5cfb09e9c2fb7b6e2049539bc73ed28d7b10/diffusion_models/qwen_image_2.1_turbo_int4_convrot.safetensors) | 3,666,512,176 | `1ea2e40d3cdac4eb06a05bcd0dbeaf67f131ba01d3ed0519708ca61a6efed29e` |
| [标准 INT8](https://huggingface.co/Comfy-Org/Qwen-Image-2.1/blob/aacf31a6d48e707f352ecba714cee0680da3479b/diffusion_models/qwen_image_2.1_int8_convrot.safetensors) | 7,256,783,064 | `cb74113cb03faecd79611b01fd7fd642f0aa60d6f0b95086abee214d75eaa57d` |
| [Qwen3-VL 8B INT8](https://huggingface.co/Comfy-Org/Qwen-Image-2.1/blob/aacf31a6d48e707f352ecba714cee0680da3479b/text_encoders/qwen3vl_8b_int8_convrot.safetensors) | 9,350,798,360 | `8bfd0f6e12abf2d2d697ecc888e5e90b0d6741d6708f05799f53afa560452e8f` |
| [Qwen3-VL 8B INT4（实验）](https://huggingface.co/toxicdog/Qwen-Image-2.1-INT4ConvRot-ComfyUI/blob/24bc7ee4fa04a19a013df8d53f66d22f6e61dc0c/text_encoders/qwen3vl_8b_int4_convrot.safetensors) | 6,880,836,952 | `e5487b6943ea47aafdf8a9cf5b26a34d548cdb641d14af1d2e1c1136910cab63` |
| [VAE BF16](https://huggingface.co/Comfy-Org/Qwen-Image-2.1/blob/aacf31a6d48e707f352ecba714cee0680da3479b/vae/qwen_image_2.1_vae_bf16.safetensors) | 675,509,688 | `bb21f7473051e1ac368515dd3f2e15cd44d7a11748ee8823e1ddca3e4876b7c9` |

## 复验

`node --experimental-strip-types --test tests/unit/qwenAssets.test.ts` 使用隔离小文件验证完整性、共享目录、逐项下载量、断点变化、忽略续传请求的下载源、校验中取消和切换模型，不下载权重。设置 `IMAGESTRIDE_QWEN_TEST_MODELS` 为已准备好 Turbo、编码器与 VAE 的本地模型库，可追加完整只读校验。

验证下载源时，先检查是否能按字节范围返回正确的文件位置和总长度。部分内容可读取只说明服务支持该请求。完成下载或关联本机文件后，仍需按上表核对完整长度与 SHA-256。首次完整校验可能较慢，同一进程可复用未变化文件的校验结果。
