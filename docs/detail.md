# AI 超清与二倍导出

[推理模块](../desktop/ai/detail/index.cjs) · [模型清单](../desktop/models/manifest.cjs) · [单元测试](../tests/unit/detail.test.ts) · [第三方许可](../third_party/vision-models/LICENSE.realesrgan)

「超清放大」适合小尺寸照片、裁切后的人像和有轻度 JPEG 压缩痕迹的图片。在「设置 → 高级设置 → 模型与算法」按需选择 Real-ESRGAN 或 QuickSRNet Large 后，推理在本机完成。宽高各放大两倍，原片保持只读。裁剪后的长边须不超过 5120 像素，总像素数须不超过 8,388,608。3840 × 2160 的输入可以导出 7680 × 4320。

如果相机原片已有 2400 万或 4500 万像素，保持原分辨率导出即可。这个输入上限只适用于整张成片再放大两倍。千问局部替换用的是另一项[原片细节](generation-hd.md)，会按目标尺寸分块放大生成补片。

画质优先可选 Real-ESRGAN，人像先试 **65%**，按实际像素查看睫毛、发丝、皮肤和首饰。过锐或出现虚构纹理时可降至 **35%**。需要快速批量处理时可试 QuickSRNet Large 的 **35%**。模型会推测丢失的细节，文字、瞳孔反光和皮肤纹理可能失真。想分别控制人脸、身体和背景的细节，可切换到「AI 超清 → 分区」。

## 只放大部分照片，或统一放大整批

- **按照片设置**　在「调色 → 超清放大」选「经典放大」或「AI 超清」。展开分组不会改变照片。选择方式或调整强度后，参数会随照片保存。点标题旁的重置可清除本张的放大设置。导出时用「按照片设置」，设置过放大的照片按宽高各两倍输出，其他照片保持原尺寸。
- **整批放大**　在[导出](export.md)的「输出尺寸」直接选「放大 2 倍」，在「放大方式」选「经典放大」或「AI 超清」。已经设置过超清的照片也只放大一次。想临时取消本批放大，选「原尺寸」或「限制长边」。这些选择不会改写照片的编辑记录。

工作画布保留原尺寸。若裁剪后的尺寸超限，可点「前往裁剪」重新取景。导出时先放大，再叠加图片和文字图层。超清设置支持批量同步和 ISLOOK 分享。选择 AI 方式时，接收方需要安装对应模型才能复现。

## 查看 AI 超清效果

**分区增强**　需安装智能选区。用裁剪后的画面做一次分割，面部皮肤默认为 40，身体、头发、衣服、配饰为 70，背景为 30。根据两个主要类别的置信度混合强度，按成片像素中心双线性插值。局部预览也用整张图分区，映射选区坐标，保持边界位置一致。没有人脸时环境会更多使用背景强度。

点「[预览细节](../src/features/export/DetailReview.tsx)」打开对比窗口。点击缩略图、拖动选框松开或点击「预览选区」时计算局部效果。方向键也可移动选区，回车确认。拖动分隔线查看双三次插值与 AI 超清的差异，双击分隔线恢复居中。选框最多覆盖原图的 216 × 216 像素，计算时向四周最多各多取 34 像素，避免将选框边缘误作原图边缘。传给 `run` 的第三个参数 `{ x, y, w, h }` 是包含上下文的区域在原图中的归一化左上角与宽高。

在内置 1536 × 1024 示例上，[桌面测试](../tests/desktop/ai.mjs)将分区增强的 432 × 432 局部与 3072 × 2048 PNG 相同位置逐通道比较，其中 4 个通道值相差 1，其余完全一致。换后端、显卡或照片可能存在舍入差异。

## 同一输入的画质对照

用内置 [summer.png](../src/assets/summer.png) 作参考，将 1536 × 1024 的原图按 2 × 2 像素取均值后缩至 768 × 512，再用 jpeg-js 按质量 65 编解码一次。所有方法从相同像素放大回原尺寸，直接比较输出像素，不二次压缩。人脸区域在原图左上角坐标 (670, 170) 处取 448 × 448 像素。

| 方法 | 全图 PSNR (dB) | 全图 SSIM | 人脸 PSNR (dB) | 人脸 SSIM |
| --- | ---: | ---: | ---: | ---: |
| 双三次插值 | 32.65 | 0.9298 | 30.55 | 0.8786 |
| Real-ESRGAN 35% | 33.41 | 0.9367 | 31.61 | 0.8911 |
| Real-ESRGAN 65% | 33.15 | 0.9368 | 31.36 | 0.8927 |
| Real-ESRGAN 100% | 31.95 | 0.9310 | 29.93 | 0.8853 |
| QuickSRNet Large 35% | 33.00 | 0.9302 | 31.04 | 0.8798 |
| QuickSRNet Large 65% | 32.72 | 0.9280 | 30.80 | 0.8763 |
| QuickSRNet Large 100% | 31.85 | 0.9235 | 29.86 | 0.8688 |

