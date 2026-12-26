# ImageStride

**Windows 本地人像修图工作台**　导入一组照片，选好样片，调整光影与肤色，按需同步到其他照片，再逐张精修、批量另存。原片保持只读，编辑和推理在本机运行。

**0.7.0 · Windows x64**　从一张 RAW 到整组成片。双击内置预设，可一起调降噪、肤色、五官、体态、衣物和光影。在「创意」里点选手捧花进行替换，或圈出飞鸟、墙面破损进行局部处理。

[从像素蛋糕上手](docs/pixcake-workflow.md) · [婚宴 RAW 实机对照](docs/comparison-07.md) · [整套预设](docs/looks.md) · [衣物精修](docs/garment.md) · [预设与口令](docs/preset-files.md) · [本机生成工作流](docs/workflows.md) · [调色与 RAW](docs/develop.md) · [人像精修](docs/portrait.md) · [模型中心](docs/model-sources.md) · [导出](docs/export.md) · [项目构建](docs/development.md)

![ImageStride 0.7 创意工作区，在照片旁按任务选择消除、修复、衣物和场景](docs/assets/windows/creative-07.png)

*以上为桌面程序的内置「夏日原野」合成练习片。查看[一键出片](docs/assets/windows/looks-07.png)、[衣物精修](docs/assets/windows/garment-07.png)、[局部替换](docs/assets/windows/region-07.png)和[主题设置](docs/assets/windows/theme-06.png)。*

## 在 Windows 上打开

本地构建后，选择一种方式运行。

- **直接试用**　双击 `release/0.7.0/win-unpacked/ImageStride.exe`。请保留整个 `win-unpacked` 文件夹。
- **安装到本机**　运行 `release/0.7.0/ImageStride-0.7.0-win-x64-setup.exe`。使用默认安装位置或独立空目录，原片、模型和项目请另存。开发包未使用代码签名证书，Windows 可能显示未知发布者。

安装向导展示[用户协议](USER_AGREEMENT.txt)和[许可证](LICENSE)，完成页保留重读链接。首次启动需单独确认，拒绝时退出，不打开项目或下载模型。之后可在「设置 → 关于」查看作者、版本、项目地址和条款。见[安装与启动说明](docs/agreement.md)。

Git 仓库存放源码，构建产物留在本地。开发环境使用 Windows x64、Node.js 24 与 npm。首次安装依赖和获取打包工具需要网络。

```powershell
npm ci
npm start
```

运行 `npm run build:win -- --publish never` 同时生成安装包和独立程序。运行 `npm run samples` 在 `release/0.7.0/samples/` 生成 10 份[练习文件](docs/examples/portrait.md)，包括 12 款人像和 4 款婚宴预设包、单款文件、分享口令、XMP 和 3 份生成工作流。详见[构建和验收说明](docs/development.md)。

## 选择需要的 AI 功能

安装时可以一项都不选，也可勾选需要的常规视觉模型，程序在首次启动确认协议后下载。点击顶栏「模型与算法」可补装、移除或指定默认模型。**默认先尝试国内可访问的源并直连**，完成后核对大小和 SHA-256。所有直连失败后才提供自选的系统代理重试。系统全局 VPN 或 TUN 仍可能接管流量。

| 工作内容 | 建议勾选 | 从空库开始 |
| --- | --- | ---: |
| 五官、瘦脸、轻量身形 | 人像基础 | 9.1 MiB |
| 双网络祛瑕、AI 匀肤、合照增强、精细姿态 | 人像精修 | 301.3 MiB |
| 分离人物与背景、头发、肤色和衣物 | 选区与换底 | 40.3 MiB |
| 点选物件、从衣物中排除花束 | SAM 2.1 Hiera Small 编码器和解码器 | 147.4 MiB |
| 二倍尺寸与分区超清 | Real-ESRGAN 或 QuickSRNet，分区时另需智能选区 | 4.6 MiB 起 |
| 跨照片人物匹配 | SFace 和面部精修 | 40.5 MiB |
| AI 降噪 | DRUNet 或 NAFNet | 124.5 / 56.2 MiB |
| 光影和景深 | 光影与景深，包含 Depth Anything V2 Small 和当前人物选区方案 | 画质优先 119.2 MiB，轻量优先 63.0 MiB |

**「算法选择」默认画质优先**，也可一键切换轻量方案。按当前方案勾选时只选缺少的依赖，确认下载后才联网。两套方案从空库分别约 586.5 / 77.1 MiB，全部 17 份常规视觉权重共 863.6 MiB。支持断点续传和离线文件夹导入。详见[模型清单、原始文件和许可](docs/model-sources.md)。

打开照片后，9 组工具支持「本图对比」。只要有两种可用方案，就能比较人脸和姿态定位、祛瑕、匀肤、磨皮、降噪、超清、抠图或深度。按住 A、空格、B 分别查看左侧、原图、右侧。满意后可设为默认，已编辑的照片保留原有参数。跨照片匹配另有[头像复核界面](docs/matching.md)。见[算法选择与本图对比](docs/algorithms.md)。

