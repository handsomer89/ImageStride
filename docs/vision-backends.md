# 常规 AI 的 ONNX 执行设备

范围为 `desktop/ai` 中的本地 ONNX 模型。MediaPipe、画布预览和独立生成运行时各有自己的设备策略。设备选择不改变模型、图像尺寸、精度或用户参数。

MediaPipe 单独检测 Worker 的图形上下文。软件渲染器不计为 GPU 加速。模型计算可以回退至 XNNPACK CPU，但上游 Tasks Vision 的图像传输仍需 WebGL。若连上下文也无法创建，人像状态提示 WebGL 不可用，不诱导用户重装权重。基础调色和 ONNX CPU 不依赖该上下文。

## 可以尝试哪些设备

常规 AI 各平台均可用 CPU。推理子进程读取 `onnxruntime-node` 1.31.1 的 `listSupportedBackends()`，只在原生绑定明确将 `dml` 或 `coreml` 列为已随包提供时创建对应会话。独立生成引擎的设备选择、Python 环境和库不参与常规 AI。

| 目标平台 | 初始候选与回退 |
| --- | --- |
| Windows x64 | 已安装并通过检测的 NVIDIA CUDA，DirectML，CPU。NVIDIA、AMD、Intel 均可用兼容的 DirectML 设备。 |
| Linux x64 | 已安装并通过检测的 NVIDIA CUDA，CPU。 |
| macOS ARM64 | CoreML，CPU。CoreML 由 macOS 调度计算，可能使用 CPU、GPU 或神经网络引擎。 |

Windows 用 DXGI 原编号，过滤软件适配器、Basic Render Driver 和无 D3D12 能力的设备。读取模型清单时后台枚举一次。CUDA 驱动独立枚举，使用自己的设备序号。同一张显卡可有两种执行器，分别计时，不能互换编号。多张相同型号设备按枚举顺序区分，顺序变化后应复核手选。手选只尝试指定选项和 CPU。关闭显卡加速或选「仅使用 CPU」时，推理请求不会发起 GPU 探测。

DirectML 和 CoreML 名称表示对应执行器成功创建会话并得到有效结果，不保证所有算子在显卡执行。CUDA helper 还要求 ORT 的执行图分配记录中至少有一个节点由 CUDA 执行。遇到不支持的模型或输出校验失败时，按顺序重试。Linux 的 AMD 和 Intel 暂时使用 CPU。ROCm、MIGraphX 和 OpenVINO 分别需要额外发行物、驱动与模型兼容验证。Node 绑定列出 WebGPU 也无法保证存在适合推理的硬件或此模型兼容。预览可用 WebGPU 不能证明常规推理可用。

## 安装和检查 NVIDIA CUDA

1. 需要 NVIDIA 计算能力至少 7.5、支持 CUDA 13 的驱动、CUDA 13 工具包的运行库，以及对应 CUDA 13 的 cuDNN 9。Windows 还需要 x64 Visual C++ 运行库。请使用 NVIDIA 官方安装程序的标准位置。Windows 只在系统目录、已校验的 ORT 目录和 Program Files 内 NVIDIA 的 CUDA 与 cuDNN 安装目录查找库。Linux 使用系统动态库配置以及 `/usr/local/cuda/lib64`、`/usr/local/cuda-13/lib64`，不会继承调用者任意指定的动态库路径。
2. 打开「设置 → 高级设置 → GPU 加速」，启用显卡，在「NVIDIA CUDA · ONNX Runtime」点「检测并下载」。本机预检通过后，原生确认框会说明来源、版本和体积，默认取消。只有确认后才联网。不会下载 NVIDIA 驱动、工具包或 cuDNN。检查没有发起模型推理。
3. 下载固定版本的 Microsoft.ML.OnnxRuntime.Gpu.Windows（153 MiB）或 Microsoft.ML.OnnxRuntime.Gpu.Linux（234 MiB）。校验成功且已检测到设备时，可选择「自动」或指定 CUDA。依赖有变化可按「重新检测」。下载可取消，失败重试从头下载。安装过程阻止更新重启，安装不修改模型与生成运行时。安装和校验期间为压缩包与展开文件合计预留至少 600 MiB。
4. 如果检测失败，先检查依赖版本及系统查找位置。已安装目录校验失败时，只有重新确认下载才会把原目录改名保留。关闭应用后可手动清理用户配置目录下的 `vision-ort-1.31.1-<平台>-x64` 及对应的隔离目录。请保留模型和用户项目目录。

