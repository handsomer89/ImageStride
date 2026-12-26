# 工程目录与 Windows 构建

[项目首页](../README.md) · [架构](architecture.md) · [项目存储](storage.md) · [渲染与性能](rendering.md)

## 目录边界

| 目录 | 职责 |
| --- | --- |
| [desktop](../desktop/) | Electron 主进程、预加载、文件授权、原生导出、SQLite 和硬件资源规划。`raw/` 隔离 LibRaw 解码。 |
| [installer](../desktop/installer/) 和 [agreement](../desktop/agreement/) | 安装向导、协议合并与首次启动离线页面。进入项目的条件由 [agreement.cjs](../desktop/agreement.cjs) 核对。 |
| [models](../desktop/models/) 和 [ai](../desktop/ai/) | 视觉模型清单、直连下载、校验与离线导入，ONNX Runtime 独立进程、分块推理和计算图模板。 |
| [desktop/generation](../desktop/generation/) | 千问权重与运行环境发现、请求校验、Python 适配器、引擎复用、取消和生成文件入库。 |
| [src/app](../src/app/) 和 [src/platform](../src/platform/) | 工作区与任务编排、预览缓存、桌面接口、编辑素材传输和浏览器存储适配。 |
| [src/core](../src/core/) | 项目和编辑结构、历史回放、同步与变换。`presets/` 管理内置配方、分类、组合、预设包和口令。 |
| [src/engine](../src/engine/) | 预览与导出共用的计算路径。`develop/`、`finishing/`、`harmonize/` 分别处理原片细节、后调色和多图统一。 |
| [portrait](../src/engine/portrait/) 和 [healing](../src/engine/healing/) | 人像识别、单人参数、局部皮肤修饰和形变，手动修复的取样、笔画回放与预览。蒙版、光影、景深、背景保护和跨片匹配各有独立目录。 |
| [src/engine/generation](../src/engine/generation/) | 工作流格式、选区和画幅计算、透明层检查与合成。工作流窗口和预设列表在 [src/features/generation](../src/features/generation/)。 |
| [src/features](../src/features/) | 按场景组织组件、状态和样式。`library/` 管理选片，`editor/canvas/` 管理裁剪，`presets/` 管理预设交互，`export/` 管理导出方案和后台任务，`appearance/` 管理设置。 |
| [tests](../tests/) 和 [scripts](../scripts/) | 单元、浏览器和桌面测试，合成样片、图标构建和独立测试模型准备。 |
| [src/assets](../src/assets/) 和 [third_party](../third_party/) | 公开样片、浏览器检测资源和第三方声明。Windows 安装包不含视觉或生成模型权重。 |

新增调整先定义默认值、逐人覆盖、同步范围和旧数据兼容规则，再接入预览与导出共用的像素路径。GPU 实现同时检查 CPU 误差与失败回退。新增大字段时核对[去重字段](../desktop/asset-fields.mjs)。原生文件操作留在主进程，预加载只暴露用途明确的调用。

## 构建和验证

使用 Node.js 24 和 npm，在 Windows PowerShell 的仓库根目录执行。以下命令来自 [package.json](../package.json)。

| 命令 | 用途 |
| --- | --- |
| `npm ci` | 按锁文件安装依赖。 |
| `npm run dev` | 调试浏览器界面。桌面文件接口、SQLite、RAW 和本机生成服务需使用桌面版。 |
| `npm start` | 构建桌面界面并用 Electron 运行源码版。使用正式用户资料，自动验收请用下方的隔离测试。 |
| `npm test` | 运行单元测试。部分目录连接防护用例需要创建临时目录连接的权限。 |
| `npm run build` 后执行 `npm run test:ui` | 类型检查，生成两份单文件前端，验收浏览器离线交互与 GPU、CPU 对照。Windows 默认使用 Edge。 |
| `npm run build:editor` 后执行 `npm run test:desktop` | 构建桌面前端并对源码版运行冒烟测试，含[合成 Bayer DNG](../tests/fixtures/dng.mjs)。 |
| `npm run pack:win` | 生成 Windows x64 独立程序目录。 |
| `npm run build:win -- --publish never` | 同时生成 NSIS 安装包和独立程序目录，不向外发布。 |
| `npm run test:win` | 检查打包资源、快速关闭、正常启动、基础编辑、图层、保存重开和空模型中心。 |
| `npm run test:workflow` | 验收 0.6.0 新增桌面流程，生成部分只检查界面与工作流，不运行千问采样。 |
| `npm run test:upgrade` | 使用本地 0.4.0 与 0.5.0 旧包及独立资料库验证升级、首次协议、原图、预设和模型偏好。 |
| `npm run samples` | 从仓库参数文件生成本地练习预设包、口令、XMP 及三份固定种子的工作流。 |
| `npm run test:samples` | 生成上述 7 份示例，在隔离的 Windows 桌面版导入，验证应用、撤销与重启，不执行扩散。 |
| `npm run test:generation` | 显式运行本机 CUDA 生成、不同工作流与透明图层验收。需提前准备生成环境和权重。 |
| `npm run test:ai` | 检查人像、合照、修补和匀肤、智能选区、换底、超清及移除模型后的恢复。 |
| `npm run test:studio` | 检查算法对比、原尺寸降噪、光影、景深、形变保护和跨照匹配。可用 `IMAGESTRIDE_TEST_RAW` 指向获准使用的高 ISO Bayer 原片。 |