### 需要用千问修图时

到「模型与算法 → 生成模型」选择可信的 ComfyUI 本地环境，复用已有模型库或按需下载。程序内置 6 种操作与 21 个模板，不必手接节点。Turbo INT8 默认为 16.10 GiB，社区版 Turbo INT4 实验方案约 10.45 GiB，已有 VAE 时可单独关联 INT4 文件夹。这里只列磁盘占用，显存与系统内存另计。标准版 INT8 提供独立选项，未在本轮真机上采样。

[千问公开许可](https://huggingface.co/Qwen/Qwen-Image-2.1-Turbo/blob/main/LICENSE)仅允许非商业研究或评估。请先确认当前用途符合许可。安装包不含千问、Python 或 ComfyUI。详见[本地安装](docs/qwen-weights.md)、[低显存实测](docs/qwen-low-memory.md)和[其他模型调研](docs/generative-models.md)。

![在同一位置比较两种超清方案](docs/assets/windows/algorithm-05.png)

## 试修第一组照片

1. 点左上角小房子进入「本地项目」，直接导入照片或文件夹，首张成功解码后新建项目。也可以先命名再导入。在已有项目按 Ctrl+O 或 Ctrl+Shift+O 追加照片。
2. 在「图库」按星级、旗标、色标、RAW 或编辑状态筛选。按 I 查看照片信息，P 留用、X 排除、U 清旗。点击「去挑图」检查曝光、清晰度和相似构图，按需启动[人像复核](docs/portrait-review.md)，放大检查闭眼和面部细节。
3. 双击照片进入「精修」。高感 RAW 可以从「调色」点「一键降噪」，打开「高光保护」，到「细节 · 降噪 → 100% 对比」检查发丝、暗部和衣料。也可直接进入「预设 → 推荐 → 一键出片」，双击「高感婚宴精修」试修。
4. 合照先在人像面板确认「所有人」，再点头像单独调脸型、眉眼和肤色。肩颈和身形只调整可靠定位的部位。到「衣物」检查上衣、下装和颜色范围，用「保护手持物」把花束排除。
5. 想复用整张照片的调整，点「保存整套」。可导入[12 款人像练习包](docs/examples/ImageStride-Portrait.ispack)或[4 款室内婚宴预设](docs/examples/ImageStride-Wedding.ispack)。Ctrl+C 复制，Ctrl+V 挑选要粘贴的内容。多选时 Ctrl+Shift+S 打开同步，默认保留手调，Ctrl+Z 整批撤销。
6. 擦除杂物、替换花束、修复墙面时进入「创意 → AI 工具」，可直接搜索要完成的任务。用手绘或点选确定范围。生成前核对选区，生成后检查透明层，再决定是否添加为图层。
7. 按 Ctrl+E 或 Shift+E 核对导出方案和命名。可以只给成片套一款预设，保留图库中的原有编辑。试算或预览后放大检查，确认再导出。按 Ctrl+S 查看本次导出任务，失败项可单独重试。

## 已实现功能

| 模块 | 0.7.0 |
| --- | --- |
| 项目管理 | 本地项目、搜索、重命名、回收站、SQLite 自动保存、原片重新定位、虚拟副本 |
| [图库与选片](docs/culling.md) | 直接导入、最近打开、搜索、项目筛选、星级色标、留用与排除、自动下一张、相似组、照片信息、批量创建虚拟副本 |
| 精修 | 单图、对比、参考、[裁剪构图](docs/crop.md)、旋转翻转、液化、[污点修复、修补、仿制图章和智能消除](docs/healing.md) |
| 专业调色 | RGB 直方图、白平衡、自动影调、八色 HSL、总曲线与单通道曲线、径向和线性渐变、亮度范围、羽化及反选 |
| [后调色](docs/finishing.md) | 色阶、颜色分级、可选颜色、校准、独立影调、导出 Cube 和[多图色彩统一](docs/harmonize.md) |
| [细节与降噪](docs/develop.md) | RAW 影调、高光保护、Bayer 解码降噪、亮度与颜色降噪、减少彩斑、[DRUNet / NAFNet](docs/neural-denoise.md)、混合处理、100% / 200% 局部对比、锐化蒙版、亮部细节、纹理和清晰度 |
| [光影重塑](docs/lighting.md) | 经典打光和深度重建，八种光型、四套棚拍布光、最多四盏灯，支持画布定位和分区打光 |
| [镜头虚化](docs/lens.md) | 五种光斑、自动和点选对焦、焦内范围、前后景独立强度、深度查看与修正笔刷 |
| 人像精修 | 按头像或画布选人，保纹、祛瑕、AI 匀肤、[高低频磨皮与中性灰](docs/skin-frequency.md)、[肤色校正、淡化颈纹和双下巴、闪光反色与眉眼清晰](docs/portrait-colour.md) |
| [衣物精修](docs/garment.md) | 上衣与下装分开去皱、去尘去毛、淡化汗渍、白衣提亮、深衣细节、局部换色、笔刷修正和手持物保护 |
| [面部与身体](docs/portrait-shaping.md) | 7 个脸型预设、47 项脸部五官调整和 17 项全身调整。部分支持左右解锁，显示项目取决于检测到的部位。可切换[轻量与精细姿态](docs/pose-compare.md) |
| 按人同步与背景保护 | [按人查找、人工核对与参数同步](docs/matching.md)，[瘦脸瘦身背景保护、手动液化、局部冻结](docs/background-guard.md) |
| 分区与背景 | 最多 8 层智能选区，[头发与身体皮肤](docs/local-retouch.md)、笔刷增减与局部调色，[换底](docs/background.md)、虚化、透明 PNG 和边缘调整 |
| 风格与细节 | [Cube 滤镜](docs/lut.md)、[16 类 76 款预设、整套保存、组合、明细选择、分类、收藏、ISLOOK、ISPACK、口令和部分 XMP 互换](docs/preset-files.md)、[全图或分区超清](docs/detail.md) |
| [本机生成](docs/workflows.md) | 指令修图、点选或手绘局部重绘、参考图替换与修复、添加物件、更换背景、扩图和文字生图。支持衣物、天空、背景 RGBA 图层及工作流分享 |
| [创意与交付](docs/export.md) | 30 个工具入口、文字与图片图层、阴影、混合模式、透明度、选择性同步、导出方案、临时套用预设、文件大小试算和成片检查、后台任务、取消和失败项重试 |

![人物、衣物和背景选区](docs/assets/windows/masks.png)

## 性能与边界

- **显卡**　预览与调色使用 WebGL 2，MediaPipe 定位优先请求 GPU，合照增强、人物匹配、深度、祛瑕、AI 匀肤、精细抠图、AI 降噪和超清使用 ONNX Runtime，优先 DirectML。点击顶栏 GPU / CPU 查看实际后端和耗时。以上常规功能无需另装 Python 或 CUDA。生成式修图另用本机 NVIDIA CUDA 环境。
- **硬件目标**　优先适配 8 GB 显存、16 或 32 GB 内存。自动模式在系统内存低于 20 GiB 时缩小预览与缓存。也可点顶栏 GPU → 内存模式 → 节省显存与内存，下次启动生效。导出仍可用原尺寸。已在 RTX 5070 Ti 16 GB、32 GB 内存上做过[两种缓存模式的 2400 万像素实测](docs/rendering.md)。8 GB、12 GB 显卡及 16 GB 内存尚待真机验证。
- **设置 → 性能**　生成模型可选自动、节省资源、均衡和连续精修。按实际余量分段加载或短时复用，可立即释放，退出后结束引擎，磁盘上的模型保留。见[缓存策略](docs/generation-cache.md)。设置里提供葱绿等六种主题色。高负载生成、AI 超清预览和包含 AI 降噪或超清的导出使用红色启动按钮。
- **RAW**　通过 [LibRaw](desktop/raw/NOTICE.md) 在独立线程中解码。实测样片包含 CR2、NEF、KDC 和测试 DNG。兼容的 Bayer 原片可在解码阶段使用 FBDD。两种 AI 降噪都作用于解码后的 RGB。取决于相机和压缩方式，扩展名不保证兼容。高光保护用临时 16 位线性数据回收部分亮部层次。目前是 8 位 sRGB 编辑链路，尚不支持 16 位全流程、ICC 软打样和 EXIF 保留。
- **项目数据**　照片保留在原目录，桌面版在本机保存引用、缩略图与调整。请保留原片。浏览器原型的 IndexedDB 数据不会自动迁移。关闭或切换项目后，已保存的编辑状态可恢复，撤销历史不会保留。
- **人像与挑图**　遮挡、极小脸和大侧脸可能漏检。自动修饰可能影响痣、雀斑、妆容及背景线条。请在原图比例下检查。单目相对深度和局部背景修复是估算，透明材质、遮挡和复杂重复纹理可能产生错误。跨片匹配仅提供候选，特征不写入项目。浏览器版主要用于交互验证，只有桌面版支持模型中心。

## 项目与许可

作者 [handsomer89](https://github.com/handsomer89)　·　[GitHub 主仓库](https://github.com/handsomer89/ImageStride)

[个人非商业使用许可 1.0](LICENSE)适用于本项目有权许可的自有内容。允许自然人为个人非商业目的免费使用、学习、修改并按条件分享。未经另行书面许可，不可用于商业修图、收费交付或机构部署。源码公开，使用范围有限制。第三方组件和模型遵守各自许可。

[用户协议](USER_AGREEMENT.txt) · [第三方声明](THIRD_PARTY_NOTICES.md) · [交互设计](docs/product.md) · [技术架构](docs/architecture.md) · [开发约定](AGENTS.md)
