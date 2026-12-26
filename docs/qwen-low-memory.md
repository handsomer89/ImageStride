# Qwen-Image 2.1 Turbo 的低显存方案

[现有权重管理](qwen-weights.md) · [生成式修图模型选型](generative-models.md) · [随附许可](../third_party/qwen-image/LICENSE)

2026 年 12 月 26 日，Windows x64。保留了已有 Turbo INT8 和 BF16 VAE，另下载并校验了社区版 W4A4 主模型和编码器。两套均已用本机 CUDA 做过生成和编辑验收。W4A8、NVFP4、GGUF、Nunchaku 与 OpenVINO 仅作资料或文件头比较。

**先选档，再看实测。** 默认保留 Turbo INT8。[第三方 Turbo INT4 ConvRot](https://huggingface.co/toxicdog/Qwen-Image-2.1-Turbo-INT4-ConvRot) 可在「模型与算法 → 生成模型」选择。已有 INT8 的用户可单独「关联 INT4 文件夹」，无需搬动原模型库。在小显存设备上先选「设置 → 性能 → 节省资源」和 512 档，并开启生成窗口的「节省显存」。未在真实 8 GB 或 12 GB 显卡上验收。

### 同一张透明衣物输入

RTX 5070 Ti 16 GB，系统内存 32 GB。固定 768 × 512 的同一透明衣物图层、换蓝色指令、种子 42、Turbo 8 步。每一行重启推理进程后再连续运行同一任务。耗时含本机引擎初始化及推理，不含初次文件摘要校验和最终合成。显存值为第一轮 PyTorch 分配峰值，未计驱动、系统桌面、其他应用和 CUDA 上下文。首张为进程冷启动，操作系统文件缓存可能已经预热。

| 主模型和编码器 | 调度 | 首张 | 紧接的第二张 | 分配峰值 |
| --- | --- | ---: | ---: | ---: |
| INT8 | 允许短时驻留显卡 | 33.2 秒 | 8.9 秒 | 9.64 GiB |
| INT4 | 允许短时驻留显卡 | 19.3 秒 | 4.9 秒 | 11.17 GiB |
| INT4 | 分段使用 GPU、保留内存缓存 | 19.9 秒 | 5.9 秒 | 7.39 GiB |
| INT4 | 用 CPU 编码，GPU 采样与解码 | 69.8 秒 | 57.3 秒 | 3.75 GiB |

这些是调度实验的单次读数。最后一行刻意保留了内存缓存以隔离编码速度，产品的「节省资源」会在任务结束后退出进程。显存宽松时，体积较小的权重有机会同时留在显卡上，峰值反而可能更高。「均衡」分段加载时，工作进程根据真实可用显存、权重体积、临时张量和预留空间决定是否用显卡编码。余量紧张或启用「节省资源」的默认分段设置时走 CPU 编码，保留 CUDA 采样。3.75 GiB 不能推导出 4 GB、8 GB 显卡一定可用。

桌面窗口的[精度对比测试](../tests/desktop/generation-precision.mjs)另用「服装换色」和 768 档验证模型关联、分段开关、选区外保护及界面返回值。该档位按比例和像素面积计算实际采样尺寸，和上表直接传入 768 × 512 的实验分开记录。

| 窗口配置 | 首轮与最终包单次推理 | 两轮显存分配峰值 |
| --- | ---: | ---: |
| Turbo INT8 · 768 | 31.9 秒、31.1 秒 | 9.68 GiB |
| Turbo INT4 · 768 | 26.4 秒、25.3 秒 | 10.60 GiB |
| Turbo INT4 · 768 · 节省显存 | 22.8 秒、22.3 秒 | 7.54 GiB |
| Turbo INT4 · 512 · 节省资源 | 74.8 秒、62.5 秒 | 3.68 GiB |

前三组使用相同种子、步数与取景，最上方 24% 的保护区域逐像素未变。各方案在两轮测试中分别得到相同的 PNG。两种 INT4 的输出也逐像素一致，前后各有 199,435 个像素发生变化。分段后显存分配峰值减少 3.06 GiB。这张样片的 INT4 衬衣偏蓝，INT8 的颜色更浅。两者相对原图有变化的区域取并集，共 199,596 个像素。区域内 INT8 平均 RGB 约为 117、190、223，INT4 约为 101、186、230，平均绝对通道差为 9.17 / 255。固定种子仍会随量化方式出现不同的衣物细节。可执行 `node tests/desktop/precision-diff.mjs .local/precision-xxxxxx` 对[精度测试目录](../tests/desktop/precision-diff.mjs)重算。

最后一行另用[低内存流程](../tests/desktop/generation-economy.mjs)观察 CPU 编码和 GPU 采样。两轮系统可用内存最低约 10.9、11.2 GiB。窗口每 100 毫秒检查一次响应，间隔第 95 百分位均为 103 毫秒，最长分别为 116、151 毫秒。两轮结束后均无驻留模型，临时工作目录已清空。这些是同一台 16 GB 显卡机器的记录，不代表其他硬件的性能。

## 0.7.0 打包版复验

在相同的 16 GB 显卡和 32 GB 内存上再次运行桌面精度与节省资源用例。服装换色时，两次 INT4 的输出仍逐像素相同，和 INT8 的变化区域平均绝对通道差为 9.17 / 255。三组 768 档选区外改动均为零。

| 窗口配置 | 单次推理 | 显存分配峰值 |
| --- | ---: | ---: |
| Turbo INT8 · 768 | 34.4 秒 | 9.89 GiB |
| Turbo INT4 · 768 | 27.4 秒 | 10.60 GiB |
| Turbo INT4 · 768 · 节省显存 | 22.7 秒 | 7.54 GiB |
| Turbo INT4 · 512 · 节省资源 | 76.1 秒 | 3.68 GiB |

最后一项采用 CPU 分段编码，采样与解码在 CUDA 上完成。系统最低可用内存约 10.4 GiB。任务结束后模型不再驻留，临时目录已清空。只有在确实遇到显存压力时，才需要同时降低分辨率、切换精度或让编码器使用 CPU。

## 授权和版本边界

- [千问原厂 Turbo](https://huggingface.co/Qwen/Qwen-Image-2.1-Turbo) 使用 7B 视觉生成架构和 `QwenImage21Pipeline`。原厂 [Diffusers 文件](https://huggingface.co/Qwen/Qwen-Image-2.1-Turbo/tree/main/transformer) 为 BF16 主模型分片。原厂公开清单中未找到 Turbo INT4 主模型。
- [Turbo 许可](https://huggingface.co/Qwen/Qwen-Image-2.1-Turbo/blob/main/LICENSE) 第 1(i)、2 条将公开使用限定为非商业研究或评估。收费修图、影楼生产及其他商业用途应先联系 `model-business@notice.qwencloud.com` 获取单独授权。再分发还需遵守第 3 条的协议副本、修改说明和署名要求。本地使用、格式转换和镜像下载均不会扩大许可。
- [Comfy-Org 的拆分版本](https://huggingface.co/Comfy-Org/Qwen-Image-2.1) 同样标注 `qwen-research`。Turbo 主模型提供 BF16 和 INT8 ConvRot，Qwen3-VL 8B 编码器另有 W4A8。仓库里的 Qwen3.5 9B 是提示词增强组件，不能拿来代替图文编码器。本文所列第三方 Turbo 量化均按研究许可处理，未发现可凭公开许可商用的 2.1 Turbo 权重。引擎和应用本身的许可证需分开核对。

## 先按瓶颈选择组件

每套都复用 [2.1 BF16 VAE](qwen-weights.md)，共 675,509,688 字节。1 GiB 为 2³⁰ 字节，逐项独立四舍五入。新增量以已持有完整 INT8 套件为前提。表中为三份模型文件的磁盘占用，未计推理环境、缓存、下载暂存、运行内存和显存。

| 方案 | Turbo 扩散模型 | Qwen3-VL 8B 编码器 | 三份合计 | 新增下载 | 优先观察 |
| --- | --- | --- | ---: | ---: | --- |
| 当前对照 | INT8 | INT8 | 16.10 GiB | 0 | 记录各阶段峰值 |
| 只改生成阶段 | W4A4 | INT8 | 12.75 GiB | 3.41 GiB | 保留原有中文和图像理解，编码器仍占 8.71 GiB 磁盘 |
| 只改编码阶段 | INT8 | W4A8 | 13.27 GiB | 5.88 GiB | 保留原有去噪权重，检查指令和参考图理解 |
| 双 W4A4 | W4A4 | W4A4 | 10.45 GiB | 9.82 GiB | 相同 ConvRot 量化格式，分别核对两处误差 |
| 文件最小的原生候选 | W4A4 | W4A8 | 9.92 GiB | 9.29 GiB | 相比当前三份合计少 38.4%，保留 INT8 作为回退 |

**为什么 4 位编码器仍有数 GiB**　W4 表示指定矩阵使用 4 位权重，A4、A8 指相应运算路径上的激活精度。权重布局、量化覆盖范围及保留的高精度矩阵各有差异。W4A4 编码器的词嵌入和输出头均保留 BF16，其他高精度张量、缩放值也占空间。W4A8 的部分矩阵采用另一套分组和存储方案，实际文件反而更小。磁盘体积无法直接推算速度或显存峰值。

## 可复核的文件清单

| 发布方和文件 | 字节 | 清单中的 SHA-256 |
| --- | ---: | --- |
| [toxicdog · Turbo W4A4](https://huggingface.co/toxicdog/Qwen-Image-2.1-Turbo-INT4-ConvRot)　`diffusion_models/qwen_image_2.1_turbo_int4_convrot.safetensors` | 3,666,512,176 | `1ea2e40d3cdac4eb06a05bcd0dbeaf67f131ba01d3ed0519708ca61a6efed29e` |
| [toxicdog · 8B W4A4](https://huggingface.co/toxicdog/Qwen-Image-2.1-INT4ConvRot-ComfyUI)　`text_encoders/qwen3vl_8b_int4_convrot.safetensors` | 6,880,836,952 | `e5487b6943ea47aafdf8a9cf5b26a34d548cdb641d14af1d2e1c1136910cab63` |
| [Comfy-Org · 8B W4A8](https://huggingface.co/Comfy-Org/Qwen-Image-2.1/tree/aacf31a6d48e707f352ecba714cee0680da3479b/text_encoders)　`text_encoders/qwen3vl_8b_w4a8.safetensors` | 6,312,105,364 | `7754425e55e7bea2bfde4dde59a4cc236cb44e5ee9c215ea66ef8d47012824eb` |

### 国内来源与实际核验

- 两份 toxicdog 文件在魔搭同名仓库的目录接口本次均返回 404。国内 HF 镜像的[主模型清单](https://hf-mirror.com/api/models/toxicdog/Qwen-Image-2.1-Turbo-INT4-ConvRot?blobs=true)和[编码器清单](https://hf-mirror.com/api/models/toxicdog/Qwen-Image-2.1-INT4ConvRot-ComfyUI?blobs=true)可直连。主模型修订号为 `ff3c5cfb09e9c2fb7b6e2049539bc73ed28d7b10`，编码器为 `24bc7ee4fa04a19a013df8d53f66d22f6e61dc0c`。两份固定版本的文件头请求都收到 HTTP 206，返回总字节数与表格相同。主模型摘要与[转换者的说明](https://huggingface.co/toxicdog/Qwen-Image-2.1-Turbo-INT4-ConvRot#conversion-details)一致，编码器摘要也与[上游公开副本的文件指针](https://huggingface.co/chfm/Qwen-Image-2.1-INT4ConvRot-ComfyUI/blob/main/text_encoders/qwen3vl_8b_int4_convrot.safetensors)一致。
- Comfy-Org 的 8B W4A8 在[魔搭](https://www.modelscope.cn/models/Comfy-Org/Qwen-Image-2.1/files)和 [HF 镜像](https://hf-mirror.com/api/models/Comfy-Org/Qwen-Image-2.1?blobs=true)均能读取，文件摘要一致。魔搭文件修订号为 `5dc8a8352312860d67e07cc9bee310dc7ed3e55c`，HF 为 `aacf31a6d48e707f352ecba714cee0680da3479b`。两处文件头和量化标记请求均收到 HTTP 206。
- [现有清单](../desktop/generation/catalog.cjs)固定了版本及摘要。本次两份 W4A4 文件从 HF 镜像直连，跟随其内容分发地址，未启用应用层代理。编码器曾在 4,520,866,821 字节处中断，随后从该偏移继续。两个完整文件的长度和全量 SHA-256 均通过核验。能否计入系统 VPN 流量取决于网络路由。表中的 W4A8 只核对到上游元数据，未完整下载。

### 文件头检查到哪一层

- 主模型读取头部长度字段和 76,072 字节 JSON，核对了 193 层 `convrot_w4a4`。每层 1 个打包的 `I8` 权重张量、1 个 `F32` 行缩放张量，另有 72 个 BF16 张量。文件头包含 [2.1 识别逻辑](https://github.com/Comfy-Org/ComfyUI/blob/v0.49.3/comfy/model_detection.py)需要的输入、输出、文本归一化、调制和图像 MLP 键，包含 32 个注意力块。
- W4A4 编码器读取头部长度字段和 146,288 字节 JSON。260 层采用相同格式，另有 490 个 BF16 张量。视觉分支含 DeepStack 和输出宽度 4096 的合并层，和 [Qwen3-VL 8B 检测分支](https://github.com/Comfy-Org/ComfyUI/blob/v0.49.3/comfy/sd.py)相符。
- 两份 W4A4 中每个量化层的 `convrot_groupsize` 均为 256，`quant_group_size` 为 64。按每字节两个 4 位值还原逻辑列宽，对比已有 INT8 文件头，主模型 265 个权重及编码器 750 个参数张量逐项同名同形。主模型 INT8 另有 31 份 `comfy_attention.config`，该 W4A4 版本没有这些配置。结构相容不能证明精度、注意力实现和耗时一致。
- W4A8 编码器从魔搭和 HF 镜像各读取 200,840 字节文件头及末尾 22,572 字节量化描述。两处都得到 252 个 `asym_w4a8_int8` 条目，组大小 16，另有 2 个 `int8_tensorwise` 条目。它使用独立的[分组缩放加载路径](https://github.com/Comfy-Org/ComfyUI/blob/v0.49.3/comfy/ops.py)，不能以 W4A4 的参数规则解析。

## 纯 ComfyUI 的接入条件

实测使用已有的 [ComfyUI 0.49.3](https://github.com/Comfy-Org/ComfyUI/releases/tag/v0.49.3)、[comfy-kitchen 0.2.44](https://github.com/Comfy-Org/comfy-kitchen/releases/tag/v0.2.44) 和 PyTorch `2.10.0+cu130`。该版本的[依赖清单](https://github.com/Comfy-Org/ComfyUI/blob/v0.49.3/requirements.txt)固定了 comfy-kitchen 版本。

1. **权重选择独立于采样方式**。保持 Turbo 的 8 步、CFG 1、Euler 和固定 sigma 序列，参见 [Comfy 官方模板说明](https://docs.comfy.org/tutorials/image/qwen/qwen-image-2-1)。模型清单独立解析扩散权重、编码器和 VAE，保留原来的 INT8 选择与文件。选用其他组合应先显示新增下载量，校验失败时沿用可用方案或提示切回。
2. **沿用现有加载器**。在[本地工作进程](../desktop/generation/qwen_worker.py)继续使用 `sd.load_clip` 配 `CLIPType.QWEN_IMAGE`、`TextEncodeQwenImage21`、`sd.load_diffusion_model` 及 2.1 VAE。[元数据转换](https://github.com/Comfy-Org/ComfyUI/blob/v0.49.3/comfy/utils.py)会读取 `_quantization_metadata` 中的层配置，或沿用张量中的 `.comfy_quant` 标记。[量化注册表](https://github.com/Comfy-Org/ComfyUI/blob/v0.49.3/comfy/quant_ops.py)已包含以上两种格式。按代码路径不需第三方 Comfy 节点或额外量化插件。KV 缓存的 INT8 是缓存精度，独立于模型精度。
3. **检查实际后端**。该版本 [quant_ops.py](https://github.com/Comfy-Org/ComfyUI/blob/v0.49.3/comfy/quant_ops.py) 在 PyTorch 的 CUDA 构建版本低于 13 时禁用 comfy-kitchen 的优化 CUDA 后端。应核对 PyTorch 构建、扩展能否加载、后端注册结果和硬件支持。仅安装系统 CUDA 工具包无法确认这条链路。
4. **小显存先分阶段**。沿用低显存模式、处理完编码后卸载编码器、CPU 上的 INT8 前缀缓存、采样后卸载主模型及显存预留。先试单张、单参考、较小局部区域，再逐步提高分辨率。编码阶段吃紧先换编码器，采样阶段吃紧先换主模型，解码阶段吃紧再查 VAE 分块。不要为了首轮验证同时改变采样、模型和分辨率。

### GeForce RTX 的运算分支

下表根据 [NVIDIA 计算能力表](https://developer.nvidia.com/cuda-gpus)和 [comfy-kitchen 0.2.44 的 CUDA 分派](https://github.com/Comfy-Org/comfy-kitchen/blob/v0.2.44/comfy_kitchen/backends/cuda/__init__.py)判断，前提是优化后端已启用。主要依据为 `_cuda_device_supports_native_int4_mma`、`_should_use_turing_int4` 和 `convrot_w4a4_linear`。不同版本需复核。

| 显卡 | 计算能力 | 对本次 ConvRot W4A4 的含义 |
| --- | --- | --- |
| RTX 20 · Turing | 7.5 | 有单独的 Turing 整数路径，受矩阵行数、编译符号等条件限制。不能由此推断整个 2.1 流程可跑，暂不列入已适配设备 |
| RTX 30 · Ampere | 8.6 | 满足原生 INT4 MMA 的架构分支，建议优先实测 3060 12 GB 和 3070 8 GB |
| RTX 40 · Ada | 8.9 | 同属主版本 8，可验证 4060 Ti 8 GB、16 GB 以及 4070 12 GB |
| RTX 50 · Blackwell | 12.0 | 该版 ConvRot 默认走 INT8 激活路径，保留打包 4 位权重。NVFP4 是另一种格式，需单独评估 |

当前工作进程还检查 CUDA 和 BF16。[PyTorch 的接口](https://docs.pytorch.org/docs/main/generated/torch.cuda.is_bf16_supported.html)默认允许模拟，若要判定原生 BF16，应区分 `including_emulation=False` 与默认返回值。不要仅凭文件后缀、显卡系列或显存大小向用户显示“已加速”。

## 其他 4 位格式与本地引擎

[整数 INT4](https://docs.nvidia.com/deeplearning/tensorrt/latest/inference-library/quantized-types-schemes.html)通常表示有符号 4 位整数配缩放值，封装与分组由各方案定义。[NVFP4](https://docs.nvidia.com/deeplearning/transformer-engine/features/low_precision_training/nvfp4/nvfp4.html)使用 E2M1 浮点数、每 16 个值共享的 FP8 缩放及全局缩放。[NF4](https://huggingface.co/docs/bitsandbytes/en/reference/nn/linear4bit#linearnf4) 使用非均匀的 4 位码本。这些文件不能靠改名互换。

| 具体 2.1 Turbo 发行物 | 路径与取舍 | 权重许可 |
| --- | --- | --- |
| [toxicdog INT4 ConvRot](https://huggingface.co/toxicdog/Qwen-Image-2.1-Turbo-INT4-ConvRot) | 适合首先验证现有加载器。转换者将其标为测试版本，未给本项目 Windows 设备的实测保证 | Qwen 研究许可 |
| [BennyDaBall NVFP4](https://huggingface.co/BennyDaBall/Qwen-Image-2.1-Turbo-NVFP4) | 发布者报告在 RTX 5090 上采用标准加载器。主模型保留部分 BF16 矩阵。ComfyUI 的 [NVFP4 检查](https://github.com/Comfy-Org/ComfyUI/blob/v0.49.3/comfy/model_management.py)要求 NVIDIA 计算能力主版本至少 10。建议在 RTX 50 系另设对照 | Qwen 研究许可 |
| [Unsloth GGUF Q4_K_M](https://huggingface.co/unsloth/Qwen-Image-2.1-Turbo-GGUF) | 分块混合量化。[魔搭](https://www.modelscope.cn/models/unsloth/Qwen-Image-2.1-Turbo-GGUF/files)目录中主模型为 4,199,565,120 字节。Comfy 路线需额外 GGUF 加载器。独立的 [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp/blob/master/docs/models/qwen_image_2.1.md) 提供 Turbo 固定调度与 CPU 卸载。若图像编辑使用 GGUF 编码器，还需匹配的视觉投影文件，另测参考图和掩膜衔接 | Qwen 研究许可 |
| [Nunchaku Lite INT4 r32](https://huggingface.co/lite-infer/qwen-image-2.1-turbo-nunchaku-lite-int4-r32) | SVDQuant 主体加低秩项，图文编码器为 BitsAndBytes NF4。发布者使用特定 Diffusers、Transformers、BitsAndBytes 与原生内核。其全组件驻留显卡、1024²、8 步条件下报告 17.32 GiB，不能据此宣称小显存适用。现有离线工作进程不加载远程内核 | Qwen 研究许可 |
| [HelloSun OpenVINO INT4](https://huggingface.co/HelloSun/Qwen-Image-2.1-Turbo-OpenVINO-INT4) | 作者用 OpenVINO 在 CPU 上测试，混合了 INT4 和 INT8 组件。需要独立引擎和调度验证，可作为无独显时的研究备选 | Qwen 研究许可 |

## 下一轮验收

用获授权样片或内置样片，固定提示词、参考图、裁剪、种子和 Turbo 调度。每组先做 512、768、1024 边长的单图测试，再做多参考图和连续生成。记录编码、去噪、解码各自的耗时、显卡分配峰值与保留峰值、系统内存和换页。测试 8、12、16 GB 显存及 16、32 GB 系统内存，单独记录失败和取消后的恢复。用同一张图比较中文改字、发丝、肤色、背景边缘、人物一致性和未选区像素。对照原始生成结果与局部合成结果后，再决定是否推荐某个组合。
