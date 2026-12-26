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
| [src/core](../src/core/) | 项目和编辑结构、历史回放、同步与变换。[cropGeometry.ts](../src/core/cropGeometry.ts) 统一手动和预设裁剪的几何计算。[presets/](../src/core/presets/) 管理内置配方、提取、分类、组合、预设包和口令。 |
| [src/engine](../src/engine/) | 预览与导出共用的计算路径。`develop/`、`finishing/`、`harmonize/` 分别处理原片细节、后调色和多图统一。 |
| [portrait](../src/engine/portrait/)、[garment](../src/engine/garment/) 和 [healing](../src/engine/healing/) | 人像识别、单人参数、皮肤修饰和形变，衣物选区、分界和面料调整，手动修复的取样与回放。蒙版、光影、景深、背景保护和跨片匹配各有独立目录。 |
| [src/engine/generation](../src/engine/generation/) | 工作流格式、选区和画幅计算、透明层检查与合成。工作流窗口和预设列表在 [src/features/generation](../src/features/generation/)。 |
| [src/features](../src/features/) | 按场景组织组件、状态和样式。`library/` 管理选片，`editor/canvas/` 管理裁剪，`presets/` 管理预设交互，`export/` 管理导出方案和后台任务，`appearance/` 管理设置。 |
| [tests](../tests/) 和 [scripts](../scripts/) | 单元、浏览器和桌面测试，合成样片、图标构建和独立测试模型准备。 |
| [src/assets](../src/assets/) 和 [third_party](../third_party/) | 公开样片、浏览器检测资源和第三方声明。Windows 安装包不含视觉或生成模型权重。 |

新增调整先定义默认值、逐人覆盖、同步范围和旧数据兼容规则，再接入预览与导出共用的像素路径。GPU 实现同时检查 CPU 误差与失败回退。新增大字段时核对[去重字段](../desktop/asset-fields.mjs)。原生文件操作留在主进程，预加载只暴露用途明确的调用。

## 扩展 0.7.0 的修图预设

[推荐目录](../src/core/presets/catalog.ts)包含 16 类 76 款，详见[完整索引](looks.md)。新增 5 类 26 款，其中一键出片、脸型五官、体型体态和发丝衣物在 [portraitLooks.ts](../src/core/presets/portraitLooks.ts)，自然生态在目录文件内。另行导入的练习包加入「我的」。[创意工作流](workflows.md)使用独立的 ISFLOW 格式。

1. **声明和读取**　为 [Preset](../src/core/model.ts) 添加可选字段，在 [presetFiles.ts](../src/core/presetFiles.ts) 同时检查读写白名单、数值范围和空配方。确认旧文件缺省该项时保持原来效果。无法映射到 XMP 的项目应列在 [xmpExport.ts](../src/core/presets/xmpExport.ts) 的跳过清单。
2. **提取和选择**　检查 [capture.ts](../src/core/presets/capture.ts) 的参数提取、分组过滤、搜索和排除提示，再对齐 [SyncDialog](../src/features/editor/SyncDialog.tsx) 和 [明细](../src/features/presets/PresetContents.tsx)。单人调整可提取为共用值，智能选区可逐层勾选。裁剪比例单独选择，尽量保留目标照片的构图中心。人脸和姿态坐标、模型修补块、手绘蒙版、冻结区、衣物分界、原片和生成图层留在项目内。
3. **预览和应用**　[LookBook](../src/features/presets/LookBook.tsx) 在拖动期给出快速预览，松手或输入数值后保留预览。[recipe.ts](../src/features/editor/recipe.ts) 按目标照片补算所需数据，校验手调保护和降级提示。只预览时不提交编辑。新增模型依赖时同步 [RequiredModels](../src/features/presets/RequiredModels.tsx) 和[缺失模型说明](../src/features/presets/modelNotes.ts)。
4. **输出**　[导出窗口](../src/features/export/ExportDialog.tsx) 的临时修图预设只作用于本批快照，按张处理。[导出准备](../src/features/export/prepareLook.ts) 在确定 RAW 解码参数后按需读取原片，复用解码结果。[编码器](../src/features/export/encodeOutput.ts) 只在输出参数与配方仍一致时复用试算字节。验证尺寸、透明度、失败重试和图库「已导出」标记。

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
| `npm run test:workflow` | 串行检查 0.7.0 桌面流程，包括完整修图预设、RAW 影调、衣物、局部选区和导出。运行本地视觉模型，生成窗口只验收操作和工作流，不执行千问采样。另含[成片检查](../tests/desktop/export-proof.mjs)和[副本命名](../tests/desktop/copy-name.mjs) |
| `npm run test:upgrade` | 分别从 0.4.0、0.5.0、0.6.0 的本地旧包迁移到当前版，验证协议、原片、标记、预设、模型偏好及重启。 |
| `npm run samples` | 在 `release/0.7.0/samples/` 生成婚宴 4 款和人像 12 款的预设包、各自的单款和口令、婚宴 XMP 及三份固定种子的工作流。 |
| `npm run test:samples` | 生成练习文件后在独立资料库导入，验证应用、撤销与重启，不执行扩散。需要当前版独立程序。 |
| `npm run test:generation` | 显式运行本机 CUDA 生成、不同工作流、透明图层和局部重绘验收。需提前准备生成环境和权重。 |
| `npm run test:ai` | 检查人像、合照、修补和匀肤、智能选区、换底、超清及移除模型后的恢复。 |
| `npm run test:studio` | 检查算法对比、原尺寸降噪、光影、景深、形变保护和跨照匹配。可用 `IMAGESTRIDE_TEST_RAW` 指向获准使用的高 ISO Bayer 原片。 |