两项指标越高，输出越接近参考图。亮度取 0.299 R + 0.587 G + 0.114 B，SSIM 为不重叠 8 × 8 块的均值，使用总体方差，常数为 6.5025、58.5225。此处只比较上述 AI 生成样片和模拟退化，无法推断其他照片的主观画质。两种模型均以原生四倍推理，按相同方式缩至二倍。在这张样片中，Real-ESRGAN 35% 的像素误差较小，65% 的人脸结构相似度较高，100% 的睫毛更锐利，也更容易出现不自然的轮廓。

## 速度与内存

在 RTX 5070 Ti 16 GB 上以相同 65% 强度做二倍对照。1920 × 1080 输入使用同一张缩小并压缩过的样片平铺。DirectML 会话初始化后连续运行三次，表中取中位数。小图仅测一次。处理含分块、推理、缩放与混合，未计入解码、编码与界面开销。

| 模型 | 1080p 块数 | 1080p → 4K，DirectML | 768 × 512 → 1536 × 1024，DirectML | 同一小图，CPU 8 线程 |
| --- | ---: | ---: | ---: | ---: |
| Real-ESRGAN | 576 | 2.346 秒 | 0.450 秒 | 5.301 秒 |
| QuickSRNet Large | 209 | 1.098 秒 | 0.199 秒 | 0.849 秒 |

这组 1080p 对照中，QuickSRNet 的处理速度约为 Real-ESRGAN 的 2.14 倍。首次 DirectML 初始化分别约 0.75 秒与 0.39 秒。以下是原版 Real-ESRGAN 的独立内存测试。

在 Windows、RTX 5070 Ti 16 GB、32 GB 内存、ONNX Runtime Node 1.31.1 上，独立 Node 进程用重复平铺的内置样片进行单次测试。强度为 75%，串行处理并复用输出张量。处理时间包含分块、推理、降采样与混合，另列首次会话初始化，未计入解码、编码、进程间传输和界面渲染。

| 输入 | 后端 | 块数 | 初始化 | 处理 | 进程 RSS 采样最大值 | 进程专用显存采样最大值 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 1920 × 1080 | DirectML | 576 | 0.39 秒 | 2.02 秒 | 464 MiB | 141 MiB |
| 1920 × 1080 | CPU，8 线程 | 576 | 0.05 秒 | 27.85 秒 | 258 MiB | — |
| 3840 × 2160 | DirectML | 2304 | 0.39 秒 | 8.08 秒 | 582 MiB | 141 MiB |

RSS 在每个分块完成后采样。专用显存使用 Windows 的 GPU Process Memory 计数器按进程每秒采样，两个尺寸分别取得 1 次和 7 次非零读数，短时峰值可能漏采。数据只覆盖该进程，完整软件还会占用画布、其他模型和编码所需资源。尚未在 8 GB 显卡上实测。

## 来源与分块约定

