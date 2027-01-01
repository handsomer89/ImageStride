# 工程目录与桌面构建

Linux 和 Apple Silicon 的前置工具、打包、首启测试与本机签名边界详见[多平台构建与验收](platforms.md)。

[项目首页](../README.md) · [架构](architecture.md) · [项目存储](storage.md) · [渲染与性能](rendering.md)

## 目录边界

| 目录 | 职责 |
| --- | --- |
| [desktop](../desktop/) | Electron 主进程、预加载、文件授权、原生导出、SQLite 和硬件资源规划。`raw/` 隔离 LibRaw 解码。 |
| [desktop/diagnostics](../desktop/diagnostics/) | 本机事件白名单、异步批量写入和离线 ZIP。新增事件须同步检查[隐私边界和验证方法](diagnostics.md)。 |
| [installer](../desktop/installer/) 和 [agreement](../desktop/agreement/) | 安装向导、协议合并与首次启动离线页面。进入项目的条件由 [agreement.cjs](../desktop/agreement.cjs) 核对。 |
| [models](../desktop/models/) 和 [ai](../desktop/ai/) | 视觉模型清单、直连下载、校验与离线导入，DXGI 设备识别、ONNX Runtime 独立进程、分块推理和计算图模板。 |
| [desktop/generation](../desktop/generation/) | 自管生成引擎的安装校验、量化兼容性检查、权重目录、请求校验、Python 适配器、复用和结果入库。 |
| [desktop/hub.cjs](../desktop/hub.cjs) 和 [hub-index.mjs](../desktop/hub-index.mjs) | [共享源管理](../desktop/hub-sources.cjs)、口令与条目校验、网络请求及本机缓存。预设默认使用 Cloudflare，模型目录固定从 GitHub 读取。 |
| [src/app](../src/app/) 和 [src/platform](../src/platform/) | 工作区与任务编排、预览缓存、桌面接口、编辑素材传输和浏览器存储适配。 |
| [src/core](../src/core/) | 项目和编辑结构、历史回放、同步与变换。[cropGeometry.ts](../src/core/cropGeometry.ts) 统一手动和预设裁剪的几何计算。[presets/](../src/core/presets/) 管理本地配方、预览图、提取、分类、组合和预设包。[hub.ts](../src/core/hub.ts) 连接共享库和导入器。 |
| [src/engine](../src/engine/) | 预览与导出共用的计算路径。`develop/`、`finishing/`、`harmonize/` 分别处理原片细节、后调色和多图统一。 |
| [portrait](../src/engine/portrait/)、[garment](../src/engine/garment/) 和 [healing](../src/engine/healing/) | 人像识别、单人参数、皮肤修饰和形变，衣物选区、分界和面料调整，手动修复的取样与回放。蒙版、光影、景深、背景保护和跨片匹配各有独立目录。 |
| [src/engine/generation](../src/engine/generation/) | 工作流格式、选区和画幅计算、透明层检查与合成。工作流窗口和预设列表在 [src/features/generation](../src/features/generation/)。 |
| [src/features](../src/features/) | 按场景组织组件、状态和样式。`library/` 管理选片，`editor/canvas/` 管理裁剪，`presets/` 管理预设交互，`export/` 管理导出方案和后台任务，`appearance/` 管理设置。 |
| [src/features/workspace](../src/features/workspace/) | 布局与保存、网格几何、面板手柄、快捷菜单和工作区交互。工具、剪裁、蒙版等像素操作仍由相应编辑模块处理。 |
| [tests](../tests/) 和 [scripts](../scripts/) | 单元、浏览器和桌面测试，合成样片、图标构建和独立测试模型准备。 |
| [src/assets](../src/assets/) 和 [third_party](../third_party/) | 公开样片、浏览器检测资源和第三方声明。Windows 安装包不含视觉或生成模型权重。 |

新增调整先定义默认值、逐人覆盖、同步范围和旧数据兼容规则，再接入预览与导出共用的像素路径。GPU 实现同时检查 CPU 误差与失败回退。新增大字段时核对[去重字段](../desktop/asset-fields.mjs)。原生文件操作留在主进程，预加载只暴露用途明确的调用。

