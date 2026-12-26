# 工程目录与 Windows 构建

[首页](../README.md) · [架构](architecture.md) · [渲染与性能](rendering.md)

## 目录边界

| 目录 | 维护内容 |
| --- | --- |
| `desktop/` | Electron 主进程、预加载、文件授权、原生导出和项目数据库。RAW 解码线程与上游许可单独放在 `desktop/raw/` |
| `desktop/models/`、`desktop/installer/` | 固定来源清单、断点续传、完整性校验、离线导入和安装器可选页 |
| `desktop/ai/` | 原生推理进程、DirectML 与 CPU 后端、分块降噪、超清、人物特征、深度与合照检测、计算图模板 |
| `src/app/` | 应用启动、工作区编排、选择和撤销状态、预览切换、全局样式 |
| `src/core/` | 编辑数据、项目结构、选择性同步和几何变换 |
| `src/engine/` | 像素算法、预览与后台处理。GPU 着色器放在 `shaders/`。纯算法不依赖 React |
| `src/engine/portrait/` | 模型线程、识别调度、人像参数、皮肤像素处理与五官和身形形变。模型与运行库声明位于 `third_party/` |
| `src/engine/masks/` | 智能选区、压缩蒙版、笔刷、背景合成和分区超清强度图 |
| `src/engine/develop/`、`lighting/`、`depth/`、`guard/`、`matching/` | 调色细节、光场、镜头景深、液化保护、人物匹配与按人参数迁移 |
| `src/features/` | 按使用场景拆分为 `develop`、`guard`、`lighting`、`matching`、`library`、`editor`、`portrait`、`masks`、`models`、`creative`、`export`，组件样式随功能放置 |
| `src/platform/` | 类型化桌面接口、SQLite 与浏览器存储的适配 |
| `src/assets/`、`third_party/` | 公开示例、浏览器正脸检测资源、模型来源和第三方许可。桌面 AI 权重禁止放入发布目录 |
| `tests/` | `unit` 单元测试、`ui` 浏览器与 GPU 回归、`desktop` 桌面验证、`fixtures` 合成数据生成器 |
| `scripts/`、`docs/` | 图标构建等工程脚本、设计文档、性能说明和公开截图 |

新增调整时，先定义默认值及批量覆盖规则，再接入预览和导出共用的像素处理路径。若增加 GPU 分支，同时补 CPU 误差测试和不可用时的回退测试。原生文件操作集中在主进程，界面通过预加载接口请求。不要向渲染进程暴露通用文件系统和通用 IPC 对象。

## 本地目录

- `dist/` 保存单文件前端，`release/<版本号>/` 保存 Windows 安装包、程序目录和构建清单。
- `.local/` 放本地验收样片、独立应用数据、临时缓存、截图和性能报告。测试结束后可在关闭测试程序的前提下自行清理。
- 上述目录及 `node_modules/`、测试报告目录均由 Git 忽略。用户正式项目存放在应用用户目录，与仓库分离。

## 构建和验证

使用 Node.js 24 与 npm。执行命令前在 Windows PowerShell 中进入仓库根目录。

