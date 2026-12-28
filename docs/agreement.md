# Windows 安装与首次启动协议

[用户协议](../USER_AGREEMENT.txt) · [软件许可证](../LICENSE) · [安装配置](../electron-builder.cjs) · [启动检查](../desktop/agreement.cjs)

ImageStride 1.0.0 使用[用户协议 1.0.0](../USER_AGREEMENT.txt)。除另有许可标注的材料外，项目有权许可的自有代码、程序、文档和素材采用 [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/deed.zh-hans)。可以为非商业目的复制、分享和改编。使用目的决定是否符合非商业性，个人和机构均可适用。软件许可证提供完整的[官方英文文本](https://creativecommons.org/licenses/by-nc-sa/4.0/legalcode.txt)，也可在线阅读[中文法律文本](https://creativecommons.org/licenses/by-nc-sa/4.0/legalcode.zh-hans)。用户协议说明数据处理、使用风险和授权范围，不增加许可限制。

## 使用流程

1. 交互安装时，安装向导会在目录和模型选择前显示两份文件的完整正文。使用滚轮或翻页键阅读，勾选同意后才可继续。选择取消可退出安装。
2. 安装完成页提供「再次阅读用户协议和软件许可证」链接，打开本机安装目录的 `resources/licenses/ImageStride-terms.txt`。用户协议和许可证的独立副本也保存在同一目录中。
3. 第一次启动桌面版时，在「用户协议」和「软件许可证 · CC BY-NC-SA 4.0」两个标签间切换。正文可以滚动、选中和复制。用 A− 和 A+ 调整字号，键盘可用 Tab、左右方向键、Home、End 和翻页键。勾选后点击「同意并继续」进入工作区。
4. 点击「不同意并退出」、按 Esc 或关闭窗口即可退出。此时不会打开或保存项目，不会导入排队的文件，也不会下载模型。下次启动仍会显示协议。
5. 独立程序、解压版和静默安装均沿用首次启动检查。任意一份文件的正文发生变化时，下一次启动会再次要求确认。只升级应用版本且正文保持不变时，无需重复确认。
6. 进入工作区后点右上角「帮助」，在「关于与许可」中查看版本、作者、项目主页与条款。点目录定位到「CC BY-NC-SA 4.0」或各项第三方声明。正文可以滚动、选中和复制。点「打开帮助文档」可阅读安装目录内的 `help/index.html`。

## 本机照片缓存

桌面版默认关闭 [RAW 启动缓存](../desktop/raw/startup-cache.cjs)。启用后正常退出时，应用最多保留一张当前 RAW 主图解码后的无损 PNG，用于下次重开。标准模式上限为 128 MiB，「节省显存与内存」模式为 96 MiB。文件含可还原的完整画面，应用不另行加密。若使用共享电脑或处理敏感照片，可在「设置 → 性能 → RAW 启动缓存」取消勾选，关停并清除这份缓存。未明确启用时，旧版留存的缓存不会被使用，可点「清除本机保留的旧 RAW 缓存」。清除操作保留原片、项目与导出文件。

## 共享库的网络设置

预设和工作流默认使用 Cloudflare，两个官方源中仅 Cloudflare 提供社区统计。要停用它，请在「设置 → 共享库」编辑 Cloudflare，清空统计服务地址并点「保存统计设置」。选择 GitHub 时只读取文件，不显示统计，也不向 Cloudflare 发送请求。自建源默认仅在本机统计。

目录和排行每页最多 24 项，预览、检索表和配方按需获取。启用社区统计后，应用按共享库与统计服务地址分别生成随机安装标识。普通浏览查询当前一组编号，排行请求包含类别、排序、目录版本和续页游标。筛选后查榜还会发送匹配条目的目录位置，服务可据此了解匹配范围。成功导入、点赞和评分等操作会发送条目标识、版本、动作和相应值。统计请求不含照片、人物特征、选区、文件路径、搜索词或提示词。详见[排行和隐私](hub.md#排行和隐私)。

## 安装目录与升级

请保留默认路径，或为 ImageStride 新建专用空目录。将原片、导出照片、项目、模型库和代码保存在安装目录外。Windows 升级或卸载需要移除程序目录。

- 选择已有内容的目录时，若「下一步」不可用，请换一个空目录。安装向导有时会在所选位置下自动追加 `ImageStride` 子目录，检查以最终应用位置为准。
- 可以在已注册的原安装位置升级。若提示有其他文件，请先备份并移出自己存入的文件，再重试。选择不同的目标目录也会检查原安装位置。遇到安装损坏或用途不明的文件，请先备份，避免直接删除目录。
- [目录检查](../desktop/installer/directory.nsh)会在执行安装前核对目标目录和待替换的旧目录，静默模式也会检查。新版本的卸载程序同样检查程序文件。遇到不受支持的目录、额外文件或目录链接时会停止，静默操作返回错误码 32。该检查按名称和类型判断，无法保护被改写成程序文件同名的私人内容。请勿将私有文件放入应用目录。

## 本机记录与启动顺序

[协议页](../desktop/agreement/index.html)由主进程从程序包内的两份原文生成，内容以纯文本显示，不加载外部资源。该页面只能向当前主窗口发送同意或拒绝的决定。用户确认前，编辑器、照片和模型资源路由关闭，项目数据库、模型服务和生成服务尚未初始化。安装向导选择的模型仍由原模型管理器在通过检查后处理。

应用在当前用户数据目录的 `agreement.json` 保存确认时间、程序版本、两份正文各自的 SHA-256 摘要和记录格式版本。摘要按 UTF-8 文本计算，忽略开头的 BOM 和换行形式差异。写入临时文件并替换成功之后才继续启动。写入失败可在原页面重试。记录缺失或损坏会重新显示协议。若程序包中的原文缺失、为空或无法按 UTF-8 解码，启动停止。

协议记录与项目、照片分开保存。拒绝更新后的条款会保留已有记录和项目。该记录用于本机启动判断，不包含照片、项目路径或用户身份信息。

## 分发核对清单

- **自有内容**　保留已提供的署名、版权、来源、许可和免责说明，注明改动并保留已有修改说明。可写作「[ImageStride](https://github.com/handsomer89/ImageStride) © 2026 handsomer89，采用 [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)，按现状提供」，再附实际改动。分享改编作品时，为自己的贡献选择相同许可、相同许可要素的后续版本或 CC 认可的兼容许可，并附相应原文或链接。不得另加限制这些权利的条款或有效技术措施。
- **源码与资源库**　检查两仓库根目录的 `LICENSE` 均为 CC 官方全文。项目说明单列适用范围和 [SPDX 标识](https://spdx.org/licenses/CC-BY-NC-SA-4.0.html) `CC-BY-NC-SA-4.0`。[GitHub 许可检测](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/licensing-a-repository#detecting-a-license)只匹配部分模板。即使网页未显示对应标签，仍应核对实际文件。逐项确认第三方素材、示例照片和投稿的授权，尤其是预览图和肖像。用户的作品不会仅因使用软件而自动套用项目许可。
- **Windows 程序**　对照[第三方组件声明](../THIRD_PARTY_NOTICES.md)检查 Electron、Chromium 的许可文件和 `resources/licenses/` 内的上游许可、版权及 NOTICE。核对 [LibRaw 对应源码](../desktop/raw/NOTICE.md)和 [7-Zip 24.09 源码](https://github.com/ip7z/7zip/tree/24.09)，按所选分发方式履行源码提供义务。按[微软条款](../third_party/onnxruntime/DirectML-LICENSE.txt)核对 DirectML 的平台、分发范围及数据说明。
- **引擎与模型**　检查安装包未包含推理模型权重和 ComfyUI 运行环境。千问图像 2.1 公开权重仅限[非商业研究或评估](../third_party/qwen-image/LICENSE)。桌面程序另起进程，Python 适配器直接导入 ComfyUI 模块。若组合分发，需单独评估是否构成受 GPLv3 约束的组合作品，以及能否同时满足相关许可。[CC 兼容许可清单](https://creativecommons.org/compatible-licenses/)未将 GPLv3 列入 BY-NC-SA 的兼容许可。

[Creative Commons 的软件说明](https://creativecommons.org/faq/#can-i-apply-a-creative-commons-license-to-software)不建议将 CC 许可用于软件。它没有专门的源码交付条款，不授予专利权或商标权，与其他软件许可组合时还需核对兼容性。以上清单用于核对分发内容，完整权利义务以各自许可和适用法律为准。

## 打包与验收

- 维护正文时只更新仓库根目录的 `USER_AGREEMENT.txt` 和 `LICENSE`。[打包辅助程序](../desktop/installer/agreement.cjs)会在 `beforePack` 中生成带 UTF-8 BOM 和 Windows 换行的合并副本，供 NSIS 原生协议页与安装完成页读取。修改正文后重新执行 `npm run build:win`，避免复用旧的解压产物。
- [目录清单生成器](../desktop/installer/layout.cjs)在 `afterPack` 读取本次打包的文件名，加入安装和更新所需的文件，生成 `ImageStride-layout.nsh`。清单编译进安装器和卸载器。后续版本若移除程序文件，需在改动时一并核对已发布的文件名，保证正常升级。
- 运行 `node --experimental-strip-types --test tests/unit/agreement.test.ts` 核对官方许可全文摘要、安装器合并文本、内容变更、事件来源、拒绝、记录损坏和保存失败。
- 运行 `node tests/desktop/installer.mjs <makensis.exe 路径>` 在新建测试目录编译独立的 NSIS 向导，检查真实中文正文、勾选状态、完成页链接、目录页按钮状态、静默模式、已有安装目录和模型选择。测试不会安装应用、运行卸载器或修改注册表。
- 运行 `node tests/desktop/agreement.mjs <ImageStride.exe 路径>` 验证桌面协议页面、拒绝退出、写入失败、排队导入、重开和条款更新。省略路径时使用已有的桌面版构建和本地 Electron。该脚本只使用独立测试目录与合成图。
- 运行 `node tests/desktop/package.mjs` 核对独立程序内的原文、可读副本与第三方声明。运行 `node tests/desktop/settings.mjs <ImageStride.exe 路径>` 检查「帮助 → 关于与许可」的程序版本、协议正文和许可目录。其他桌面用例在核对隔离目录后通过实际页面确认协议。
