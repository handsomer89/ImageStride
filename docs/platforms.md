# 桌面构建与设备验收

[使用说明](../README.md) · [模型设备](vision-backends.md) · [生成环境](generation-runtime.md) · [RAW](native-raw.md) · [项目迁移](storage.md) · [更新](updates.md)

本页说明源码构建。已发布的 1.0.0 仍为 Windows x64。增加构建入口不会改变已发安装包，也不表示 Mac 和 Linux 版已经发布。

## 用户操作

打开应用，阅读协议及许可。Windows 交互式新安装在向导中选择模型。AppImage 和 DMG 没有 NSIS 向导，第一次在未配置的资料目录打开时显示「常用模型」。两个模型档位均不预选。

1. 选「轻量模型」查看 6 个文件，完整下载约 54.6 MiB。选「精细模型」查看 8 个文件，约 185.4 MiB。只在点「下载所选模型」后传输，扣除已校验文件。点「暂不下载」进入软件，之后可随时点「设置 → 常用模型」。选过的档位不会因内存大小被改写。
2. 「设置 → 高级设置 → GPU 加速」默认自动选择可用执行器。不同模型可以选不同设备。可指定设备、只用 CPU 或关闭本机评分，再切回自动。选用 NVIDIA 执行器时先检测驱动和依赖，再核对来源、大小并确认。缺少依赖时不下载。下载失败或取消不影响原设备。
3. 「设置 → 常用模型 → 生成模型」独立安装生成环境、复用已下载的千问文件。权重约 10.45–16.10 GiB，另需引擎空间。权重的非商业研究与评估授权、校验和确认不因平台变化而省略。
4. 更新前退出编辑和导出并备份资料。Windows 保留原来的确认重启流程。AppImage、DMG 经签名、目标、版本、长度与摘要检查后只在文件管理器中定位。保留旧版，退出应用后手动替换。未内置公钥时只提示到正式发行页查看。Mac 如被系统拦截应停止安装。

## 目标与依赖

| 系统 | 包与更新 | 常规 ONNX 候选 | 独立生成环境 |
| --- | --- | --- | --- |
| Windows x64 | NSIS、免安装 ZIP，沿用签名 v1 | 可选 NVIDIA CUDA、兼容的 DirectML、CPU | 保留原有 CUDA、ROCm、XPU、CPU 检测 |
| Linux x64 | AppImage，验证后手动更新 | 可选 NVIDIA CUDA、CPU | 独立 CPU 或 CUDA 13，需 glibc 2.31 及以上 |
| Apple Silicon arm64 | DMG，验证并保留隔离属性后手动更新 | Core ML、CPU | 同一套 MPS 和 CPU 环境，需 macOS 14 及以上 |

图像处理的 WebGL、WebGPU、16F 或 FP32 与 ONNX 和千问分别选择。Core ML 由系统分配运算单元。MediaPipe 的 CPU 模型仍需 WebGL 传图。软件渲染不计作硬件推理。高精度 RAW 仍要求原生线性 RGB16，缺少时使用有明确提示的兼容流程。高清自动预算、低内存保护、工具栏、预设和编辑协议沿用原有实现。

**AMD 和 Intel。** Windows 继续按 DXGI 和 DirectML 的真实设备能力选择。锁定的 Linux x64 Node 绑定不提供 OpenVINO、ROCm 或 MIGraphX 运行库。Intel OpenVINO 另需插件、设备访问和逐模型算子验证。AMD 的 MIGraphX 另需与 GPU 架构匹配的 ROCm、内核驱动、ORT 构建和算子验证。当前没有经过核验且可隔离分发的这些组件，因此 Linux 上这些设备使用常规 ONNX CPU 路径。图形预览能否使用 GPU 另行检测。不能用品牌、独显内存或 Windows 生成引擎的支持情况推断。

## 在 GitHub 上构建测试包

