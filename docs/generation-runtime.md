# 在 ImageStride 内安装生成引擎

Windows x64 桌面版使用独立的本机推理进程。在「设置 → 模型与算法 → 生成模型」中即可准备运行库和千问权重。无需另装或启动 ComfyUI、Python 或 7-Zip。普通照片编辑与[常规视觉模型](model-sources.md)不依赖此引擎。

## 首次使用

1. 在「本地生成引擎」查看系统识别的设备。多显卡电脑优先推荐 NVIDIA。其他设备需要匹配下表中的运行库。未检测到相应硬件或已知不支持的设备会标为不可用。
2. 点击「安装生成引擎」。ImageStride 按设备选择官方包，列出本次下载字节数和所需空间。仅在点击后联网。可在页内勾选直连失败后重试系统代理。已准备官方文件时，可用「导入离线包」选择固定版本的 `.7z` 文件，原包保留。
3. 校验和解压完成后，程序用小矩阵在本机检查所选后端及 INT8、INT4 算子。检测不加载照片或模型权重。如果只有一种精度可运行，程序会选中兼容方案并禁用另一种。更新驱动后可点「重新检测」。从已安装的其他引擎切回时，用「切换到此设备」或「检查并启用」。
4. 在[千问图像 2.1](qwen-weights.md)中单独准备主模型、编码器与 VAE。可关联只读文件夹或确认下载缺少的组件。千问公开许可仅限非商业研究或评估。权重和引擎都准备好后，可在离线状态下使用内置工作流。

## 如何选设备

| 设备 | 固定运行库 | 官方包大小 | 首次安装预留空间 |
| --- | --- | ---: | ---: |
| NVIDIA | Python 3.13、PyTorch 2.14.1 + CUDA 13.0 | 1.83 GiB | 6.56 GiB |
| AMD | Python 3.12、PyTorch 2.9.1 + ROCm 7.2.1 | 1.48 GiB | 7.83 GiB |
| Intel | Python 3.13、PyTorch 2.14.1 + XPU | 1.31 GiB | 6.88 GiB |

表中预留空间按原始归档、解压数据和 512 MiB 临时余量估算。权重、照片和生成结果另计。CPU 模式使用已安装引擎中的 CPU 运行库。首次仅安装 CPU 时采用含官方 CPU 启动方案的 NVIDIA 包，不需要 NVIDIA 显卡。CPU 速度较慢，用完即释放，显卡检测失败时须主动选择 CPU。CPU 和核显共用系统内存，程序会按主模型与编码器中较大的文件、两倍 VAE 大小和 2 GiB 余量排除内存不足的方案。运行时还会检查实际可用内存。

- **NVIDIA** 建议使用支持 CUDA 13 的显卡与驱动。兼容性检查不会放在每张图片的生成路径上，仍按本机资源档位使用[引擎缓存](generation-cache.md)。
- **AMD** 根据 Windows 11 上的 [ROCm 7.2.1 Radeon 设备表](https://rocm.docs.amd.com/projects/radeon-ryzen/en/docs-7.2.1/docs/compatibility/compatibilityrad/windows/windows_compatibility.html)与 [Ryzen AI 设备表](https://rocm.docs.amd.com/projects/radeon-ryzen/en/docs-7.2.1/docs/compatibility/compatibilityryz/windows/windows_compatibility.html)预筛选。查询到 AMD 适配器不代表它能运行此版 ROCm。
- **Intel** 根据 [PyTorch 2.14 的 XPU 支持表](https://docs.pytorch.org/docs/2.14/notes/get_start_xpu.html)识别 Windows 11 上的 Arc 独显和 Arc 核显。普通 Intel Graphics、UHD 与 Iris Xe 等未通过这一预筛选。常规编辑功能能用 DirectML 时，千问仍需另行通过 XPU 检测。

运行库能加载并通过小型算子检查，仅说明当前后端可执行所测操作。完整图片仍受内存、显存、驱动和具体模型影响。

**历史实测**　在正式版发布前的 Windows 构建上，使用上表的官方 NVIDIA 包在 RTX 5070 Ti 与 CPU 上完成了离线导入和两种量化的算子检查。另用 RTX 5070 Ti 运行一次 Turbo INT8 纯文字静物生成，512 × 512、8 步，工作进程报告耗时 33.95 秒、峰值显存 9,162 MiB。这次实验没有测试 CPU、AMD 或 Intel 的完整出图过程。

## 下载、校验和清理

下载和离线导入使用相同的[固定清单](../desktop/generation/engine-catalog.cjs)，依据 [Comfy-Org v0.50.0 发布页](https://github.com/Comfy-Org/ComfyUI/releases/expanded_assets/v0.50.0)逐项核对。选择设备后，界面中的「引擎来源、许可与清理」会显示文件名和摘要。

| 官方归档 | 字节数 | SHA-256 |
| --- | ---: | --- |
| [NVIDIA](https://github.com/Comfy-Org/ComfyUI/releases/download/v0.50.0/ComfyUI_windows_portable_nvidia.7z) | 1,970,315,900 | `ee186ed7678eba4ce4afde6c1d4c0ff8eff708043fa7bf926c2bdb28e7b59f1d` |
| [AMD](https://github.com/Comfy-Org/ComfyUI/releases/download/v0.50.0/ComfyUI_windows_portable_amd.7z) | 1,587,621,825 | `e225d57f159956f0625d7118ce92f6a370e01d71751b7440c55cb3ed8baf7563` |
| [Intel](https://github.com/Comfy-Org/ComfyUI/releases/download/v0.50.0/ComfyUI_windows_portable_intel.7z) | 1,403,003,776 | `85404bb9242ed73f56c0eef7eb67f766433632744ecd93bfbb4789f6a146bbc7` |

- 在下载、校验、解压和算子检查时均可取消。中断的下载可续传，需要重新下载整包时会要求再次确认。解压中止后，已校验的下载包可用于离线重试。
- 应用仅在用户数据目录 `engines/<设备包>-0.50.0/` 中启用带有安装记录的引擎。解压先写入同一卷的新临时目录。通过完整归档校验、关键文件与千问节点检查后，才以重命名方式启用。已占用或被重定向的目录会阻止安装。不要直接迁移解压目录，换电脑时请重新导入官方归档。
- 程序只解出 `ComfyUI` 核心目录与 `python_embeded`，使用自带的[适配脚本](../desktop/generation/qwen_worker.py)运行内置流程。程序不扫描其他推理环境，不设置系统 PATH，不启动 ComfyUI 服务，也不执行第三方节点、启动脚本或更新脚本。
- 在「引擎来源、许可与清理」中可分别移除专用引擎或清理下载缓存。移除引擎前会列出专用目录并要求确认。请勿把照片、权重或项目手动放进该目录。模型缓存保存在单独的 `diffusion` 目录，已关联的外部权重保持只读。

## 开发与打包

Windows 安装版和独立版都在 `resources/generation` 放置适配脚本与已核对的解压工具。离线安装时，将官方归档保存在安装目录之外，在应用内选择「导入离线包」。手动把归档放进已安装的程序目录，可能触发[升级与卸载的目录保护](agreement.md#安装目录与升级)。不要向仓库提交归档、解压目录或模型。分发前请逐项核对[第三方许可与来源](../THIRD_PARTY_NOTICES.md)。

`node --experimental-strip-types --test tests/unit/generationEngines.test.ts tests/unit/generationService.test.ts tests/unit/qwenAssets.test.ts` 使用隔离临时目录和模拟包验证安装、拒绝错误摘要、取消续传、进程选择和文件保护。测试无需访问已有 ComfyUI 环境。