正文来自根目录 [USER_AGREEMENT.txt](../USER_AGREEMENT.txt) 和 [LICENSE](../LICENSE)。[打包配置](../electron-builder.cjs)为 NSIS 生成合并文本，保留程序包内原文并在安装目录提供可读副本。运行 `node tests/desktop/installer.mjs <makensis.exe 路径>` 可单独编译隔离向导，验证协议页、完成页、模型选择和静默路径。详见[协议验收](agreement.md)。打包依赖 Electron Windows 运行时与 NSIS 工具。可以用 `ELECTRON_BUILDER_CACHE` 指向已核验的本机缓存。

## 桌面测试与模型准备

`test:workflow` 和 `test:generation` 默认读取 `release/<版本号>/win-unpacked/ImageStride.exe`。先用 `npm run pack:win` 构建，或用 `npm run test:workflow -- <EXE 路径>` 指定已有程序。[测试入口](../tests/desktop/workflow-suite.mjs)串行执行各项，分配独立图库，通过实际界面确认协议。

### 常规工作流

`npm run models` 只列出视觉模型。已有离线缓存时可用 `IMAGESTRIDE_TEST_MODELS` 指向模型文件所在目录。[测试准备](../tests/desktop/model-cache.mjs)会核对文件摘要，再复制到各用例的独立资料库。需要补齐常规工作流模型时，以下第一条命令会直连下载到 `.local/models/`。

```powershell
npm run models -- face yunet pose-lite pose-heavy segment abpn smooth drunet detail sam-encoder sam-decoder
npm run test:workflow
```

整套测试还覆盖协议、设置、图库、裁剪、手动修补、调色、人像、图层、透明 PNG 与后台导出。若只调试一个环节，可先运行 `npm run build:editor`，再从下表单独选择脚本，例如 `node tests/desktop/preset-preview.mjs -`。将 `-` 替换为本地 EXE 路径即可测试打包版。

| 验收环节 | `tests/desktop/` 下的入口 | 所需本地模型或参数 |
| --- | --- | --- |
| 预设分类、文件、口令、组合、裁剪比例 | `preset-library.mjs`、`preset-crop.mjs` | 无 |
| 强度预览、面部与体型分组、智能选区分层保存与同步 | `preset-preview.mjs`、`preset-contents.mjs`、`preset-groups.mjs` | `face segment` |
| 婚礼跟拍的三款调色与人像配方 | `preset-effects.mjs` | `face` |
| 三款一键出片整套效果 | [whole-looks.mjs](../tests/desktop/whole-looks.mjs) | `face pose-heavy segment abpn smooth drunet` |
| 合成 DNG 的 RAW 影调、高光保护、降噪前后与导出 | `raw-profiles.mjs`、`raw-comparison.mjs` | 无 |
| 衣物调整与手持物保护 | `garment.mjs`、`garment-object.mjs` | 前者用 `segment`，后者用 `sam-encoder sam-decoder` |
| 创意工具、当前编辑取图、局部重绘操作 | `creative-tools.mjs`、`generation-source.mjs`、`region-edit.mjs` | 常规工作流不采样，独立执行时保持 `IMAGESTRIDE_TEST_GENERATION` 未设置或为 `0` |
| 点选物件、无模型回退、模板 | `node tests/desktop/region-object.mjs - missing ready templates` | `ready` 用 `sam-encoder sam-decoder` |
| 导出方案、临时修图预设、试算、失败重试 | `export-presets.mjs`、`export-look.mjs`、`export-jpeg.mjs`、`export-proof.mjs` | 无 |
| 后台导出与超清预览并发 | `node tests/desktop/export-task.mjs - --with-preview` | `detail` |

