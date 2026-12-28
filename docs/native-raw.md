# 原生 RAW 与线性像素接口

## 与图库及高精度引擎的约定

- [desktop/raw.cjs](../desktop/raw.cjs) 保留 `decodeRaw(file, fbdd = 0, onCamera, recover = false, { signal } = {})` → `Promise<Buffer>`（8 位 sRGB PNG），以及 `indexRaw(file, compact = false, { signal } = {})`。默认自动选择本机解码器，缺失或失败时由原有 WebAssembly 路径接手。沿用相机白平衡、自动亮度、sRGB gamma、FBDD、相机方向和高光保护算法。未改旧项目的影调、预设或显示管线。不同 LibRaw 补丁版本和浮点实现可能产生像素差异。
- 新增同模块 `decodeRawLinear(file, { fbdd = 0, recover = false, signal } = {})` → `Promise<RawLinearFrame>`。仅供受信任的主进程使用。图库通过 [desktop/library.cjs](../desktop/library.cjs) 的 `library.readRawLinear(id, options)` 按已授权照片 ID 读取。没有向渲染进程开放任意文件读取。后台任务取消用 `AbortSignal`，共享请求由上层在全部消费者退出后取消。
- 高精度引擎按需读取。原生解码不可用时同一队列尝试 LibRaw WASM 的 RGB16 输出。两者都不可用时自动模式使用 `library.read(id, fbdd, recover)` 和原有普通引擎，严格模式报错。取消错误 `AbortError` 不重试。切勿把 8 位 PNG 扩位当作线性数据。未将线性帧写入启动缓存或项目。若后续缓存，请区分原片标识及修订、像素格式、解码版本和完整 variant，按字节预算淘汰，转移后不可重用已分离的缓冲区。

类型见 [src/engine/rawLinear.ts](../src/engine/rawLinear.ts)。一个帧是一张完整的、按相机方向摆正、从左上角逐行存储的照片。仍须由编辑管线应用用户的旋转、镜像和裁切。没有 Alpha 或行尾填充。

| 字段 | 取值与含义 |
| --- | --- |
| `width`, `height`, `stride` | 方向校正后像素宽高，正整数。每行字节数 `stride = width * 6` |
| `format`, `channels`, `byteOrder` | `'rgb16'`, `3`, `'le'`。RGB 交错，无符号 16 位，小端 |
| `data` | 可转移 `ArrayBuffer`，必须恰好 `stride * height` 字节。小端系统可直接 `new Uint16Array(frame.data)` |
| `colorSpace`, `transfer` | `'linear-srgb'`, `'linear'`。sRGB/Rec.709 原色，D65 白点，LibRaw 已应用相机到工作空间的矩阵，无需再应用相机矩阵、白平衡或逆 sRGB 曲线 |
| `blackLevel`, `whiteLevel` | `0`, `65535`，归一化为 `sample / 65535`。相对白点，场景线性，无绝对亮度标定 |
| `orientation` | `1`，相机方向已应用一次 |
| `variant` | `{ decoder: 'libraw-native', version: '0.22.3-Release', fbdd: 0 \| 1 \| 2, recover: boolean }`，decoder 也可为 `libraw-wasm`，version 取运行时实际值 |

线性入口使用相机白平衡、LibRaw 去马赛克及色彩转换（`output_color=1`），固定 `no_auto_bright=1`、`bright=1`、`gamm=(1,1)`。recover 仅选择 LibRaw 的 `highlight=2`（默认 0）。不套用旧 PNG 的自动亮度、半亮度补偿、肩部压缩或显示编码。高精度引擎需要独立曝光和显示变换，直接显示与旧版亮度可能不同。工作空间边界外的负值及超白可能被 LibRaw 裁切，这不是传感器马赛克、无界浮点 HDR 或相机 ICC 流程。

## 进程和数据传递

