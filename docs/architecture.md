# Windows 桌面架构

[项目首页](../README.md) · [交互规则](product.md) · [存储布局](storage.md) · [渲染与性能](rendering.md) · [工程目录](development.md)

ImageStride 0.6.0 由 Electron 管理本机文件、窗口和计算进程，React 工作区负责选片、编辑与任务调度。原片只读。桌面版使用 SQLite，浏览器版使用独立的 IndexedDB。

## 进程与边界

| 入口 | 职责 |
| --- | --- |
| [安装与首启](agreement.md) | NSIS 展示两份条款，完成页可重新阅读。[启动检查](../desktop/agreement.cjs)核对本机记录与两份正文摘要，首次使用或正文变化时先显示离线协议。拒绝、关窗或记录写入失败时不进入项目。 |
| [主进程](../desktop/main.cjs) | 协议确认后才开放编辑器、照片及模型资源，打开项目库并初始化服务。启动参数和第二实例传来的文件等待工作区就绪后再导入。 |
| [预加载](../desktop/preload.cjs)与[接口类型](../src/platform/desktop.ts) | 协议页只收到确认接口。编辑器在隔离沙箱内按功能调用授权操作，主进程检查窗口、主框架与文档地址。页面禁止外部导航和直接 HTTP、HTTPS、WebSocket 请求。项目主页由系统浏览器打开。 |
| [工作区](../src/app/Studio.tsx)与[项目状态](../src/app/useStudio.ts) | 图库、精修、创意共享项目与选择。草稿先预览，确认后提交到会话历史和保存队列。 |
| [RAW 解码](../desktop/raw/decode.cjs) | Node Worker 串行调用 LibRaw WebAssembly，按相机白平衡与方向输出 8 位 sRGB PNG。单张任务结束后释放解码器。 |
| [人像识别](../src/engine/portrait/detect.ts)与[识别线程](../src/engine/portrait/visionWorker.ts) | 串行运行 MediaPipe，按画布与识别方案复用结果。普通定位、合照增强、智能分区的输入长边上限分别为 1280、1600、512 像素。GPU 失败时重建线程并以 CPU 重试，空闲 60 秒释放。 |
| [原生推理](../desktop/ai/client.cjs) | Electron utilityProcess 隔离 ONNX Runtime，优先 DirectML，支持 CPU 回退。按任务检查输入和模型，进程空闲时标准模式 60 秒、节省模式 20 秒后释放。 |
| [生成服务](../desktop/generation/service.cjs) | 管理生成模型、运行环境、资源策略和结果入库。通过管道调用独立 Python 进程，生成计算依赖支持 BF16 的 NVIDIA 显卡和 CUDA 版 PyTorch。 |

## 文件和项目

- 首页直接导入先解码可用文件，再一次建立项目。普通追加从提交时的最新项目读取目标列表，避免覆盖同时完成的导出标记。设置中的主题色只传给工作区与辅助图形，成片计算不依赖主题。
- [照片信息](../desktop/photo-info.cjs)响应用户主动查看，按已授权的照片 ID 读取文件大小与有限 JPEG EXIF 字段。RAW 复用现有解码元数据。镜头、日期等补充信息不写入项目，不提取 GPS、作者或机身序列号。
- [重新定位](../desktop/originals/relocate.cjs)只通过原生文件选择器获取新位置。在主进程按当前项目、旧路径、大小和抽样摘要核对，确认后事务更新 SQLite 引用并使旧缓存失效。未命中、取消及核对失败不写入对应记录。用户可选择检查原本同目录的其他缺失原片。见[存储布局](storage.md)。
- [人脸框](../src/features/portrait/FaceBoxes.tsx)是画布交互层，按变换后的定位点和当前裁剪计算界面坐标。头像与画面选择共用人物范围。控制框、键盘焦点与高亮不进入导出像素。
- 曝光方式随照片和预设中的曝光字段保存。旧数据无标记时沿用线性增益。新建照片默认开启柔和曝光。[CPU 和 WebGL](../src/engine/imaging.ts)共享通道查找表。图像来源和颜色处理范围见[调色说明](develop.md)。