| 命令 | 用途 |
| --- | --- |
| `npm ci` | 按锁文件安装依赖 |
| `npm start` | 构建界面并使用 Electron 运行源码版 |
| `npm run dev` | 仅调试浏览器界面。浏览器不具备桌面文件接口、SQLite 和 RAW 读取能力 |
| `npm test` | 运行单元测试。目录连接防护用例要求测试环境能创建临时目录连接 |
| `npm run build` 后执行 `npm run test:ui` | 类型检查、浏览器离线测试及硬件与 CPU 对照。Windows 默认使用 Edge |
| `npm run test:desktop` | 测试当前构建的开发版，需先运行 `npm run build` |
| `npm run pack:win` | 只打包独立运行目录 |
| `npm run build:win -- --publish never` | 同时生成 Windows x64 NSIS 安装包和程序目录，不发布到外部 |
| `npm run test:win` | 使用打包后的 EXE 和独立临时目录，核对安装资源无视觉模型、快速关闭、正常启动、基础编辑、导入、图层、保存重开与空模型状态。无需联网 |
| `npm run models` | 显示清单。按需运行 `npm run models -- face pose-lite` 或 `npm run models -- all` 以直连方式准备离线测试缓存，文件落在 `.local/models/` |
| `npm run test:ai` | 先准备全部 15 份模型。验收单人与合照、姿态、祛瑕、匀肤、蒙版笔刷、换底、混合尺寸、局部预览、批量导出与移除权重后的恢复 |
| `npm run test:studio` | 模型方案与本图对比、降噪原片采样、光影和镜头、背景保护与跨照片人物匹配。默认内置图，`IMAGESTRIDE_TEST_RAW` 可另指向有使用权限的高 ISO Bayer 文件。 |
| `node tests/desktop/upgrade.mjs release/0.4.0/win-unpacked/ImageStride.exe release/0.5.0/win-unpacked/ImageStride.exe` | 用两个本地版本和隔离资料库验证旧参数、模型偏好与新增降噪编辑，需准备人脸、两种姿态和合照增强模型 |
| `npm run benchmark:portrait -- --studio` | 2400 万像素复合处理，含自然美肤、瘦脸、液化背景保护、冷暖双灯、虚化、原尺寸降噪检查和实际导出 |
| `npm run benchmark:portrait -- --learned` | 在同样的 2400 万像素输入上额外启用合照、精细姿态、AI 祛瑕与匀肤、智能选区和精细换底 |
| `npm run benchmark:portrait` | 将内置示例放大到 6000 × 4000，使用两种预览配置实际修图和导出，采样进程工作集和 Windows 专用显存计数器。报告位于 `.local/perf-portrait-*/report.json` |
| `npm run benchmark:win` | 选做。需自行准备有使用权限的 CR2 和 NEF，分别放在 `.local/raw-lab/sample0.CR2` 与 `.local/raw-lab/sample2.NEF`，结果写至 `.local/benchmark-*/report.json` |

测试命令仅读取显式准备的权重。可用环境变量 `IMAGESTRIDE_TEST_MODELS` 指向其他已校验目录。需要联网验收下载时，设置 `IMAGESTRIDE_TEST_DOWNLOAD=1` 后运行模型中心测试。真实权重超清单测用 `IMAGESTRIDE_DETAIL_TEST_MODEL` 指向已核对的 ONNX，设置 `IMAGESTRIDE_DETAIL_TEST_DML=1` 测 DirectML。测试目录不进入 Git。

- [皮肤、保护开关与背景对照](../tests/desktop/retouch-effects.mjs)使用 `node tests/desktop/retouch-effects.mjs release/0.5.0/win-unpacked/ImageStride.exe path/to/sample.png`。选择有可见瑕疵的非私人正脸。离线 HTML 内嵌本次照片及导出，保存在 `.local/`。
- [姿态对照](pose-compare.md)记录同组照片上的 Lite 与 Heavy 的可用控件和成片像素差异。模型权重维护参见[清单与图模板](model-sources.md)。
- [离线报告索引](../tests/desktop/report-index.mjs)只组合指定目录内已存在的报告。将非私人测试输出按脚本的候选名称另存到 `.local/comparisons/`，例如 `noise.html`、`light.html` 和 `lens.html`。运行 `node tests/desktop/report-index.mjs .local/comparisons`，再运行 `node tests/desktop/check-reports.mjs .local/comparisons`。可在末尾加预期页数。验收会离线逐页加载、检查图像和交互，在独立测试目录保存窗口截图。

打包依赖 Electron Windows 运行时和 NSIS 工具缓存。若依赖站点暂时不可用，可将 `ELECTRON_BUILDER_CACHE` 指向已验证的本机缓存。不要跳过下载校验。安装包能否获得可信发布者标识取决于 Windows 签名证书，本阶段未配置证书。

桌面冒烟测试包含[合成 Bayer DNG 生成器](../tests/fixtures/dng.mjs)，不依赖私人照片。性能测试的真实相机原片与输出不加入仓库。