正文来自根目录 [USER_AGREEMENT.txt](../USER_AGREEMENT.txt) 和 [LICENSE](../LICENSE)。[打包配置](../electron-builder.cjs)为 NSIS 生成合并文本，保留程序包内原文并在安装目录提供可读副本。运行 `node tests/desktop/installer.mjs <makensis.exe 路径>` 可单独编译隔离向导，验证协议页、完成页、模型选择和静默路径。详见[协议验收](agreement.md)。打包依赖 Electron Windows 运行时与 NSIS 工具。可以用 `ELECTRON_BUILDER_CACHE` 指向已核验的本机缓存。

## 桌面测试与模型准备

两组新增测试默认读取 `release/<版本号>/win-unpacked/ImageStride.exe`，可先运行 `npm run pack:win`。也可用 `npm run test:workflow -- <EXE 路径>` 指定程序。[测试入口](../tests/desktop/workflow-suite.mjs)串行运行子项，分配独立图库，通过真实界面确认协议。旧版无协议页时直接继续。

- `npm run models` 只列出普通视觉模型。按需执行 `npm run models -- face yunet pose-lite detail` 准备常规工作流测试所需的离线缓存。测试覆盖协议和设置、图库、裁剪、手动精修、调色、人像、预设、透明 PNG 和后台导出，包含人脸框和超清预览并发检查。
- 另设 `IMAGESTRIDE_TEST_PIXCAKE` 指向[四份手动参考导出](comparison-06.md)的目录时，`test:workflow` 才运行照片对照，不会启动其他修图软件。
- 生成验收还要准备 `segment` 和 `matte`，可用 `npm run models -- segment matte`。另需让隔离测试能发现已安装的受信任 ComfyUI 环境、支持 BF16 的 CUDA 版 PyTorch 和[千问 Turbo INT8 三个组件](qwen-weights.md)。`test:generation` 只为测试子进程启用真实生成，不代为下载权重。普通视觉模型的 `all` 不包含千问。已下载两份四位量化文件时可把 `IMAGESTRIDE_TEST_QWEN_INT4` 设为含这些文件的文件夹绝对路径，另行验收补充目录与同种子精度对比。 配合 `IMAGESTRIDE_TEST_ECONOMY=1` 可再跑节省资源的 512 档，记录窗口响应、编码设备、内存与显存读数。
- 对完整视觉模型套件可执行 `npm run models -- all`。准备脚本直连下载至 `.local/models/`。已有缓存时可用 `IMAGESTRIDE_TEST_MODELS` 指向其他目录，[测试准备](../tests/desktop/model-cache.mjs)会核对摘要。只有显式设置 `IMAGESTRIDE_TEST_DOWNLOAD=1` 才让模型中心用例尝试联网下载。
- 单独运行 `node tests/desktop/upgrade.mjs release/0.4.0/win-unpacked/ImageStride.exe release/0.6.0/win-unpacked/ImageStride.exe` 检查旧库迁移。准备 `face`、`pose-lite`、`pose-heavy` 和 `yunet`。真实超清单测可通过 `IMAGESTRIDE_DETAIL_TEST_MODEL` 指定已核对的 ONNX，设置 `IMAGESTRIDE_DETAIL_TEST_DML=1` 检查 DirectML。

## 本地目录与性能检查

- `dist/` 保存前端，`release/<版本号>/` 保存独立程序和安装包。`.local/` 保存隔离资料、样片、临时缓存、截图和报告。用户正式资料另存。不要提交上述产物、个人原片、模型权重或凭据。
- `npm run benchmark:portrait` 将内置样片放大到 6000 × 4000，检查两种编辑器内存模式下的工作集、专用显存和导出。`-- --learned` 增加人像及选区模型，`-- --studio` 检查降噪、形变保护、光影与景深。结果位于 `.local/perf-portrait-*/report.json`。
- `npm run benchmark:win` 需要获准使用的 CR2 和 NEF，分别放在 `.local/raw-lab/sample0.CR2` 和 `.local/raw-lab/sample2.NEF`，结果位于 `.local/benchmark-*/report.json`。
- [人像效果对照](../tests/desktop/retouch-effects.mjs)和[姿态对照](pose-compare.md)会将原图和结果嵌入离线报告。只选可公开的测试图。将报告按[索引规则](../tests/desktop/report-index.mjs)放入 `.local/comparisons/`，执行 `node tests/desktop/report-index.mjs .local/comparisons` 和 `node tests/desktop/check-reports.mjs .local/comparisons`，检查页面与交互。