若设定 `IMAGESTRIDE_TEST_PIXCAKE` 指向[手动参考导出](comparison-06.md)的本地目录，常规工作流还会运行 `pixcake-exposure.mjs` 和 `frequency-compare.mjs`。这两项读取已有的像素蛋糕参考文件，将 ImageStride 对照结果写入独立测试目录，无需启动像素蛋糕或再次使用其导出额度。

### 练习包、升级和其他模型验收

- [练习包脚本](../scripts/samples.mjs)校验[人像练习包](examples/portrait.md)与内置参数是否一致。更新这些配方后，可用 `npm run samples -- --refresh-portrait` 显式更新仓库中的 `docs/examples/ImageStride-Portrait.ispack`，核对差异后再跑 `npm run test:samples`。
- [升级验收](../tests/desktop/upgrade.mjs)需要 `face pose-lite pose-heavy yunet`。仅验证上一版时，使用 `node tests/desktop/upgrade.mjs release/0.6.0/win-unpacked/ImageStride.exe release/0.7.0/win-unpacked/ImageStride.exe`。候选程序可改用 `-` 检查已构建的源码版。
- `npm run test:ai` 与 `npm run test:studio` 包含整份视觉模型清单的检查。可用 `npm run models -- all` 准备，千问权重另行管理。只有显式设置 `IMAGESTRIDE_TEST_DOWNLOAD=1` 才让模型中心下载用例联网。真实超清单测可通过 `IMAGESTRIDE_DETAIL_TEST_MODEL` 指定已核对的 ONNX，设置 `IMAGESTRIDE_DETAIL_TEST_DML=1` 检查 DirectML。
- `npm run test:generation` 需要 `segment` 和 `matte`，可用 `npm run models -- segment matte` 准备。另需让隔离测试能发现受信任的 ComfyUI 环境、支持 BF16 的 CUDA 版 PyTorch 和[千问 Turbo INT8 三个组件](qwen-weights.md)。测试只为子进程启用真实生成，不代为下载生成权重。已有两份四位量化文件时，把 `IMAGESTRIDE_TEST_QWEN_INT4` 设为对应目录的绝对路径可增加同种子精度对比。配合 `IMAGESTRIDE_TEST_ECONOMY=1` 可再测节省资源的 512 档。

## 本地目录与性能检查

- `dist/` 保存前端，`release/<版本号>/` 保存独立程序和安装包。`.local/` 保存隔离资料、样片、临时缓存、截图和报告。用户正式资料另存。不要提交上述产物、个人原片、模型权重或凭据。
- `whole-looks.mjs` 在 `.local/whole-looks-*/` 输出原片、三款整套效果的原尺寸 PNG、`metrics.json` 和 `compare.html`。三栏按「红幕双人精修」「高感婚宴精修」「暖灯婚宴精修」排列。文件名 `classic`、`neural`、`hybrid` 仅标识对照栏位，算法以配方为准。该测试使用公开 JPEG 练习照，单独检查选区、导出像素、撤销重做及重开恢复。像素差值用于确认效果发生变化，主观质量仍需看片判断。
- `npm run benchmark:portrait` 将内置样片放大到 6000 × 4000，检查两种编辑器内存模式下的工作集、专用显存和导出。`-- --learned` 增加人像及选区模型，`-- --studio` 检查降噪、形变保护、光影与景深。加 `-- --look` 可单独验收「高感婚宴精修」整套预设，使用 `face pose-heavy yunet abpn segment drunet`。结果位于 `.local/perf-portrait-*/report.json`。
- `npm run benchmark:win` 需要获准使用的 CR2 和 NEF，分别放在 `.local/raw-lab/sample0.CR2` 和 `.local/raw-lab/sample2.NEF`，结果位于 `.local/benchmark-*/report.json`。
- [人像效果对照](../tests/desktop/retouch-effects.mjs)和[姿态对照](pose-compare.md)会将原图和结果嵌入离线报告。只选可公开的测试图。将报告按[索引规则](../tests/desktop/report-index.mjs)放入 `.local/comparisons/`，执行 `node tests/desktop/report-index.mjs .local/comparisons` 和 `node tests/desktop/check-reports.mjs .local/comparisons`，检查页面与交互。
