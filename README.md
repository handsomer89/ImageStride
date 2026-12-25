# ImageStride

**Windows 本地人像修图工作台**　导入一组照片，选好样片，调整光影与肤色，按需同步到其他照片，再逐张精修、批量另存。原片保持只读，编辑和推理在本机运行。

**0.2.0 · Windows x64 首个桌面开发版**　已生成并验证独立 EXE，支持本地项目库、RAW 解码和显卡加速。浏览器版保留为交互测试入口。

[工作区操作](docs/product.md) · [工程目录与构建](docs/development.md) · [桌面架构](docs/architecture.md) · [GPU 实现与实测](docs/rendering.md)

![ImageStride Windows 版，中央预览、顶部工具、右侧调色面板与底部胶片条](docs/assets/windows/editor.png)

*桌面程序实机截图。内置「夏日原野」示例为 AI 生成，包含一张主图和十二张小尺寸练习图。另见[智能挑图](docs/assets/windows/culling.png)和[创意图层](docs/assets/windows/layers.png)。*

## 在 Windows 上打开

本地构建后，选择一种方式运行。

- **直接试用**　双击 `release/win-unpacked/ImageStride.exe`。请保留整个 `win-unpacked` 文件夹。
- **安装到本机**　运行 `release/ImageStride-0.2.0-win-x64-setup.exe`。开发包未使用代码签名证书，Windows 可能显示未知发布者。

Git 仓库存放源码，构建产物留在本地。开发环境使用 Windows x64、Node.js 24 与 npm。首次安装依赖和获取打包工具需要网络。

```powershell
npm ci
npm start
```

运行 `npm run build:win -- --publish never` 同时生成安装包和独立程序。详见[构建和验收说明](docs/development.md)。

## 试修第一组照片

1. 从左上角进入主页，新建项目。按 Ctrl+O 导入照片，或按 Ctrl+Shift+O 导入文件夹中的照片。也可以直接拖放。
2. 在「图库」按星级、旗标、色标、RAW 或编辑状态筛选。点击「去挑图」检查曝光、清晰度和相似构图，确认后给推荐照片标五星。
3. 双击照片进入「精修」，在右侧使用调色、曲线、HSL 混色或局部蒙版。在「人像」里选择头像，再点击「自然美肤」。按住空格对照原片。
4. 按 Ctrl 或 Shift 在底部多选，按 Ctrl+C 勾选需要同步的参数。默认保留单张手动修改。按 Ctrl+Z 可撤销整批操作。
5. 进入「创意」添加文字或图片水印，拖动图层定位。需要批量应用时点击「同步图层」。按 Ctrl+E 选择输出目录，导出 JPEG 或 PNG。同名文件自动编号。

## 已实现功能

| 模块 | 0.2.0 |
| --- | --- |
| 项目管理 | 本地项目、搜索、重命名、回收站、SQLite 自动保存、原片重新定位、虚拟副本 |
| 图库 | 文件夹导入、评级、色标、旗标、筛选、排序、智能挑图、相似照片分组 |
| 精修 | 单图、并排对比、参考图、参考线、缩放平移、裁剪、旋转、翻转、手动液化和点修 |
| 专业调色 | RGB 直方图、白平衡、自动影调、八色 HSL、总曲线与单通道曲线、径向和线性渐变、亮度范围、羽化及反选 |
| 人像 | 本地正脸检测、分人调整、质感磨皮、匀肤和提亮 |
| 创意与交付 | 文字、图片图层、阴影、混合模式、图层顺序与透明度、预设和批量配方、选择性同步、后台导出、取消和失败项重试 |

## 性能与边界

- **显卡**　点击顶栏 GPU 或 CPU 查看实际设备、成功渲染次数和回退状态。已验证 NVIDIA GeForce RTX 5070 Ti 通过 WebGL 2 和 Direct3D 11 加速预览及后台导出。无需安装 CUDA 工具包。RAW、正脸检测、局部蒙版和文件编码仍有 CPU 工作。
- **RAW**　通过 [LibRaw](desktop/raw/NOTICE.md) 在独立线程中解码。实测样片包含 CR2、NEF、KDC 和测试 DNG。取决于相机和压缩方式，扩展名不保证兼容。目前是 8 位 sRGB 编辑链路，尚不支持 16 位全流程、ICC 软打样和 EXIF 保留。
- **项目数据**　照片保留在原目录，桌面版在本机保存引用、缩略图与调整。请保留原片。浏览器原型的 IndexedDB 数据不会自动迁移。关闭或切换项目后，已保存的编辑状态可恢复，撤销历史不会保留。
- **人像与挑图**　[pico](third_party/pico/NOTICE) 用于正脸定位，柔肤使用肤色和纹理估计。侧脸、遮挡或相似背景色可能造成误差。挑图建议需要人工复核。尚无跨片人物匹配、自动身形重塑、生成式修补或云端交付。

## 项目与许可

主仓库为 [handsomer89/ImageStride](https://github.com/handsomer89/ImageStride)。每个小阶段先本地验收，再推送对应代码和文档。项目采用 [MITNC-1.1](LICENSE)，第三方组件保留各自许可。参见[第三方声明](THIRD_PARTY_NOTICES.md)和[开发约定](AGENTS.md)。