使用 [Xintao Wang 发布的 Real-ESRGAN v0.2.5.0](https://github.com/xinntao/Real-ESRGAN/releases/tag/v0.2.5.0) 中的通用轻量模型 [realesr-general-x4v3](https://github.com/qualcomm/ai-hub-models/blob/main/src/qai_hub_models/models/real_esrgan_general_x4v3/model.py)。按 [Qualcomm 的模型许可说明](https://huggingface.co/qualcomm/Real-ESRGAN-General-x4v3/blob/main/LICENSE)保留 [BSD-3-Clause 原文](https://github.com/xinntao/Real-ESRGAN/blob/v0.2.5.0/LICENSE)。应用读取 [Qualcomm 发布的固定版本 ONNX](https://huggingface.co/qualcomm/Real-ESRGAN-General-x4v3/blob/8afb649e7a9db2636188a040918af9811593b98e/Real-ESRGAN-General-x4v3.onnx)，无需安装 Python 或执行原始训练检查点。

- 原始文件为 `Real-ESRGAN-General-x4v3.onnx`，本地缓存名为 `realesr_general_x4v3.onnx`，大小 4,872,481 字节。优先直连 HF 镜像，再按相同版本访问原仓库。两者均需匹配 SHA-256 `c176659ed7fcefdb3c1a69c00120af8a909aed9aaa350f2664751e9a6b0571c6`。
- `upscale({ rgba, width, height, run, model, strength, strengthMap, signal, onProgress })` 接收未预乘的 8 位 RGBA，返回 `{ rgba, width, height, tiles }`。强度取 0 至 100，模块默认 100。0 跳过模型，使用双三次插值。透明图采用双线性插值作为基底，半透明边缘按透明度加权，隐藏颜色不参与推理。
- 可选的 `strengthMap: { width, height, data: Uint8Array }` 会覆盖标量强度。`data` 是与整张输入图对齐的单通道强度，按行存放 0 至 100。可使用低分辨率图。以二倍输出像素中心对应的归一化位置做双线性插值，边界延用最近值。整块强度为零时跳过模型，仍计入分块进度。
- [推理进程](../desktop/ai/runtime.cjs)复用顺序执行的 ONNX 会话，DirectML 禁用内存模式，支持 CPU 回退。异步回调 `run(input)` 读写 RGB、NCHW、0 至 1 的 `Float32Array`。输入 `image` 为 `[1, 3, 128, 128]`，输出 `upscaled_image` 为 `[1, 3, 512, 512]`。
- Real-ESRGAN（默认，`model: "real"`）最长路径含 34 层步幅为 1 的 3 × 3 卷积。每侧保留 34 像素上下文，遇到原图边缘镜像延拓，每块只取中央 60 × 60 对应的输出。将原生四倍结果按 2 × 2 取均值，直接写入二倍图，避免分配整张四倍图。最后一块按实际边长裁切。
- `onProgress(done, total)` 每块合成后触发。使用 `AbortSignal` 可在开始前、当前块推理结束后及块间取消。正在执行的单次推理会先结束，取消时抛出中止原因，不返回部分结果。

用 7 个错开网格的独立窗口复查拼接处，302,400 个 RGB 通道值中仅 10 个相差 1。另取 263 × 193 的样片裁块，以 65% 强度分别运行 DirectML 和 CPU，609,108 个 RGB 通道值中仅 8 个相差 1。

### QuickSRNet Large

轻量模式（`model: "quick"`）使用 [AIMET Model Zoo 模型卡](https://github.com/quic/aimet-model-zoo/blob/1bd2bf5b17cdda9251437c444009b29e1a25054b/aimet_zoo_torch/quicksrnet/model/model_cards/quicksrnet_large_4x_w8a8.json)指定的[原始浮点权重](https://github.com/quic/aimet-model-zoo/releases/download/phase_2_january_artifacts/quicksrnet_large_4x_checkpoint_float32.pth.tar)。参见 [Qualcomm 对训练模型的许可说明](https://huggingface.co/qualcomm/QuickSRNetLarge/blob/main/LICENSE)和 [BSD-3-Clause 许可原文及来源](../third_party/vision-models/LICENSE.quicksrnet)。安装包仅带计算图模板，无需下载 Qualcomm AI Hub 的编译产物。

- 轻量模型文件为 `quicksrnet_large_4x_checkpoint_float32.pth.tar`，共 5,259,689 字节。优先经 GH-Proxy 直连，再尝试 GitHub 原仓库。实测两条路径返回相同内容，SHA-256 为 `c366b9e2f1436cec4d49d4cc18f65af53ee82a8f4a1a8af13a64cf1ef6a9c0fb`。
- [加载器](../desktop/ai/detail/quick.cjs)先检查整个文件的长度和摘要，随后只从固定位置复制 28 段张量字节到本机计算图。不会反序列化训练对象，也不会执行下载文件中的代码。组装后的 ONNX 再验证 SHA-256 `9aa3765516c447e0d70a8e253ff31f780bd18122a1b134d68903cba14e091e66`。
- 该网络的最长路径有 13 层 3 × 3 卷积，每边保留 13 像素，每块有效区域为 102 × 102。与原版共用透明像素处理、分区、混合、取消和导出坐标。真实模型通过 CPU、DirectML 的拼缝与局部预览对照，单通道偏差均不超过 1。
- 维护者可在仓库根目录使用 Python 3.10 以上版本和 `onnx==1.19.1` 离线重建[无权重模板](../desktop/ai/detail/quick.json)。准备好原始权重后，运行 `python scripts/models/build_quick.py .local/models/quicksrnet_large_4x_checkpoint_float32.pth.tar`。应用运行时不依赖 Python。

## 离线复验

运行 `node --experimental-strip-types --test tests/unit/detail*.test.ts` 可验证分块边界、颜色顺序、透明像素、取消与错误处理。以下 PowerShell 命令用已安装的本地模型追加真实接缝测试。按实际位置填写文件路径，测试不会联网下载。

```powershell
$env:IMAGESTRIDE_DETAIL_TEST_MODEL = 'D:\Models\realesr_general_x4v3.onnx'
$env:IMAGESTRIDE_QUICK_TEST_MODEL = 'D:\Models\quicksrnet_large_4x_checkpoint_float32.pth.tar'
node --experimental-strip-types --test tests/unit/detail*.test.ts
$env:IMAGESTRIDE_DETAIL_TEST_DML = '1'
node --experimental-strip-types --test tests/unit/detail*.test.ts
```