打开[桌面构建工作流](https://github.com/handsomer89/ImageStride/actions/workflows/desktop.yml)（联网），选择 **Run workflow**，分支保留 `main`。平台默认选 `win`，只构建并验收 Windows x64。选 `linux` 或 `mac` 可单独验收 Linux x64 或 macOS arm64，选 `all` 才会并行运行三个平台。无需创建分支、标签或 Release。

[日常单测](development.md#如何选择测试)不打包。桌面工作流仅手动启动，每个平台构建一次，核验架构、原生解码器、资源与测试目录排除情况。选定单测覆盖平台、编辑资产、所有 `project*.test.ts`、卸载及签名更新。快速退出、首启、高精度导出和[项目流程](storage.md#回归测试)复用同一份解包程序。Windows 测试保留构建目录布局，避免首次自整理影响后续用例。`test:updates` 复用已构建的桌面前端，以源码 Electron 加载临时密钥、模拟下载和替身启动器。

全部通过后重算发行文件的 SHA-256。通过后在本次运行的 **Artifacts** 下载该平台的压缩包，保留 **7 天**。解压外层 ZIP 后核对随包校验文件。Linux 上可能需要恢复 AppImage 的执行权限。

打开和重开项目时使用运行器的实际内存。若应用提示可用内存不足，必须同时有对应的 RAW 内存限制诊断。高精度导出另用 80 × 120 的合成 DNG，在隔离的 Electron 测试进程中分别模拟 1 GiB 和 5 GiB 可用内存，验证低内存回退和完整的原生 RGB16 解码、预览与导出。仅替换预览内存查询，安装包没有测试开关。

| 平台标识 | 下载内容 |
| --- | --- |
| `win-x64` | NSIS 安装程序、免安装 ZIP、`SHA256SUMS.txt` |
| `linux-x64` | AppImage、`SHA256SUMS-linux-x64.txt` |
| `mac-arm64` | DMG、`SHA256SUMS-mac-arm64.txt` |

测试包名包含版本、平台及运行尝试次数。失败的平台不上传，其他平台继续。修复前若只是网络或构建机异常，可选择 **Re-run failed jobs**。公开仓库的测试包在保留期内可由有读取权限的登录用户下载。工作流仅有仓库内容读取权限，不导入签名私钥、不创建标签、不发布正式版。Windows 未做发布者签名，Mac 仅做临时签名，测试包未内置生产更新公钥。

## 安装后手工验收

在独立系统测试账户中使用合成原片和两个已保存的项目。自动化只传文件参数，需在 **Windows 安装版的资源管理器** 和 **macOS 已安装应用的 Finder** 各做以下两项，记录系统、版本与结果。

- [ ] 完全退出应用，双击 `旅拍 样片/海岸 一.isproject`，通过系统关联打开指定项目，核对原片和上次保存的编辑。
- [ ] 已打开另一个项目并做一次可辨认的编辑，再双击上述文件。核对已有实例完成切换，原项目可重开且编辑保留。退出后两个项目均无残留锁，原片内容未变。

另在 Windows 核对安装版升级、卸载及用户资料保留，免安装 ZIP 首次启动的目录整理、升级和回滚。实测 Linux 与 macOS 的手动更新、恢复和下载保护，按[更新检查](updates.md#可重复验证)及下方签名与公证要求核验最终产物。

## 在对应系统构建

使用本机原生 Node.js 24、npm、CMake 3.24+、curl 和仓库锁文件。只接受匹配系统与架构的构建。不要在系统间复制 node_modules 或原生缓存。各命令输出到 release 下的当前版本目录，不上传安装包。

- Windows 需要 Visual Studio 2022 C++、MSVC v143、Windows SDK 和 x64 OpenMP 发布运行库。按[工程说明](development.md)运行 npm ci，再运行 `npm run dist:win`。
- Linux 需要 GCC、G++、Make、静态 libgomp、Electron 的 GTK 3、NSS、音频、字体和图形依赖。建议在所支持的较旧 glibc 基线上构建，例如 Ubuntu 22.04。AppImage 仍依赖本机图形和沙盒能力。挂载受限时可在受控测试目录解包验证，不应关闭沙盒。
- Mac 需要 Apple Silicon、Xcode Command Line Tools 和 Homebrew 的 libomp。使用 arm64 终端。应用使用原生窗口，照片可通过访达打开。工作区支持 Command 组合键。所有平台关闭主窗口时等待保存、回收工作进程并退出。

```sh
export ONNXRUNTIME_NODE_INSTALL=skip
npm ci
# 只运行本机对应的一条命令
npm run dist:linux
npm run dist:mac
```

只生成解包目录可用 pack:linux、pack:mac 或 pack:win。运行 `node scripts/check-platform.cjs` 校验应用和原生组件架构、ASAR 各条目的内容、解包模块、许可及离线资源。构建时不要并行修改输入文件。Linux 使用 electron-builder 锁定的 AppImage 工具与自行提供的最小 AppRun，不注入禁用沙盒参数。Mac 的 RAW 组件使用包内 libomp，检查加载路径及 arm64 架构。见[原生构建](native-raw.md)。

**签名与公证。** 常规测试构建在 Mac 上只做无需证书的本地 ad-hoc 签名，用于运行测试。禁止把这种包作为已签署、公证的正式版分发。正式构建仅由作者在独立的本机签名环境设置 `IMAGESTRIDE_MAC_DISTRIBUTION=1`，在本机按 electron-builder 要求提供 Developer ID Application 身份和 Apple 公证配置。分发前须核验 Hardened Runtime、嵌套组件签名、公证票据、DMG 和 Gatekeeper 的首次打开行为。CI 不接收这些凭据。如需签名或装订最终 DMG，完成之后重新执行 update-assets.cjs 再签更新清单。三平台更新信任锚另行显式注入公开的 `IMAGESTRIDE_UPDATE_PUBLIC_KEY`，由作者离线保存 Ed25519 私钥并[逐目标签名](updates.md)。本机签名、公证和更新验签互不替代。

## 实测边界与复验

本轮使用 Linux x64、Node 24.22.3、Electron 45.8.2、隔离 Xorg、4 核和 16 GiB 容器限额。未连接硬件 GPU。容器未提供 FUSE，AppImage 通过内置解包运行模式（APPIMAGE_EXTRACT_AND_RUN=1）启动，未验证正常的 FUSE 挂载。Playwright 的隔离测试启动参数不写入发行包。以下结果不能换算为某张显卡或整机性能。

- 合成 1800 × 1200 旋转 DNG。LibRaw 0.22.3 原生、0.22.1 原生和 0.22.1 WASM 的完整 PNG 哈希一致，线性 RGB16 为 12,960,000 字节。此单次运行耗时分别为 953、887、1767 ms，线性读取 952 ms。含工作线程创建，受共享机器负载影响。
- 打包版通过常用模型首启、无预选、无设备不下载、中文文件名、项目重开和模型偏好保留。实测 CPU FP32 的 16 位 TIFF 与 PNG、8 位 JPEG、经典与 DRUNet、NAFNet 降噪。人脸和姿态经软件 WebGL 传图、XNNPACK CPU 运算。无 WebGL 的桌面不能运行这些 MediaPipe 任务。
- 千问 Linux CPU 版在隔离目录完成 74 个锁定文件的验证和安装，实测 INT8、INT4 算子，未加载完整权重出图。Mac 的 Electron 与 ONNX 绑定核对过 arm64 二进制，未在 Mac 上运行。

### 同图常规 AI 对照

NAFNet SIDD FP16，4 线程，96 × 96 合成 RGBA，160 × 160 单块，强度 65%。每条路径在独立进程首次调用后再连续调用四次。首次含模型读取和校验，独立进程路径还含私有 ORT 校验。每 10 ms 采集测试进程及其助手的 RSS 并相加，可能重复计入共享页。只有基准脚本做此采样。

| CPU 路径 | 首次 | 后四次中位 | 五张合计 | 峰值 RSS |
| --- | ---: | ---: | ---: | ---: |
| 内置 Node 运行库，第一轮 | 7182 ms | 509 ms | 9340 ms | 405 MiB |
| 微软独立 ORT 的 CPU 对照，第一轮 | 9171 ms | 494.5 ms | 11148 ms | 512 MiB |
| 内置 Node 运行库，第二轮 | 6955 ms | 639.5 ms | 9590 ms | 404 MiB |
| 微软独立 ORT 的 CPU 对照，第二轮 | 10306 ms | 848 ms | 13723 ms | 511 MiB |

两轮共二十次输出的 SHA-256 均为 `c73ea8d57143d2428e2e7d9df631865156957b1856e9a3460aef1f8cc30293c9`。两轮的暖运行排序有变化。独立进程在两轮的首次、五张合计和峰值内存均较高，应用仍使用内置 Node CPU 路径，独立进程只为 CUDA 而用。

[三平台 CI](../.github/workflows/desktop.yml)手动运行时保存通过验收的测试包。可用 `node tests/desktop/platform.mjs <解包后的启动程序>` 测首启与重开，`node tests/desktop/precision-export.mjs <启动程序>` 测 RAW 与位深。用已校验的本地模型和相应硬件运行以下对照。设备参数是实际编号。若请求的执行器不可用或回退，测试会失败，不会把 CPU 耗时计作 GPU。Windows 和 Mac 报告的 Node 峰值不包含独立进程和显存，请配合系统工具记录。

```sh
node tests/desktop/vision-perf.mjs --models <模型目录> --runtime <私有ORT目录>
node tests/desktop/vision-perf.mjs --models <模型目录> --device CUDA --index 0 --runtime <私有ORT目录>
node tests/desktop/vision-perf.mjs --models <模型目录> --device DirectML --index 0
node tests/desktop/vision-perf.mjs --models <模型目录> --device CoreML
```

正式发行仍需在 Windows x64 安装版和免安装版、Linux 原生桌面、Apple Silicon Mac 上完成干净安装、旧项目、更新与恢复。对 RTX 3060 Ti + i5-12400F + 16 GiB、RX 9070 XT 等真实设备逐一核对执行器、驱动、冷暖耗时、批量、内存和显存，同时验证缺少组件、算子不兼容、强制 CPU 与取消。Mac 还须实测 MPS、Core ML、签名公证和隔离属性。各生成设备需实际完成所选精度的出图。当前不提供这些未测项目的性能或兼容性保证。