[调度器](../desktop/raw.cjs)串行处理所有完整帧。节省模式下缩略图共享队列，标准模式可另外执行一项缩略图任务。根据可用 CPU 和内存为全图选 1 至 4 个 OpenMP 线程，缩略图固定为 1 个。每次用独立 Node Worker 调用一次 [C++ 辅助进程](../native/raw/main.cpp)。只从已知应用目录定位程序，不搜索 PATH，不依赖系统 LibRaw。辅助进程以当前用户身份运行，隔离崩溃和内存生命周期，不具备额外的权限沙箱。

[Worker](../desktop/raw/decode.cjs)检查普通文件和 512 MiB 上限，以只读方式打开原片，把已打开的句柄交给子进程的标准输入。这样不会在命令行中暴露路径，也不需要转换 Windows 文件名编码。辅助进程要求输入可定位，重新检查大小并在内存中调用 LibRaw。参数依次为模式（`p` 传统 PNG 的像素、`t` 半尺寸、`l` 线性）、FBDD、是否恢复高光、线程数。标准输出只传一帧二进制数据。进程返回码 0 表示完整，4 表示略过快速缩略图，其他非零、异常退出、超时（120 秒）或协议错误都会拒绝本次原生结果。PNG 和线性帧请求均可再尝试 WASM。对 X-Trans 保留原 PNG 插值路径。解码错误不缓存。

