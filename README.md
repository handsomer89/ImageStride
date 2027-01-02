# ImageStride

简体中文 · [English](README.en.md)

一款面向摄影师的本地照片编辑软件，集人像 AI 精修、RAW 调色和批量修图于一体。照片和 AI 运算都在本机处理，原片不会被修改。

[下载软件](https://github.com/handsomer89/ImageStride/releases/latest) · [帮助手册](public/help/index.html) · [预设与模型共享库](https://github.com/handsomer89/ImageStride-Hub)

![ImageStride 修图工作界面](docs/assets/windows/editor.png)

## 主要功能

- **照片调色：** RAW、JPEG、PNG 等共用 RGB16 工作区，按屏幕像素自动补足细节。RAW 显影根据拍摄白平衡[补偿亮度并压缩高光](docs/raw-info.md#亮度与高光)。支持曝光、白平衡、混色、RGB 与明度曲线、LUT、原生 RAW 解码和 16 位 PNG/TIFF 导出。
- **人像精修：** AI 人脸与姿态识别、美肤、脸部与身形调整、合照逐人精修。
- **局部修图：** 蒙版、背景替换、衣物精修、光影、景深、修补和 AI 生图。在「AI 生成」里点「导入」或「导出」，用本地 `.isflow` 文件交换[工作流](docs/workflows.md)。
- **批量修图：** 选片、保存预设、批量同步调整和批量导出。桌面版自动增量保存项目。
- **性能优化：** 动态高清预览、按设备和模型自动选择 AI 加速方式。
- **使用体验：** 中英文界面、一键选择轻量或精细模型、在线检查更新和本地故障诊断。

## 下载与使用

在 [Releases](https://github.com/handsomer89/ImageStride/releases) 下载安装版或免安装版。Windows x64 已有正式发行；Linux x64 和 macOS Apple Silicon 已支持[源码构建](docs/platforms.md)。具体可下载的平台以发行页为准。仓库源码功能可能比已发布安装包更新。

基础修图无需下载模型。需要 AI 功能时，可在「设置 → 常用模型」选择轻量（54.6 MiB）或精细（185.4 MiB）。同一页可分别更改视觉模型和千问生成权重的存储位置，并选择是否迁移。Windows 首次安装时也可指定位置。软件内置可搜索的离线帮助手册。

Windows 新装后，程序在 `ImageStride/app`，同级的 `models`、`diffusion`、`engines`、`cache` 分别存放视觉模型、千问权重、引擎和缓存。免安装版首次启动后使用 `app/ImageStride.exe`。只读位置、Linux 和 macOS 的模型、引擎与缓存默认使用用户资料目录。

桌面版启动后进入项目主页，不自动打开上次的项目。点「夏日原野」可用样片练习。在主页导入或拖入照片、文件夹，确认名称和位置即可创建独立的 [`.isproject` 项目文件](docs/storage.md)。双击已关联的项目文件可直接进入修图。项目内导入会追加照片。

普通原片留在原处，生成图和图层母版随项目保存。换电脑时请连同原片一起带走，保留相对目录结构，在主页点「打开项目文件」。从 1.1.0 升级后首次启动会自动迁移旧项目。Windows 优先保存到程序旁的 `ImageStride/projects`，只读安装、Linux 和 macOS 使用文档目录下的 `ImageStride/Projects`。核对并备份后再点「释放旧库空间」。

在「设置 → 常用模型 → 存储管理」查看占用、更改模型位置或清理旧缓存。旧生成引擎可继续使用，也可选择重新安装，验证成功后再清理旧引擎，只需下载运行时。升级时会自动沿用旧版已关联且可读写的 ComfyUI 模型目录，保留你后来选择的位置。「迁移模型」会在新位置校验成功后释放旧位置的托管副本，「不迁移」保留旧文件。自备文件只读。损坏的托管模型可在设置中重试或移除。Windows 卸载默认只清理临时文件、缓存和日志。

基础修图建议 16 GB 内存和固态硬盘。高像素 RAW 和复杂 AI 功能需要更多内存和显卡资源，详见[设备与算法说明](docs/algorithms.md)。

作者实测配置：Intel Core Ultra 7 265K、RTX 5070 Ti、32 GB DDR5 内存，其他硬件配置未进行实机测试。

## 帮助与开发

- [帮助手册](public/help/index.html)
- [RAW 支持机型与格式](docs/raw-info.md) · 原生 LibRaw 0.22.3，WebAssembly 兼容版 LibRaw 0.22.1
- [多平台构建](docs/platforms.md) · [一键构建测试包（GitHub Actions，联网）](https://github.com/handsomer89/ImageStride/actions/workflows/desktop.yml) · [技术架构](docs/architecture.md)
- [问题反馈](https://github.com/handsomer89/ImageStride/issues)（请附软件版本、系统和复现步骤，去除私人信息）

## 许可

© 2026 [handsomer89](https://github.com/handsomer89)。项目自有代码和素材采用 [CC BY-NC-SA 4.0](LICENSE) 许可，署名、非商业性使用、相同方式共享。第三方运行库和 AI 模型遵循各自的许可。

[用户协议](USER_AGREEMENT.txt) · [第三方声明](THIRD_PARTY_NOTICES.md)