- [项目库](../desktop/library.cjs)只为系统选择器、拖放、启动参数和应用新建的文件建立原片引用。界面按 ID 读取，文件夹只导入当前层。照片移动后可重新定位同名文件。虚拟副本复用原片，单独保存调整。
- [选片逻辑](../src/features/library/selection.ts)负责筛选、排序和标记范围。批量标记与批量副本只作用于选中且可见的照片。排除标记不会自动取消导出选择。[历史回放](../src/core/photoHistory.ts)单独处理副本和选择，保留之后导入的照片。每个会话最多保留 60 步，切换项目时清空。详见[图库选片](culling.md)。
- [预设库](../src/core/presets/library.ts)可将色彩、人像分开组合和调强度。[批处理](../src/features/editor/recipe.ts)在目标照片上重新定位、准备需要的模型结果，整批确认后一次提交。预设与同步不复制跨片关键点和修补块。手动值、缺失模型和导入格式见[预设与分享](preset-files.md)。

## 模型安装和下载

[安装器可选页](../desktop/installer/models.nsh)只记录固定模型 ID 与安装批次。通过启动检查后，[模型服务](../desktop/models/service.cjs)处理所选项目。未勾选时不主动下载。桌面包不附带推理权重。

- [视觉模型清单](../desktop/models/manifest.cjs)固定文件名、长度、摘要、依赖和来源。[下载器](../desktop/models/transport.cjs)先直连，获得用户许可后才可尝试系统代理。[模型库](../desktop/models/store.cjs)串行处理下载、断点续传、离线导入和校验。[运行时](../desktop/ai/runtime.cjs)首次建会话前再次检查权重。需转换的张量按固定模板组图，见[模型来源](model-sources.md)。
- [算法选择表](../src/core/strategies.ts)声明候选和依赖。偏好影响新操作，已保存的参数和结果保留。[本图对比](../src/features/models/AlgorithmReview.tsx)使用相同输入，串行试算两侧并复用结果。定位、试算参数及预览不写入项目。

## 生成工作流与资源管理

1. [工作流](../src/engine/generation/workflow.ts)支持文字生图、指令修图、局部重绘、添加物件、更换背景和扩图。`.isflow` 只携带规定字段。[主进程](../desktop/generation/request.cjs)复核模型、采样参数和最多两帧 RGBA，不执行导入的脚本或工作流节点。
2. [生成权重](../desktop/generation/catalog.cjs)与普通视觉模型分开。默认千问图像 2.1 Turbo INT8，可选标准 INT8 和实验性 Turbo INT4。主模型与编码器按方案配对，共用 BF16 VAE。先核对本机缓存和只读外部权重库，用户确认后才下载缺失组件。来源与限制见[权重说明](qwen-weights.md)。
3. [进程通信](../desktop/generation/worker.cjs)启动所选本机环境的 Python。[适配器](../desktop/generation/qwen_worker.py)离线调用 ComfyUI 组件，禁用自定义节点，不依赖已启动的 ComfyUI 服务。生成前可回收空闲的原生推理进程。
4. [资源规划](../desktop/performance.cjs)按总内存、可用内存和显存选择方案。节省资源用完释放，均衡最多在内存保留 120 秒，连续精修最多在显存保留 90 秒。内存复用仍由 CUDA 计算。编辑器启用节省内存时，生成也使用节省资源策略。[进程池](../desktop/generation/worker-pool.cjs)一次运行一项任务，最多保留一个引擎。空闲时每 2.5 秒检查资源余量，压力过大时提前卸载。也可在设置中立即释放。详见[连续生成](generation-cache.md)。
5. [透明图层](../src/engine/generation/alpha.ts)检查真实 Alpha。物件缺少有效透明底时停止采用。背景、天空和服装局部处理会检查选区覆盖，必要时限制外溢或按原选区合成。[结果合成](../src/engine/generation/compose.ts)复用同一图层做预览、调强度和原尺寸合成。扩图把原片按原尺寸放回。生成分辨率和最终合成尺寸分别受限。