[启动缓存](raw-info.md#解码缓存)默认关闭。旧版未明确启用时不复用或覆盖残留的 PNG，可在「设置 → 高级设置」单独清除。主动开启后，缓存摘要绑定实际解码后端、LibRaw 版本、是否回退、FBDD 档位、高光保护及返回格式（PNG、8 位、sRGB）。同一会话内，原生解码失败后已生成的兼容图仍驻留时，相同请求直接复用，以免显示与导出重复解码。重启时按当前可用后端检查，版本或格式不匹配会重新解码。16 位线性帧不读写这份缓存。

### ISR1 协议

头部固定 192 字节。除专门注明的字段以外，数值均为小端 uint32。保留位为零。此协议只用于进程与 [Worker 读端](../desktop/raw/native.cjs) 之间。

| 字节偏移 | 字段 |
| --- | --- |
| 0–3 | ASCII `ISR1` |
| 4–7 | 各 1 字节，依次为模式 ASCII、FBDD、recover、Bayer 标志 |
| 8、12 | LibRaw 版本整数、请求线程数 |
| 16、20、24、28 | 实际位图宽、高、通道数、每通道位深 |
| 32、36 | 行字节数、载荷总字节数 |
| 40、44、48、52 | float32 ISO、焦距、快门秒数、光圈值 |
| 56–63 | 保留 |
| 64–127、128–191 | 厂商和型号的有界字节串，仅由已有的拍摄字段过滤器处理 |
| 192 起 | 紧密像素，每次最多写 256 KiB，单帧无尾随数据 |

协议两端都限制尺寸，原生全幅最多 1.6 亿像素，线性帧还限制为 576 MiB 即 100,663,296 像素，快速索引最多 6400 万传感器像素。Worker 校验头、解码参数、精确长度和退出状态。传统接口的高光保护继续在 [highlights.cjs](../desktop/raw/highlights.cjs) 处理，缩略图继续由原算法缩至最长边 340 像素。线性接口直接把管道分块复制到一块独立的目标内存，通过 Worker 转移所有权，不生成 PNG、不落盘。仍有子进程内的输入和 LibRaw 工作内存、完整输出、管道及接收帧的开销。96 MP RGB16 的单帧约为 550 MiB，调用方应尽快释放，不能把多张这样的帧长期放入普通预览缓存。

排队期间可立即取消。进行中的取消会终止原生进程，等管道关闭和 Worker 退出后才允许下一张开始。退出编辑器时也会取消未完成的任务。启动缓存只保留已完成的传统 PNG。

## 构建与复验

Windows x64 目标使用 x64 Node.js 24、CMake 3.24+、Visual Studio 2022 的 C++ 桌面开发工具、MSVC v143、Windows SDK 和 x64 Microsoft.VC143.OpenMP 发布运行库。Linux x64 使用 GCC、静态 libgomp、Make、CMake 和 Node.js。Apple Silicon 使用 arm64 Node、AppleClang、CMake 和 Homebrew libomp。见[多平台构建与验收](platforms.md)。运行以下命令前先按[工程说明](development.md)安装 npm 依赖。

```sh
npm run build:raw
node --experimental-strip-types --test tests/unit/rawNative.test.ts tests/unit/raw.test.ts tests/unit/rawInfo.test.ts tests/unit/rawImport.test.ts
npm run build:raw -- --compare-wasm
node tests/desktop/raw-native.mjs <本机已授权的拜耳原片路径> ...
```

[构建脚本](../scripts/build-raw.cjs)使用[固定的官方源码与 SHA-256](../native/raw/CMakeLists.txt)，初次配置需联网访问 www.libraw.org。原生默认 0.22.3，另有仅用于对照的 0.22.1，匹配现有 WASM。两者均不启用可选的外部 JPEG、zlib 或 LCMS 解码依赖。许可及源码见[随包声明](../desktop/raw/NOTICE.md)。开发版从 `.cache/native-raw/<platform>-x64` 读取，旧版本仅从独立的 `compare-wasm` 子目录用于对照测试。未构建时原生专项测试会跳过，验收时检查跳过计数。

Linux 将 libgomp.a 链入 `native-raw/linux-x64/imagestride-raw`，用 ldd 检查运行时依赖。Mac 只接受 arm64，随应用放入 `native-raw/darwin-arm64/libomp.dylib`。仅修改构建产物的加载路径为 `@loader_path`，以 lipo 和 otool 复核架构与引用。Mach-O 构建期本机签名只用于本地验证。分发需由作者签署嵌套组件和应用并完成公证。任一目标缺少原生组件时沿用原有 8 位兼容路径，不伪造线性数据。

Windows 的 `pack:win` 和 `build:win` 在打包前自动构建正式组件，静态链接 LibRaw 和 MSVC C/C++ 运行时，在 `resources/native-raw/win32-x64/` 仅放入 `imagestride-raw.exe` 与 `vcomp140.dll`。缺失运行库、版本不匹配或错误平台会阻止打包。随包后用 `node tests/desktop/package.mjs` 核验实际 x64 PE、版本和合成竖拍 DNG 的直接解码，避免 WASM 回退掩盖损坏的辅助程序。安装和便携运行均无需用户另装编译器。Apple Silicon 构建关闭 LibRaw 的浮点乘加融合，避免额外的舍入差异。合成 DNG 仍严格对照六组参数及缩略图，若 PNG 字节不同，会报告变化的通道数与最大差值。

真实桌面入口先执行 `npm run build:editor`，再用 `node tests/desktop/raw-import.mjs` 和 `node tests/desktop/raw-profiles.mjs` 检查普通路径的合成输入。设置 `IMAGESTRIDE_TEST_LINEAR=1` 再运行 `node tests/desktop/raw-profiles.mjs` 以验证高精度 RAW 影调、预设、撤销、导出和重开。可将 `IMAGESTRIDE_TEST_RAW` 设为本机有权使用、能装入启动缓存的大幅 Bayer 原片，用 `node tests/desktop/raw-first-photo.mjs` 在独立测试资料库中测量 Ctrl+O 至首图显示、可编辑和重启耗时。测试普通路径启动缓存时先在高级设置中取消自动选择精度。首图计时结束后，脚本在测试资料库的高级设置里主动启用 RAW 启动缓存，再测重启。测试使用应用真实入口，仅由脚本代替系统文件选择。测试资料库包含本机原片路径、缩略图和可还原照片的缓存，不要提交。