固定来源为 [Microsoft NuGet Windows 包](https://www.nuget.org/packages/Microsoft.ML.OnnxRuntime.Gpu.Windows/1.31.1) 和 [Linux 包](https://www.nuget.org/packages/Microsoft.ML.OnnxRuntime.Gpu.Linux/1.31.1)。启动和导入不触发联网。主进程只接受状态、检测、安装和取消操作。下载固定在 `api.nuget.org`，在本机临时目录流式检查完整包字节数与 SHA-256，依据 `desktop/ai/cuda/assets.json` 的固定偏移仅解压 ORT 主库、共享库和 CUDA 执行器。路径、偏移、长度均来自应用清单。逐文件校验通过后同卷重命名。重新检测及新建 helper 会话前核对目录、文件类型、链接数、字节数与摘要。未提供加载任意外部库的接口。

CUDA 会话由随应用构建的 C++17 helper 持有，和使用 Node 绑定的推理进程隔离。只通过匿名管道传送已核验的图和 float32 张量。不会把文件名、提示词、像素或模型写入日志。进程退出后 helper 一并退出。驱动缺失、图不兼容或 helper 异常退出时回退。运行库依赖说明参见 ORT 官方 [CUDA 文档](https://onnxruntime.ai/docs/execution-providers/CUDA-ExecutionProvider.html) 和 [CoreML 文档](https://onnxruntime.ai/docs/execution-providers/CoreML-ExecutionProvider.html)。

## 自动选择

「设置 → 高级设置 → GPU 加速 → 用本机推理记录优化自动选择」默认开启。关闭后，后续请求不再读取或更新评分缓存，自动模式按可用性选择，指定设备和故障回退仍然有效。关闭不删除已有记录。

启动、导入或打开设置都不会为测速发起新推理。样本来自用户正常使用的请求，包括手选设备时成功完成的推理。同一请求只交给一个设备，执行出错才按顺序重试。关闭显卡加速且未显式选择 CPU 时跳过采样。切换执行器或设备前先释放不再复用的会话。

- 先按平台候选顺序，同一执行器内按专用显存从大到小尝试，编号用于打破平局。既往已验证的可比结果可改变顺序，品牌不参与评分。
- 自动模式、没有排队任务且可用系统内存至少 2 GiB 时，允许后续轻任务依次用不同候选项。标准模式最多主动比较前两张可用卡和 CPU。节省模式只比较首卡和 CPU。普通抠图只在标准模式且长边不超过 256 时主动比较。两种内存模式都允许 SFace 的 112 × 112 输入和 YuNet 长边不超过 850 的小图参与。
- YuNet 调用方最长边 1600，长边超过 850 时会多次分块扫描。统一按实际 640 × 640 网络输入比较，每次任务最多记录前三次扫描，首个冷样本含创建会话的耗时。大图只利用已有证据，不为比较主动切换到未测设备。
- 大图、重模型及导出网络不会为了采样更换设备。它们可以利用用户此前手选、正常推理或故障回退所积累的同模型数据。除 YuNet 外，两轴分别按每倍尺度四档分组，并区分局部窗口和强度图。SAM 同时绑定编码器与解码器版本，复用旧特征的点击不进入计时比较。
- 冷样本表示本次新建会话，热样本表示复用。至少首卡和另一个候选各有 1 个冷、2 个热样本才作比较。冷、热均最多记录 3 个，连续冷启动或无冷样本时达到上限即停止主动试用该候选，等待自然复用。不对单次结果下结论。
- 评分取冷均值的 20% 加热均值的 80%。成功尝试前后，记录推理子进程常驻内存（RSS，含 CUDA helper 报告的最近常驻内存）的非负增量，按样本中的最大增量估计压力。超过当前可用系统内存的 10% 后，超出比例计入时间成本，上调最多 50%。该数字只反映进程前后差值，不能用作峰值或显存占用。排名第一的评分比首卡低超过 15% 才调整首选。若首卡排名第一，则须对第二名也有此优势才标记实测优选。
- `selection` 有 `manual`、`default`、`sample` 和 `measured` 四种值。实测选择 CPU 不标记显卡失败。界面上的 `ms` 含必要的失败重试，评分只用成功尝试的时间。失败结果、取消请求、校验失败和无有效计算块的结果不作为成功样本。

## 缓存、回退与验证

主进程沿用应用单实例锁，首次变更后等待 3 秒合并写入 `userData/vision-backends-v1.json`。用独占临时文件和同目录重命名替换旧缓存。首次可采样请求对缓存加载最多等待 25 ms，超时继续按原顺序执行。缓存写入不阻塞结果返回。无法访问、损坏或超限时可在内存中继续工作，退出时尚未落盘的样本可以丢弃。

缓存最多 192 项、64 KiB。每项只保存摘要、时间戳、失败标记、冷暖耗时和进程内存增量。摘要输入包括应用与 ORT 版本、系统和 CPU 配置、内存模式、模型及其清单摘要、输入分档和设备标识。DXGI 能返回驱动版本时也纳入。显卡重排后通过设备键查找当前编号，缓存内容不能提供路径或设备编号。不会保存原图、文件名、路径、人脸特征、明文硬件名称或模型输入输出。

成功记录 30 天后失效。某设备失败且另一设备完成了同一任务时，自动模式隔离对应组合 15 分钟，手选设备可立即重试。文件校验失败、任务中止或所有后端都失败时不写故障偏好。显卡不可用时仍可走 CPU。子进程原生崩溃或超时时按原队列规则报错并回收进程，避免重放用户任务。关闭应用后可删除此缓存重置记录。

在仓库根目录运行以下命令。单测用内存中的合成输入和临时生成的 ONNX 图通过真实 ORT CPU 检查加载、会话复用、输出与损坏文件拒绝。适配器顺序、慢卡、缓存隔离和故障恢复由可控样本验证，无需下载权重。

```sh
# Windows x64 或 Linux x64 先构建小型 helper，首次下载 6 个已锁定摘要的 ORT 头文件。
node desktop/ai/cuda/build.cjs
node --experimental-strip-types --test tests/unit/platformAI.test.ts tests/unit/visionBackends.test.ts tests/unit/ordinaryInference.test.ts tests/unit/performance.test.ts tests/unit/samRuntime.test.ts tests/unit/biref.test.ts
```

Windows 实机验收还需在安装版和免安装版确认 DXGI 与 DirectML 编号、驱动版本可用性和实际会话运行。可用已安装的 YuNet 和 SFace，分别手选 CPU 和不同显卡记录结果，再切回自动，检查重启后的选择以及失效显卡的回退。无需提供私人样片。

独立 helper 的 CPU 管道测试会使用随 Node 绑定安装的本地 ORT 库。无构建产物时跳过这一项。Linux 构建需要 g++ 和 curl，Windows 需要 Visual Studio 2022 C++、CMake 和 curl。升级 ORT 时应同步核对 `headers.json`、helper 的版本检查、系统依赖与 `assets.json`。从两个官方包的 `runtimes/{win,linux}-x64/native/` 读取三项库的原始 DEFLATE 数据偏移（ZIP 局部文件头位置加 30、文件名长度与扩展字段长度）、压缩长度、文件长度及 SHA-256。禁止在线自动刷新信任清单。

原生平台验收需在真实 NVIDIA 机器确认 CUDA 节点、显存压力、任务取消和模型兼容回退，在 Apple 芯片上确认 CoreML 可用与 CPU 回退。比较同一设备不同执行器时应使用同一模型和合成输入，分别报告单图首次、复用会话、批量耗时和进程峰值 RSS。不要从 CPU 管道测试结果推算 CUDA 比 DirectML 快多少。

Linux x64 可用已安装的 NAFNet SIDD FP16 复验独立进程的 CPU 路径。先构建 helper，再运行 `node tests/desktop/vision-perf.mjs --models <模型目录>`。可加 `--runtime <已安装的执行器目录>` 让 helper 先校验并使用 NuGet 发行库的 CPU 模式。程序分别在新进程用 96 × 96 合成图、65% 强度推理五次，核对逐字节一致性，报告首张、后四张中位数、五张总时间和每 10 毫秒采样的合计 RSS 峰值。合计 RSS 可能重复计算进程间共享页。此测试不读取照片，不下载资源，也不写入自动选择记录。