## 维护界面语言

在 [src/i18n](../src/i18n/index.ts) 的语言列表注册语言，使用按功能划分的本地目录。简体中文作为原文与回退。新增固定文案时用 `tr('设置')`，动态消息使用 `tr('已导入 {0} 张', count)` 这样的完整模板，在英文目录写入 `Imported {0} photo{0:s}`。可调换参数位置，复数后缀支持 `s`、`es`、`ies`。元数据、项目名和用户输入放在参数中，内部枚举和存储值不翻译。对子菜单、空状态、校验错误、标题、无障碍名称和原生窗口一并检查。日期使用当前界面区域，拍摄时间保留相机本地时刻。

[首次确认页面](../desktop/agreement/)和[主进程](../desktop/locale.cjs)单独加载静态文案，需同步维护。系统对话框的系统按钮随操作系统。许可原文、用户协议、模型和共享库作者的内容保留原语言。更新离线手册时维护中文版本。运行 `npm test` 检查目录冲突、插值、复数和用户输入，再用英文检索工具并确认小窗口可完整操作。

## 扩展修图预设

[初始目录](../src/core/presets/catalog.ts)包含 [7 款基础预设](looks.md)。[6 个基础生成工作流](workflows.md)使用独立的 `.isflow` v1 格式。新增公共资源放在独立的 [ImageStride-Hub](https://github.com/handsomer89/ImageStride-Hub) 条目中，口令包含资源类型、标识和版本。预设和模型分别使用 `IS2.P.`、`IS2.M.`。本地导出不发布条目。

1. **声明和读取**　为 [Preset](../src/core/model.ts) 添加可选字段，在 [presetFiles.ts](../src/core/presetFiles.ts) 同时检查读写白名单、数值范围和空配方。ISLOOK 和 ISPACK 使用 v2，接收端忽略无效预览并继续校验参数。`hubCode` 仅在本机保留。无法映射到 XMP 的项目应列在 [xmpExport.ts](../src/core/presets/xmpExport.ts) 的跳过清单。
2. **提取和选择**　检查 [capture.ts](../src/core/presets/capture.ts) 的参数提取、分组过滤、搜索和排除提示，再对齐 [SyncDialog](../src/features/editor/SyncDialog.tsx) 和 [明细](../src/features/presets/PresetContents.tsx)。单人调整可提取为共用值，智能选区可逐层勾选。裁剪比例单独选择，尽量保留目标照片的构图中心。人脸和姿态坐标、模型修补块、手绘蒙版、冻结区、衣物分界、原片和生成图层留在项目内。
3. **查看和应用**　[LookBook](../src/features/presets/LookBook.tsx) 展示本机预设，单击或按 Enter 请求应用。用[整套处理](../src/app/useLookApplication.ts)统一调度解码、定位、降噪和渲染。增加模型依赖时同步 [RequiredModels](../src/features/presets/RequiredModels.tsx) 和[缺失模型说明](../src/features/presets/modelNotes.ts)。
4. **输出**　[导出窗口](../src/features/export/ExportDialog.tsx) 的临时修图预设只作用于本批快照，按张处理。[导出准备](../src/features/export/prepareLook.ts) 在确定 RAW 解码参数后按需读取原片，复用解码结果。[编码器](../src/features/export/encodeOutput.ts) 只在输出参数与配方仍一致时复用试算字节。验证尺寸、透明度、失败重试和图库「已导出」标记。

## 如何选择测试

| 时机 | 入口与范围 |
| --- | --- |
| 日常提交 | [单测工作流](../.github/workflows/unit.yml)在推送到 main 和提交 PR 时运行，跳过仅改 docs、README、AGENTS 或议题模板的提交。Ubuntu、Node 24，运行 `npm test` 和 `npm run test:ui -- --list`。后者只检查用例能否被发现。 |
| 发布前 | 手动运行[桌面构建与验收](platforms.md#在-github-上构建测试包)，默认只运行 Windows，可单选其他平台或选 `all`。每个选中的平台构建一次，核验包内容及原生组件，再串行验收启动、RAW、高精度导出、[独立项目](storage.md#回归测试)和[更新](updates.md#可重复验证)。 |
| 专项验证 | 按变更选用下方浏览器、模型、设备及大图测试。用 16 或 32 GiB 设备上的 24–50 MP 代表常规负载。耗时、P95、内存与显存用于同机对照，不作为共享构建机的通过条件。 |

只跑第一层时，在干净目录执行 `npm ci --ignore-scripts --no-audit --no-fund` 即可。单测同时最多运行两个文件，覆盖 CPU 像素与形变、RAW 策略、编辑资产、项目安全及升级等。CI 指定系统 Python 3 运行本地替身。未编译的原生组件和系统专属用例会按条件跳过，查看测试输出核对原因。要跑桌面测试请先用常规 `npm ci` 安装 Electron，使用合成数据和隔离资料目录。

- [高精度压力测试](rendering.md)用 `npm run benchmark:precision`，默认 24 MP，可设 `IMAGESTRIDE_TEST_MP=48`。[预览分档](preview-performance.md)用 `npm run benchmark:preview`，默认 24 和 48 MP。只有手动加压时才设 `IMAGESTRIDE_TEST_MP=96`。真实 RAW 另见下方 `benchmark:win`。
- 实机对照时设 `IMAGESTRIDE_REQUIRE_GPU=1`，运行 `npm run test:ui -- tests/ui/gpu.spec.ts --workers=1`。真实模型另用 `npm run benchmark:denoise` 和 `npm run test:sface`，先按[降噪](neural-denoise.md)和[匹配](matching.md)指定本机权重。专项变量只在本次测试进程中设置。

## 构建和验证

三平台签名更新构建需显式配置 `IMAGESTRIDE_UPDATE_PUBLIC_KEY`。请先阅读[离线生成密钥、签署清单和发布检查](updates.md)。没有公钥的构建只检查版本，并提供手动更新入口。不要将私钥、密码或测试密钥写入仓库。

正式版使用 [package.json](../package.json) 的 `version` 作为唯一版本号。确定目标三段版本号后，运行一次 `npm run release:version -- <版本号>`，例如 `npm run release:version -- 1.1.0`。这一步同步更新 `package.json` 与 `package-lock.json`，不会自动提交、创建 Git 标签或发布。两份文件一起提交。协议修订号和特定旧版本的升级说明单独维护。

从该提交重新构建。应用、离线帮助、安装包文件名、`release/<版本号>/` 目录和[更新清单](updates.md)沿用同一版本。核对校验和与[随包许可](agreement.md)后，按作者明确指令在对应提交创建 `v<版本号>` 标签并发布到 GitHub Releases。不要将构建产物、工作目录、个人素材、测试资料或模型权重提交到源码仓库。

以下步骤面向开发者。普通用户直接从[正式发行页](https://github.com/handsomer89/ImageStride/releases/latest)下载安装。开发时使用 Node.js 24 和 npm，在 Windows PowerShell 的仓库根目录执行。以下命令来自 [package.json](../package.json)。

Windows x64 打包还需要 Visual Studio 2022 的 C++ 桌面开发工具、MSVC v143 x64、Windows SDK、x64 OpenMP 可再分发运行库和 PATH 上的 CMake 3.24+。打包前自动构建并校验原生 RAW 组件，首次配置从 LibRaw 官方站点获取固定版本源码。详见[原生 RAW 构建与验收](native-raw.md)。

| 命令 | 用途 |
| --- | --- |
| `npm ci` | 按锁文件安装依赖。 |
| `npm run build:raw` | 单独编译原生 RAW 组件。源码版未构建时可用 WebAssembly。 |
| `npm run dev` | 调试浏览器界面。桌面文件接口、SQLite、RAW 和本机生成服务需使用桌面版。 |
| `npm start` | 构建桌面界面并用 Electron 运行源码版。使用正式用户资料，自动验收请用下方的隔离测试。 |
| `npm test` | 运行单元测试。部分目录连接防护用例需要创建临时目录连接的权限。 |
| `npm run build` 后执行 `npm run test:ui` | 类型检查，生成两份单文件前端，验收浏览器离线交互与 GPU、CPU 对照。Windows 默认使用 Edge。 |
| `npm run build:editor` 后执行 `npm run test:desktop` | 构建桌面前端并对源码版运行冒烟测试，含[合成 Bayer DNG](../tests/fixtures/dng.mjs)。 |
| `npm run build:editor` 后执行 `npm run test:projects` | 串行验证项目启动、项目文件与迁移。直接复用已有程序可运行 `npm run test:projects -- "<启动程序路径>"`。 |
| `npm run pack:win` | 生成 Windows x64 独立程序目录。 |
| `npm run build:win -- --publish never` | 同时生成 NSIS 安装包和独立程序目录，不向外发布。 |
| `npm run dist:win` | 构建并检查安装资源，打包免安装 ZIP，检查压缩包完整性并写入两份发行资产的 `SHA256SUMS.txt`。只写入本机。 |
| `npm run test:onboarding` | 构建后用隔离的 Electron 资料库检查两档选择与切换、跳过、协议、按需确认、批量取消、重启续传、校验失败重试、语言与旧偏好。使用本地合成响应，不下载或运行模型。 |
| `npm run test:win` | 检查打包资源、快速关闭、正常启动、基础编辑、图层、保存重开和空模型中心。 |
| `npm run test:workflow` | 串行检查桌面流程，包括双屏参数窗、收藏、AI 生成图册、自定义布局、默认背景修复、完整修图预设、RAW 影调、衣物、局部选区和导出。运行本地视觉模型，生成窗口只验收操作和工作流，不执行千问采样。另含[成片检查](../tests/desktop/export-proof.mjs)和[副本命名](../tests/desktop/copy-name.mjs) |
| `npm run test:catalog` | 在隔离[桌面项目](../tests/desktop/catalog.mjs)中检查保存、重启、滚动与照片移出，核对无变更时的写入次数。 |
| `npm run samples` | 在 `release/<版本号>/samples/` 生成[10 份练习文件](examples/portrait.md)，包括两份预设包、两款单文件、两个 IS2 口令、一个 XMP 和三份固定种子的工作流。 |
| `npm run test:samples` | 生成练习文件后在独立资料库检查导入、应用、撤销与重启。需要当前版独立程序，无需扩散采样。 |
| `npm run test:generation` | 可选的真实 CUDA 生成验收，覆盖不同工作流、透明图层和局部重绘。需显式准备本地引擎包与权重，见下文。 |
| `npm run test:ai` | 检查人像、合照、修补和匀肤、智能选区、换底、超清及移除模型后的恢复。 |
| `npm run test:studio` | 检查算法对比、原尺寸降噪、光影、景深、形变保护和跨照匹配。可用 `IMAGESTRIDE_TEST_RAW` 指向获准使用的高 ISO Bayer 原片。 |

正文来自根目录 [USER_AGREEMENT.txt](../USER_AGREEMENT.txt) 和 [LICENSE](../LICENSE)。[打包配置](../electron-builder.cjs)为 NSIS 生成合并文本，保留程序包内原文并在安装目录提供可读副本。详见[协议验收](agreement.md)。打包依赖 Electron Windows 运行时与 NSIS 工具。可以用 `ELECTRON_BUILDER_CACHE` 指向已核验的本机缓存。

### 安装向导与首次下载

[两档常用模型](../desktop/models/recommend.cjs)由 `modelPlan(tier)` 给出，依赖和字节数取自[视觉模型清单](../desktop/models/manifest.cjs)。[打包脚本](../desktop/installer/layout.cjs)生成 `ImageStride-layout.nsh`，让安装器和应用显示相同的体积。修改档位时同步核对双语说明和[首次下载表](agreement.md#首次下载与跳过)，重新打包。选包不依赖系统内存。

首次交互安装提供「轻量模型」「精细模型」「暂不下载」，不预选。[安装向导](../desktop/installer/models.nsh)只在程序目录的 `resources/model-selection.ini` 记录安装批次和选择。轻量写入 `choice=light`，精细沿用 `choice=standard`，暂不下载写入 `choice=skip`。静默安装、升级或发现已有安装时跳过该页，清除旧偏好文件。通过首次启动协议检查后，[模型服务](../desktop/models/service.cjs)才读取[本次偏好](../desktop/models/selection.cjs)。每位用户在自己的资料目录用 `model-selection-seen.txt` 记录已处理的批次。兼容旧版 `ids=` 列表，只接受清单内的模型，按自定义选择展示。偏好文件不能指定下载地址、代理或允许自动下载。

- 运行 `node --experimental-strip-types --test tests/unit/vision.test.ts tests/unit/installer-locales.test.ts`，核对两档清单、依赖、体积、双语控件、旧版兼容和批次去重。
- 运行 `node tests/desktop/installer.mjs --compile-only`，用 electron-builder 锁定的 NSIS 编译器隔离编译，不执行向导。Windows 上再运行 `node tests/desktop/installer.mjs <makensis.exe 路径>`，核对真实控件、未选择时无法继续、两档及跳过的记录、协议勾选、目录保护、静默安装和升级。
- 在隔离的桌面资料库中分别选择两档，确认协议通过后只显示清单，点击「下载所选模型」才开始传输。选「暂不下载」时应直接进入工作区。切换「设置 → 常用模型」时核对 `model-bundle`，确认只复用同一 ID 且通过校验的文件，保留 `model-strategies` 中已有的手动偏好。从「设置 → 高级设置 → 模型与算法」复验自定义与离线导入。生成引擎及权重通过「设置 → 常用模型 → 生成模型」单独管理。

## 桌面测试与模型准备

执行 `npm run build:editor` 后运行 `npm run test:updates`。该测试使用本地 Electron、独立资料目录、模拟的 GitHub 响应和临时 Ed25519 密钥，从设置入口验证两种版本。只替代网络、原生确认选择和最终平台切换，不调用真实安装器。

改工作区时，先根据变更选择 [几何测试](../tests/unit/workspaceLayout.test.ts)、[停靠与排序](../tests/desktop/workspace.mjs)、[构图与快捷入口](../tests/desktop/workspace-editing.mjs) 或 [液化保护](../tests/desktop/guard-default.mjs)。例如 `node tests/desktop/workspace.mjs - dock film` 只运行停靠和胶片条。`node tests/desktop/workspace-editing.mjs - shortcut` 和 `node tests/desktop/guard-default.mjs -` 使用本地 face、pose-lite 和 segment 模型。相同输入和代码的检查复用记录。

`test:workflow` 和 `test:generation` 默认读取 `release/<版本号>/win-unpacked/ImageStride.exe`。先用 `npm run pack:win` 构建，或用 `npm run test:workflow -- <EXE 路径>` 指定已有程序。[测试入口](../tests/desktop/workflow-suite.mjs)串行执行各项，分配独立图库，通过实际界面确认协议。

- [设备探测与策略](../tests/unit/performance.test.ts)、[设备切换与 CPU 回退](../tests/unit/ordinaryInference.test.ts)及 [SAM 会话](../tests/unit/samRuntime.test.ts)使用模拟设备和小型输入。实机记录见[常规 AI 设备](algorithms.md#常规-ai-设备)。
- [预设文件与本机缓存](../tests/unit/presetPreviewFiles.test.ts)覆盖双图校验、同名导入、重命名以及缺图恢复。浏览器交互另见[预览图](../tests/ui/preset-preview.spec.ts)和[共享库](../tests/ui/hub.spec.ts)。

### 常规工作流

`npm run models` 只列出视觉模型。已有离线缓存时可用 `IMAGESTRIDE_TEST_MODELS` 指向模型文件所在目录。[测试准备](../tests/desktop/model-cache.mjs)会核对文件摘要，再复制到各用例的独立资料库。需要补齐常规工作流模型时，以下第一条命令会直连下载到 `.local/models/`。

```powershell
npm run models -- face yunet pose-lite pose-heavy segment abpn smooth drunet detail sam-encoder sam-decoder
npm run test:workflow
```

整套测试还覆盖协议、设置、图库、裁剪、手动修补、调色、人像、图层、透明 PNG 与后台导出。若只调试一个环节，可先运行 `npm run build:editor`，再从下表单独选择脚本，例如 `node tests/desktop/preset-preview.mjs -`。将 `-` 替换为本地 EXE 路径即可测试打包版。

| 验收环节 | `tests/desktop/` 下的入口 | 所需本地模型或参数 |
| --- | --- | --- |
| 本机预设、文件、口令、组合、裁剪比例 | `preset-library.mjs`、`preset-paste.mjs`、`preset-crop.mjs` | 无 |
| 强度预览、面部与体型分组、智能选区分层保存与同步 | `preset-preview.mjs`、`preset-contents.mjs`、`preset-groups.mjs` | `face segment` |
| 晨雾白纱、落日余温和经典黑白 | `preset-effects.mjs` | 无 |
| 合照自然精修和两款测试配方 | [whole-looks.mjs](../tests/desktop/whole-looks.mjs) | `face pose-heavy segment abpn smooth drunet` |
| 合成 DNG 的 RAW 影调、高光保护、降噪前后与导出 | `raw-profiles.mjs`、`raw-comparison.mjs` | 无 |
| RAW 连续切换、降噪切换与故障恢复 | [raw-navigation.mjs](../tests/desktop/raw-navigation.mjs)、[denoise-navigation.mjs](../tests/desktop/denoise-navigation.mjs)、[precision-recovery.mjs](../tests/desktop/precision-recovery.mjs) | 后两项使用 `drunet` |
| 智能选区离线验证 | [sam-offline.mjs](../tests/desktop/sam-offline.mjs) | `sam-encoder sam-decoder` |
| 衣物调整与手持物保护 | `garment.mjs`、`garment-object.mjs` | 前者用 `segment`，后者用 `sam-encoder sam-decoder` |
| AI 生成模板、当前编辑取图、局部重绘操作 | `creative-tools.mjs`、`generation-source.mjs`、`region-edit.mjs` | 常规工作流不采样，独立执行时保持 `IMAGESTRIDE_TEST_GENERATION` 未设置或为 `0` |
| 点选物件、无模型回退、模板 | `node tests/desktop/region-object.mjs - missing ready templates` | `ready` 用 `sam-encoder sam-decoder` |
| 导出方案、临时修图预设、试算、失败重试 | `export-presets.mjs`、`export-look.mjs`、`export-jpeg.mjs`、`export-proof.mjs` | 无 |
| 后台导出与超清预览并发 | `node tests/desktop/export-task.mjs - --with-preview` | `detail` |

[工作区验收](../tests/desktop/workspace.mjs)和[分组记忆](../tests/desktop/develop-sections.mjs)只使用隔离库。[副屏验收](../tests/desktop/inspector-window.mjs)在有第二块屏幕时另核对窗口分布。[模板图册验收](../tests/desktop/ai-gallery.mjs)与[折叠胶片条验收](../tests/desktop/film-favorites.mjs)不需要生成权重。

### 练习包、图库和其他模型验收

- [练习包脚本](../scripts/samples.mjs)核对前后图、单款与预设包往返、XMP、口令映射和生成工作流参数。打包后可运行 `npm run test:samples`。仓库中的公开示例见[人像与色调练习包](examples/portrait.md)，本机验收的生成样片、数据库和导出物留在隔离目录。
- [项目库验收](../tests/desktop/catalog.mjs)使用自带练习图和虚拟副本。`node tests/desktop/raw-import.mjs "release/$(node -p "require('./package.json').version")/win-unpacked/ImageStride.exe"` 验证合成 RAW 的快速预览与缓存。需要更新解码器时请同步运行 `node scripts/raw-cameras.mjs`，核对帮助中心机型表及[上游声明](../desktop/raw/NOTICE.md)。
- `npm run test:ai` 与 `npm run test:studio` 包含整份视觉模型清单的检查。可用 `npm run models -- all` 准备，千问权重另行管理。只有显式设置 `IMAGESTRIDE_TEST_DOWNLOAD=1` 才让模型中心下载用例联网。真实超清单测可通过 `IMAGESTRIDE_DETAIL_TEST_MODEL` 指定已核对的 ONNX，设置 `IMAGESTRIDE_DETAIL_TEST_DML=1` 检查 DirectML。
- 可选的 `npm run test:generation` 使用 NVIDIA CUDA 路径，需先准备 `segment` 和 `matte` 以及[千问 Turbo INT8 三个组件](qwen-weights.md)。测试会执行真实推理。请为测试进程设置下列变量，路径指向已在本机准备并核对的文件。

| 环境变量 | 内容 |
| --- | --- |
| `IMAGESTRIDE_TEST_ENGINE_ARCHIVE` | [固定版本](../desktop/generation/engine-catalog.cjs)官方 NVIDIA 引擎包 `ComfyUI_windows_portable_nvidia.7z` 的绝对路径。待测程序的 `resources/generation/` 已含同名包时可省略。 |
| `IMAGESTRIDE_QWEN_TEST_MODELS` | 明确指定只读的千问 `models` 目录绝对路径，含扩散模型、编码器和 VAE 的子目录。 |
| `IMAGESTRIDE_TEST_QWEN_INT4` | 可选，指定 INT4 主模型与编码器所在目录的绝对路径，增加固定种子的精度对照。 |
| `IMAGESTRIDE_TEST_ECONOMY=1` | 设置以上 INT4 目录后，再测节省资源模式与 512 档。 |

[生成验收准备](../tests/desktop/generation-fixture.mjs)在隔离资料库内安装、校验和探测引擎，同一串行套件复用这次安装。用例不借用已有安装，不自动下载引擎或生成权重。切勿把日常资料库作为测试目录。

## 本地目录与性能检查

[验收资料清理](../tests/desktop/fixture-cleanup.mjs)仅处理本次创建、已登记且测试进程已退出的隔离目录。正常结束后释放浏览器缓存，以及与模型清单和来源摘要一致的临时权重副本。重复启动的测试共用同一资料库，全部退出后才回收。保留测试数据库、截图、输出文件、报告和本机模型源。

- `public/help/` 是可直接打开的离线帮助模板。[构建配置](../vite.config.ts)自动为网页和桌面版生成带版本的副本，桌面包从 `dist/windows/help/` 取用。保持文件名与 `index.html` 内的相对引用一致，按 `tests/ui/offline-help.spec.ts` 在断网场景核对版本、检索、锚点和窄屏。
- `dist/` 保存前端，`release/<版本号>/` 保存独立程序和安装包。`.local/` 保存隔离资料、样片、临时缓存、截图和报告。用户正式资料另存。不要提交上述产物、个人原片、模型权重或凭据。
- `whole-looks.mjs` 在 `.local/whole-looks-*/` 输出练习原图、三份原尺寸 PNG、`metrics.json` 和 `compare.html`。对照为「合照自然精修」和[两款测试配方](../tests/fixtures/portrait-look.mjs)，分别检查 DRUNet 降噪与 AI 匀肤。文件名 `classic`、`neural`、`hybrid` 仅标识对照栏位。像素差值只能确认效果有变化，主观质量仍需看片判断。
- `npm run benchmark:portrait` 将内置样片放大到 6000 × 4000，检查两种编辑器内存模式下的工作集、专用显存和导出。`-- --learned` 增加人像及选区模型，`-- --studio` 检查降噪、形变保护、光影与景深。`-- --look` 导入降噪测试配方，使用 `face pose-heavy yunet abpn segment drunet`。结果位于 `.local/perf-portrait-*/report.json`。
- `npm run benchmark:win -- <第一张原片> <第二张原片>` 使用两张获准测试、文件名不同的 RAW，结果位于 `.local/benchmark-*/report.json`。省略原片路径时读取 `.local/raw-lab/sample0.CR2` 和 `.local/raw-lab/sample2.NEF`。
- [合成对照](../tests/desktop/composition-report.mjs)可复用真实生成验收的两份输出。执行 `node tests/desktop/composition-report.mjs <native-layers 目录> <variants 目录>` 检查三种合成的差异和中央人脸像素保护。
- [人像效果对照](../tests/desktop/retouch-effects.mjs)和[姿态对照](pose-compare.md)会将原图和结果嵌入离线报告。只选可公开的测试图。将报告按[索引规则](../tests/desktop/report-index.mjs)放入 `.local/comparisons/`，执行 `node tests/desktop/report-index.mjs .local/comparisons` 和 `node tests/desktop/check-reports.mjs .local/comparisons`，检查页面与交互。
