# ImageStride

**Windows 本地人像修图工作台**　从一张 RAW 样片开始，调好肤色和光线，再把需要的调整同步到整组照片。原片保持只读，修图和模型推理都在本机完成。

[下载安装版](https://github.com/handsomer89/ImageStride/releases/download/v1.0.0/ImageStride-1.0.0-win-x64-setup.exe)　·　[下载免安装 ZIP](https://github.com/handsomer89/ImageStride/releases/download/v1.0.0/ImageStride-1.0.0-win-x64-portable.zip)　·　[校验值](https://github.com/handsomer89/ImageStride/releases/download/v1.0.0/SHA256SUMS.txt)　·　[全部发行版](https://github.com/handsomer89/ImageStride/releases)　·　[预设与工作流](https://github.com/handsomer89/ImageStride-Hub)

![ImageStride 编辑工作区，左侧工具、中央照片、右侧直方图与调色面板，下方为胶片条](docs/assets/windows/editor.png)

## 第一次使用

1. **选择一个 Windows x64 包。** 安装版双击运行，使用默认安装目录或选择一个专用空目录。免安装版先完整解压，再运行 `ImageStride.exe`，保留旁边的文件夹。两个版本共用本机用户资料。首次启动请确认[用户协议](USER_AGREEMENT.txt)与[许可](LICENSE)。
2. **试修一张照片。** 可以从「夏日原野」练习图开始，也可以按 Ctrl+O 导入自己的照片。按 P 收藏，按 Ctrl+1 放大至 100%，按画质提示核对细节。按住空格查看原图。
3. **先做样片，再批量处理。** Shift+S 打开左侧预设，悬停查看示例，单击应用。多选时会处理选中的照片。只想复制部分参数时，选择一张样片，再 Ctrl 加选其他照片，点「批量同步设置」。
4. **检查并导出。** 按 Ctrl+E 打开导出窗口，点「预览本张」核对成片，再另存 JPEG、PNG 等文件。保留原片及其所在目录，照片移动后可用「重新定位」恢复引用。
5. **查找操作说明。** 右上角「帮助 → 打开帮助文档」会用系统浏览器打开随软件安装的[离线帮助中心](public/help/index.html)。可全文搜索选项、查询 RAW 机型、核对配置或打印当前章节。

程序无需另装 Node.js、Python、ComfyUI 或 7-Zip。安装程序和独立程序未使用代码签名证书，Windows 可能显示未知发布者。请从本项目[正式发行页](https://github.com/handsomer89/ImageStride/releases/tag/v1.0.0)获取文件，用 `Get-FileHash -Algorithm SHA256` 核对所下载的文件。开发者可另取源码压缩包。

## 源码版新功能

以下功能已加入源码，页首链接仍为已发布的 1.0.0。**使用 1.0.0 时，需要等带更新功能的新版发布后手动升级一次。** 两个包都从[官方发行页](https://github.com/handsomer89/ImageStride/releases)获取。免安装版请解压到专用空目录。

- 单图放大时先显示「代理预览」。停稳后，资源充足时会显示「加载高清…」和「原尺寸」。16 GiB 电脑用默认自动档也可尝试加载 2400 万像素照片，实际取决于可用内存和编辑内容。若提示「高清受限」，可点 100% 旁的「原片检查」。详见[资源门槛](docs/architecture.md#性能与限制)。
- 首次交互安装时，请在「轻量模型」「精细模型」「暂不下载」中选一项，向导不预选。安装器只记录选择，升级和静默安装跳过此页。选了模型后，首次打开时先接受协议，核对清单，再点「下载所选模型」才开始下载。
- 「设置 → 外观 → 界面语言」可以在简体中文与 English 间即时切换，默认简体中文。语言选择在本机保存，独立参数窗口同步变化。离线帮助目前提供简体中文。
- 「设置 → 更新」可以检查 GitHub 上的正式版本。自动检查默认关闭，开启后每次启动检查一次。发现新版时，设置按钮右上角会显示主题色圆点。
- 支持签名更新的 Windows x64 安装版和免安装版都按「检查更新 → 下载更新 → 更新并重启」操作。保存项目后需再次确认。免安装版保留原目录备份。未配置公钥的构建只提示并引导到官方发行页。详见[使用、验签、恢复与发布](docs/updates.md)。
- 「设置 → 高级设置 → 故障诊断」可查看本机日志、临时开启详细记录、导出诊断包或清除日志。诊断功能不自动上传数据。详见[故障诊断与反馈](#故障诊断与反馈)。

## 你可以怎么用

| 场景 | 操作与说明 |
| --- | --- |
| 一组照片里挑出好表情 | [相似组与选片](docs/culling.md)、[人像复核](docs/portrait-review.md)、[双屏工作区](docs/workspace.md)、收藏与色标、虚拟副本 |
| 高感、逆光、室内混光 | [RAW 解码和机型](docs/raw-info.md)、[降噪和调色](docs/develop.md)、[RGB 与明度曲线](docs/luma.md)、[LUT](docs/lut.md)、[多图对色](docs/harmonize.md)与[后调色](docs/finishing.md) |
| 合照中分别调整人物 | [人像精修](docs/portrait.md)、[肤质](docs/skin-frequency.md)、[体态与背景保护](docs/background-guard.md)、[跨照片人物匹配](docs/matching.md) |
| 调整衣物、背景与光影 | [衣物精修](docs/garment.md)、[背景抠图](docs/matting.md)、[局部蒙版](docs/local-retouch.md)、[光影布置](docs/lighting.md)、[景深](docs/lens.md) |
| 清理杂物或替换局部 | [手动修补](docs/healing.md)、[本机 AI 工作流](docs/workflows.md)、[透明图层和原尺寸合成](docs/generation-hd.md) |
| 统一整组风格 | [整套预设](docs/looks.md)、[预设互换](docs/preset-files.md)、[共享库](docs/hub.md)、[同步与手调保护](docs/product.md)、[原尺寸批量导出](docs/export.md) |

### RAW 与画质

目前正式发行仍为 Windows x64。源码新增 Linux x64 AppImage、macOS Apple Silicon DMG 构建入口，均未发布。环境要求、验证记录和待测项目见[多平台构建与验收](docs/platforms.md)。

三个目标共用[原生多线程解码](docs/native-raw.md)，打包和运行仍需 Windows 实机验证。导入时优先使用随包的 LibRaw 0.22.3，按可用资源自动分配 CPU 线程，无需另装编译器。原生组件缺失或解码失败时，自动尝试 WebAssembly 兼容解码器。页首的 1.0.0 仅使用 WebAssembly。

支持选择 28 种 RAW 后缀。离线机型表来自兼容解码器 LibRaw 0.22.1，列出 1,274 个机型、别名及通用条目，覆盖佳能、尼康、索尼、富士、松下、奥林巴斯、OM SYSTEM、宾得、理光、徕卡、哈苏、飞思等品牌。具体压缩模式仍影响解码，例如部分尼康机型的 HE、HE* 文件受限。详见[实际测试范围和相机表](docs/raw-info.md)。

导入 RAW 时先显示已就绪的照片，其他照片在后台继续导入。带「正在解码 RAW」提示时显示的是缩略图，等完整解码完成再判断锐度。图库使用最长边 340 像素的缩略图，代理和高清预览只保留在内存。「设置 → 高级设置 → RAW 启动缓存」默认关闭。主动启用后，正常退出时最多保存一张普通处理的未加密全尺寸 8 位解码图。高精度原片与代理不写入这份缓存。旧版留存的文件可在同一位置清除。解码器或输出格式变化后，应用会重新读取原片。

新导入的兼容 RAW 和 16 位 RGB PNG 会自动使用[高精度预览与导出](docs/export.md#高级输出)。拖动时使用缩小的代理，停手后自动更新。悬停照片尺寸可看处理后端，需普通处理时会显示原因。旧项目中的照片保留原有显影方式。线性 RAW 不自动提亮，检查高光时可用「原片检查」。

高精度计算保留浮点色阶，按能力使用 WebGPU 或 CPU。JPEG 输出 8 位，PNG 输出 16 位，均嵌入 sRGB ICC。需要保证输出位深或交付 16 位 TIFF 时，在导出窗口的「高级输出」勾选「高精度处理」。经典及 AI 降噪、美肤、修复、衣物、光影、景深与液化可以在高精度照片上处理。图层、照片背景和已存局部修饰图仍有 8 位素材，按原有精度混合到 RGB16 底图。透明输出、放大或资源不足时会说明普通处理原因。手动切换在「设置 → 高级设置 → 高级 · 图像处理精度」。

生成模型的采样分辨率和原片合成尺寸不同，局部生成后可选择分块超分。对 2400 万至 4500 万像素的原片，请在导出前放大检查细节。参阅[渲染和性能边界](docs/rendering.md)。

### 预设与工作流

随软件提供 7 款本地预设、6 条基础工作流。可导入[人像练习包](docs/examples/ImageStride-Portrait.ispack)或[色调练习包](docs/examples/ImageStride-Tone.ispack)。打开「预设 → 导入」，粘贴 `IS2.P.group-portrait.1` 即可查看合照精修样例。工作流口令在「AI 生成 → 导入」中使用。

![用 GitHub 共享库查找预设并查看前后对比](docs/assets/windows/hub.png)

预设和工作流可分别选择 Cloudflare、GitHub 或自建源。Cloudflare 默认开启社区统计。目录和排行每页最多 24 条，选中后按需读取预览。搜索和筛选会使用压缩文字索引。GitHub 源仅分发文件，不获取或上报评分、点赞、下载统计，也不访问 Cloudflare。浏览和下载不会自动应用配方或启动生成。详见[共享库和隐私](docs/hub.md)。

## 设备与模型

| 使用范围 | 配置建议 |
| --- | --- |
| 安装和基础修图 | Windows 10 或更高版本的 x64 系统，建议使用 Windows 11、16 GB 内存、固态硬盘，为安装预留 2 GiB。照片、模型和成片另计 |
| 高像素 RAW、多图层、常规 AI | 建议 32 GB 内存、8 GB 独立显存。常规 AI 可选 CPU、Windows DirectML、可选 CUDA 或 Apple Silicon Core ML。后端取决于本机组件和模型 |
| 本机千问图像生成 | 建议至少 32 GB 内存、16 GB 专用显存，并先运行设备检测。不同后端、精度与分辨率的要求不同，以上为选配建议 |

- **基础修图可离线使用。** 在「设置 → 常用模型」手动选择或切换「轻量模型」（6 个文件，约 54.6 MiB）和「精细模型」（8 个文件，约 185.4 MiB）。只补齐所选清单中缺少的文件。暂不下载也可随时回来选择。
- **也可用到再下载。** 悬停或用 Tab 聚焦因缺模型而变灰的「自然美肤」，可查看所需[视觉模型](docs/model-sources.md)。从工具原有的安装入口核对文件和大小，点「下载所需模型」或「暂不下载」。可取消、继续或重试，支持续传的来源可复用已下载部分。文件通过大小和 SHA-256 校验后才会启用。
- 「设置 → 高级设置 → 模型与算法」可以自选、导入或恢复自动选择。自动算法参考所选档位和已装模型，原有手动偏好继续生效。「设置 → 高级设置 → GPU 加速」可查看和调整[常规 AI 设备](docs/algorithms.md#常规-ai-设备)。默认根据本机推理记录优化选择，也可关闭或手动指定设备。
- 在「设置 → 常用模型 → 生成模型」单独安装[本机生成引擎](docs/generation-runtime.md)，Windows 按设备检测 CUDA、ROCm、XPU 和 CPU，Linux 提供 CPU 和 CUDA 环境，Apple Silicon 使用 MPS 或 CPU。不可用的选项会被禁用。千问权重按组件下载，也可选择已备好的本机文件。设备和模型就绪后可离线使用相应功能。
- 千问图像 2.1 的[上游许可](third_party/qwen-image/LICENSE)仅允许非商业研究与评估，请在使用前阅读相关条款。其他模型、运行库和素材各自适用上游许可。

### 多平台源码版

- AppImage 和 DMG 首次打开时，阅读并同意协议后选「轻量模型」「精细模型」或「暂不下载」。不按内存预选。只有确认清单后才下载模型。
- 常规 AI 默认按任务选可用设备。Windows 和 Linux 上可从「设置 → 高级设置 → GPU 加速」检测并选装 NVIDIA 执行器，需 NVIDIA 驱动、CUDA 13 和 cuDNN 9。生成引擎、视觉模型与此组件分别管理。见[设备选择和回退](docs/vision-backends.md)。
- Linux 和 Mac 的[签名更新](docs/updates.md)只校验并定位本平台文件，须自行替换。Windows 保留安装和免安装更新流程。
- 本机使用 Node.js 24、CMake 和对应编译器。按[构建指南](docs/platforms.md)安装依赖后运行 `npm run dist:linux` 或 `npm run dist:mac`。这些命令不会上传或发布安装包。

## 开发与维护

[工程目录与构建](docs/development.md) · [技术架构](docs/architecture.md) · [交互与快捷键](docs/product.md) · [项目存储](docs/storage.md) · [第三方组件](THIRD_PARTY_NOTICES.md)

在 Windows x64 上使用 Node.js 24 和 npm。打包原生 RAW 组件还需 CMake 3.24 或更高版本，以及 Visual Studio 2022 的 C++ 桌面开发工具（MSVC v143 x64、Windows SDK 和 OpenMP 运行库）。以下命令分别安装锁定依赖、运行单元测试并生成本机发行包。构建不会自动发布到 GitHub。

```powershell
npm ci
npm test
npm run dist:win
```

## 故障诊断与反馈

使用带诊断功能的桌面版时，同意协议后默认在本机记录关键事件。打开「设置 → 高级设置 → 故障诊断」，点「查看最近日志」可看设备摘要和最近最多 100 条脱敏记录。需要复现问题时，可先勾选「详细日志（15 分钟）」，完成后取消勾选。到期或重启后也会自动关闭。

日志只保留白名单内的事件和字段，不记录照片、文件路径、提示词或凭据。诊断功能不做遥测，不生成内存转储。日志有容量限制，强制结束或断电时可能遗漏最近的事件。点「清除本地日志」后需确认，已导出的 ZIP 会保留。详见[离线帮助中的记录范围和保留上限](public/help/index.html#diagnostics)。

如需反馈，请在公开的 [GitHub Issues](https://github.com/handsomer89/ImageStride/issues) 说明软件版本、系统、复现步骤、预期与实际结果。涉及 RAW 时可补充相机型号和压缩设置。应用中的「打开 GitHub Issues」只会联网打开浏览器，不会自动提交。**无需提供私人照片或诊断包。** 如愿附上报告，点「导出诊断包（ZIP）」另存，在本机检查包内三份文本，再手动附加。请勿公开姓名、账号、路径、凭据或项目资料。

[诊断设计、性能实测与复验方法](docs/diagnostics.md)

## 作者与许可

[**handsomer89**](https://github.com/handsomer89) · [ImageStride](https://github.com/handsomer89/ImageStride) · [ImageStride Hub](https://github.com/handsomer89/ImageStride-Hub)

© 2026 handsomer89。除另行标注的材料外，本项目有权许可的自有代码、程序、文档和素材采用 **[CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/deed.zh-hans)**（署名、非商业性使用、相同方式共享，SPDX `CC-BY-NC-SA-4.0`）。分享时请合理署名，保留来源和许可，注明改动。公开分享改编作品时，按相同方式共享你的贡献。

[许可全文](LICENSE) · [用户协议](USER_AGREEMENT.txt) · [第三方许可和源码](docs/agreement.md) · [模型与解码器声明](THIRD_PARTY_NOTICES.md)