## 人像数据和计算边界

- [人像参数](../src/engine/portrait/settings.ts)区分共用值和单人覆盖。[范围判断](../src/engine/portrait/scope.ts)保留手动归零，单人重置只移除该人的覆盖。旧项目可以利用已存姿态补识别人脸。[皮肤修饰](../src/engine/portrait/skinFinish/)结合局部肤色、明暗和五官范围处理油光、眼下阴影和妆效。跨照片同步由[人物匹配](matching.md)单独核对，SFace 特征不写回项目。
- [调色细节](develop.md)从可选 RAW FBDD 开始，按需运行 AI 降噪、经典降噪和锐化。[像素主流程](../src/engine/pipeline.ts)随后处理皮肤修补与匀肤、基础调色和混色、曲线与 LUT、局部和智能选区、背景、光影、景深、形变、点修与[手动精修](healing.md)，最后执行[后调色](finishing.md)。支持的步骤优先使用 WebGL 2，必要时回退 CPU。
- [多图色彩统一](harmonize.md)以参考照片为基准，为各目标生成独立调色参数。[裁剪](crop.md)仍记录归一化矩形，应用时不改写人像和蒙版坐标。旋转与镜像会同步变换相关坐标。

## 后台导出

[图层几何](../src/engine/layerGeometry.ts)区分普通水印、可移动物件和贴合原照片的图层。后者保留创建时的画幅关系，在裁剪、旋转和翻转后重新投影。图层图片在可见时按需解码并复用，过期的异步回调不能覆盖新预览。损坏的图层不会阻止整个资料库打开。导出会等待当前可见层，解码失败则停止该张并提示，避免静默漏层。

[JPEG 限额](../src/features/export/jpegLimit.ts)按质量上限、二分和邻近档检查选择达标结果，最多 11 次编码。原尺寸只渲染一次。当前试算在照片版本、输出尺寸和编码设置相同时可复用。单独改变限额或品质可重用渲染，不能达到上限时跳过该文件。透明 PNG 不走限额编码。

[导出任务](../src/features/export/exportTask.ts)固定启动时的项目、照片顺序和编辑版本。收起窗口后可继续编辑。完成时只标记仍匹配该版本的照片。[全尺寸渲染](../src/engine/workerClient.ts)将导出、超清预览及生成合成的整图请求串行交给同一个 Worker，失败后可回到主线程。交互预览独立运行。

[输出流程](../src/engine/render.ts)按原片分辨率重算，再裁剪、可选[二倍超清](detail.md)、绘制图层、限制长边并编码。带透明区域的照片或透明背景会让整批采用 PNG。[原生写盘](../desktop/exports.cjs)校验用户选择的目录、文件名及编码结构，独占创建，同名自动编号。取消后保留已写入文件，当前会话可继续或只重试失败项。浏览器多图导出使用 ZIP。详见[导出规则](export.md)。

## 性能与限制

[预览缓存](../src/app/usePhoto.ts)保留未调整的画面，切图时重新应用编辑。编辑器内存模式下次启动生效。自动模式在物理内存低于 20 GiB 时选择节省模式，也可用 `--compact-memory` 启用。

| 上限 | 标准模式 | 节省模式 |
| --- | --- | --- |
| RAW 解码结果 | 5 张，共 256 MiB | 2 张，共 96 MiB |
| 未调整预览 | 112 MiB | 48 MiB |
| 静态预览长边 | 3072 像素 | 2048 像素 |
| GPU 拖动预览长边 | 1536 像素 | 1024 像素 |

CPU 拖动预览长边上限为 860 像素。桌面原片单文件上限 512 MiB。缩小导出仍需完整解码原片，显存和内存占用还取决于图幅、处理步骤及设备。当前为 8 位 sRGB 流程，尚无完整 16 位、ICC 软打样或 EXIF 保留。[RAW 支持](../desktop/raw/NOTICE.md)取决于 LibRaw 版本与具体机型。
