# 本机复用和下载千问图像权重

[返回首页](../README.md) · [视觉模型与生成模型](model-sources.md) · [生成模型清单](../desktop/generation/catalog.cjs) · [本地权重服务](../desktop/generation/assets.cjs) · [第三方声明](../THIRD_PARTY_NOTICES.md)

**本版 ImageStride 与千问权重分别授权，使用时需同时满足两者的条件。**

- [ImageStride 个人非商业使用许可协议 1.0](../LICENSE)提供自然人个人非商业使用许可。未经作者事先单独书面许可，不能用本软件接单、收费修图或进行公司内部生产。机构部署也须另获授权。请一并阅读[用户协议](../USER_AGREEMENT.txt)。
- Qwen-Image 2.1 [标准版](https://huggingface.co/Qwen/Qwen-Image-2.1/blob/main/LICENSE)及 [Turbo](https://huggingface.co/Qwen/Qwen-Image-2.1-Turbo/blob/main/LICENSE) 的公开授权仅限**非商业研究或评估**。即使是个人免费使用，也要核对用途是否符合该范围。商业使用千问材料另需向模型方取得许可，联系 `model-business@notice.qwencloud.com`。更换精度或下载来源不会扩大授权。
- 在「生成模型」展开「查看许可与来源」，或在帮助中打开「千问 2.1 生成模型与授权」。安装目录 `resources/licenses/qwen-image/` 随附[协议原文](../third_party/qwen-image/LICENSE)、[署名文件](../third_party/qwen-image/Notice)及[授权说明](../third_party/qwen-image/NOTICE.md)。再分发相关材料前请核对协议第 3、4 条。

## 准备本机运行环境

千问生成仅在 Windows 桌面版提供。安装包附带本项目的[适配器](../desktop/generation/qwen_worker.py)，生成权重、ComfyUI、Python 和 CUDA 版 PyTorch 需要另行准备。视觉模型安装页中的[常规视觉权重](model-sources.md)和 ONNX Runtime 不能代替这套环境。

1. 进入「模型与算法 → 生成模型」。若未识别到环境，点击「选择运行环境」，选择可信的 ComfyUI 安装目录或 NVIDIA 便携版根目录。适配器将使用该目录对应的 Python 和 ComfyUI 核心，无需预先启动 ComfyUI。仅选择可信安装，不加载第三方节点。
2. 各方案均需支持 BF16 的 NVIDIA 显卡、CUDA 版 PyTorch 和千问 2.1 节点。检测到目录只表示找到了[对应的文件和解释器](../desktop/generation/runtime.cjs)。生成时还会检查 CUDA、BF16 支持，实验性 INT4 会进一步检查 ConvRot W4A4 布局。更新运行环境后点击「重新检查生成环境」。
3. 若只需人像精修、选区、照片降噪或超清，可直接使用[视觉模型](model-sources.md)。这些功能无需安装千问或 ComfyUI。

## 准备模型

默认使用 Turbo INT8。点击方案卡片可查看所需组件和缺口，点击「设为默认」才会更改首选项。选择方案、切换默认值和关联模型库都不会自动下载。每套只需三份文件。下表的大小不含运行环境、暂存文件、内存和显存。

| 方案 | 主模型 | Qwen3-VL 8B 编码器 | 含 BF16 VAE 的磁盘占用 | 采样 |
| --- | --- | --- | ---: | --- |
| Turbo INT8（默认） | INT8 ConvRot | INT8 ConvRot | 16.10 GiB | 固定 8 步，CFG 1 |
| Turbo INT4（实验） | 社区 INT4 ConvRot | 社区 INT4 ConvRot | 10.45 GiB | 固定 8 步，CFG 1 |
| 标准 INT8 | INT8 ConvRot | INT8 ConvRot | 16.10 GiB | 默认 25 步，可调 |

**本次实测范围**　在一台配备 NVIDIA GeForce RTX 5070 Ti 的 Windows 电脑上，已用 INT4 主模型、INT4 编码器和 BF16 VAE 完成生成。双 INT4 在其他硬件上尚未实测，不能据此保证 8 GB 或 12 GB 显卡可用。标准版 INT8 的生成流程尚未实机验证。

Turbo INT4 需要支持 `convrot_w4a4` 的 ComfyUI 和 comfy-kitchen。本版适配参考 ComfyUI 0.49.3。环境不兼容时可更新环境或手动切回 Turbo INT8。尝试较小画幅时，可先开启「节省显存」，以 768 像素试修。

INT4 权重来自社区，沿用 Turbo 采样时间表，注意力前缀缓存仍使用 INT8。文件变小不保证运行更快，也不保证能在特定容量的显卡上完成。画幅、参考图数量、解码和采样缓存都会影响显存峰值。对比时固定输入、参考图、提示词、画幅和种子，分别查看五官、发丝、衣服纹理与中文文字，记录首张与连续生成的耗时和显存峰值。参见[连续生成时的权重复用](generation-cache.md)。

## 只读复用已有模型库

自动查找优先检查当前运行环境的 `models` 和 Comfy Desktop 的 `ComfyUI-Shared/models`，再检查用户目录、缓存所在盘和 Windows 的 C、D、E、F 盘常用安装位置。切换环境或点击「重新检查生成环境」会重新查找。也可点击「复用已有模型库」，选择下列结构的 `models` 文件夹。手选模型库后会保留所选目录，取消关联后不会自动恢复。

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
- 外部模型库为只读，允许 Comfy Desktop 为磁盘缓存建立的普通文件硬链接。程序只检查指定的文件名，不枚举自定义节点、历史、输入输出照片和工作流。不会向外部库复制、覆盖或删除模型。目录联接、文件符号链接或网络共享请改选真实本地目录。

## 已把 INT4 文件下载到其他位置

在「生成模型」中选择「Turbo · INT4」，点击「关联 INT4 文件夹」。已有的 ComfyUI 主模型库和默认 INT8 方案都会保留。这个补充目录只读取下列两份权重，不读取其中的 VAE 或 INT8 文件。

| 组件 | 可直接放在所选文件夹内的文件 | 也支持的子目录 |
| --- | --- | --- |
| Turbo INT4 主模型 | `qwen_image_2.1_turbo_int4_convrot.safetensors` | `diffusion_models/` |
| INT4 编码器 | `qwen3vl_8b_int4_convrot.safetensors` | `text_encoders/` |

只补其中一份也可以。点击「校验已有文件」，程序在本机逐一核对 SHA-256。主模型库或软件缓存中已校验的组件仍可复用，包括 BF16 VAE。三项都可用后即可使用此方案，整个过程无需复制、移动或重新下载文件。

更换存放位置时点击「更换 INT4 文件夹」。若移动硬盘临时断开，重新连接后点击「重新检查生成环境」。点击「解除 INT4 关联」只清除补充目录设置，不会删除文件。主模型库旁的「取消关联」单独管理主库，解除主库后应确认 VAE 仍然可用。

## 确认下载量和恢复中断

应用下载的权重存放在 Electron 用户数据目录的 `diffusion` 子目录，Windows 默认路径为 `%APPDATA%\ImageStride\diffusion`。在外部模型库或 INT4 补充目录中找到的文件保持原位。下载器只向应用自管目录写入。

1. 如果列表同时有「可校验」和缺失的文件，先点「校验已有文件」。这一步只读取本地文件。校验完成后，页面显示本方案还要下载的字节数，已保留的续传部分会从中扣除。
2. 点击下载后，程序逐份核对本次确认的大小与缓存盘可用空间。若文件被删除、校验失败或断点缩短，需要增加任一组件的下载量，程序会先暂停。核对更新后的大小，再点击下载。
3. 下载中断后可以继续。遇到不支持续传的来源，程序会优先保留已有部分并尝试其他来源。若必须重下整份文件，需要再次确认。取消发生在最终校验阶段时，点「校验并完成安装」即可离线检查完整暂存文件并安装。损坏的暂存文件不会触发自动重下。

页面统计的是程序需要接收的模型文件内容。连接握手、响应头、网络传输缓冲和底层重传也可能产生流量，运营商或 VPN 的统计可能不同。

## 释放应用缓存占用的磁盘空间

在「模型与算法 → 生成模型」选择方案，展开具体的文件名。只有 ImageStride 专用下载目录中的普通文件会显示清理按钮。若同时存在完整件和下载断点，可分别处理。

- 「移除本机组件」只删除该组件在应用缓存中的文件，保留未完成的下载。若没有其他可用副本，再次使用前需要重新关联或下载。
- 「清理未完成下载」只删除所选组件的暂存文件，保留已安装的文件。清理后原来的下载进度无法恢复。

请先结束正在进行的生成、校验或下载。Windows 确认框会列出文件名、实际大小和依赖它的全部方案。两个 INT8 方案共用编码器，三个方案共用 VAE。默认选项为「取消」。确认后，程序会先释放驻留的生成引擎，再核对文件身份并永久删除选中的一份文件。若文件或目录已更换，需重新检查后再操作。

ComfyUI 主模型库、INT4 补充文件夹、照片和生成结果不在清理范围内。解除外部目录关联也不会删除其中的文件。

## 下载源与验证

- INT8 和 BF16 VAE 依次使用[魔搭 Comfy-Org 仓库](https://www.modelscope.cn/models/Comfy-Org/Qwen-Image-2.1/files)、[HF 镜像](https://hf-mirror.com/Comfy-Org/Qwen-Image-2.1)、[Hugging Face 原仓库](https://huggingface.co/Comfy-Org/Qwen-Image-2.1/tree/aacf31a6d48e707f352ecba714cee0680da3479b)。
- 两份 INT4 文件分别使用 [toxicdog 的 Turbo 主模型](https://huggingface.co/toxicdog/Qwen-Image-2.1-Turbo-INT4-ConvRot/tree/ff3c5cfb09e9c2fb7b6e2049539bc73ed28d7b10)和[同作者的编码器](https://huggingface.co/toxicdog/Qwen-Image-2.1-INT4ConvRot-ComfyUI/tree/24bc7ee4fa04a19a013df8d53f66d22f6e61dc0c)。两份都先尝试 HF 镜像，再直连 Hugging Face 社区仓库。使用前请一并核对社区说明和上游许可。

[固定清单](../desktop/generation/catalog.cjs)使用各仓库的修订号，核验标准为下表中的字节数和摘要。程序优先[直连](../desktop/models/transport.cjs)。只有在「生成模型」勾选「直连全部失败后允许重试系统代理」，并且直连来源均失败时，才通过系统代理重试。系统级 VPN 或 TUN 仍可能接管网络路由。共享库已满足需求时，整个校验和读取过程离线完成。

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

此前在 Windows 上对三份 INT8 权重与 BF16 VAE 分别从魔搭和 HF 镜像请求末尾 4 KiB，八次均收到包含正确位置和总大小的 HTTP 206 响应。Turbo INT8、INT8 编码器和 VAE 的末尾分片与本机文件逐字节一致，三份文件的完整 SHA-256 也与上游一致。三份校验约 6.4 秒，同一进程再次检查约 5 毫秒，未向共享库或专用缓存写入副本。标准版只核对了上游元数据和末尾片段，未为测试重新下载全量文件。上述结果不包含 INT4，速度与可访问性取决于设备和当时网络。
