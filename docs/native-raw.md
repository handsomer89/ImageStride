# 原生 RAW 与线性像素接口

## 与图库及高精度引擎的约定

- [desktop/raw.cjs](../desktop/raw.cjs) 保留 `decodeRaw(file, fbdd = 0, onCamera, recover = false, { signal } = {})` → `Promise<Buffer>`（8 位 sRGB PNG），以及 `indexRaw(file, compact = false, { signal } = {})`。默认自动选择本机解码器，缺失或失败时由原有 WebAssembly 路径接手。沿用相机白平衡、自动亮度、sRGB gamma、FBDD、相机方向和高光保护算法。未改旧项目的影调、预设或显示管线。不同 LibRaw 补丁版本和浮点实现可能产生像素差异。
- 新增同模块 `decodeRawLinear(file, { fbdd = 0, recover = false, signal } = {})` → `Promise<RawLinearFrame>`。仅供受信任的主进程使用。图库通过 [desktop/library.cjs](../desktop/library.cjs) 的 `library.readRawLinear(id, options)` 按已授权照片 ID 读取。没有向渲染进程开放任意文件读取。后台任务取消用 `AbortSignal`，共享请求由上层在全部消费者退出后取消。
- 高精度引擎按需读取。缺少原生组件、格式不适用或解码失败时线性调用会拒绝，请使用现有 `library.read(id, fbdd, recover)` 和完整旧引擎。取消错误 `AbortError` 不重试。切勿把 8 位 PNG 扩位当作线性数据。未将线性帧写入启动缓存或项目。若后续缓存，请区分原片标识及修订、像素格式、解码版本和完整 variant，按字节预算淘汰，转移后不可重用已分离的缓冲区。

类型见 [src/engine/rawLinear.ts](../src/engine/rawLinear.ts)。一个帧是一张完整的、按相机方向摆正、从左上角逐行存储的照片。仍须由编辑管线应用用户的旋转、镜像和裁切。没有 Alpha 或行尾填充。

| 字段 | 取值与含义 |
| --- | --- |
| `width`, `height`, `stride` | 方向校正后像素宽高，正整数。每行字节数 `stride = width * 6` |
| `format`, `channels`, `byteOrder` | `'rgb16'`, `3`, `'le'`。RGB 交错，无符号 16 位，小端 |
| `data` | 可转移 `ArrayBuffer`，必须恰好 `stride * height` 字节。小端系统可直接 `new Uint16Array(frame.data)` |
| `colorSpace`, `transfer` | `'linear-srgb'`, `'linear'`。sRGB/Rec.709 原色，D65 白点，LibRaw 已应用相机到工作空间的矩阵，无需再应用相机矩阵、白平衡或逆 sRGB 曲线 |
| `blackLevel`, `whiteLevel` | `0`, `65535`，归一化为 `sample / 65535`。相对白点，场景线性，无绝对亮度标定 |
| `orientation` | `1`，相机方向已应用一次 |
| `variant` | `{ decoder: 'libraw-native', version: '0.22.3-Release', fbdd: 0 \| 1 \| 2, recover: boolean }`，version 取运行时实际值 |

线性入口使用相机白平衡、LibRaw 去马赛克及色彩转换（`output_color=1`），固定 `no_auto_bright=1`、`bright=1`、`gamm=(1,1)`。recover 仅选择 LibRaw 的 `highlight=2`（默认 0）。不套用旧 PNG 的自动亮度、半亮度补偿、肩部压缩或显示编码。高精度引擎需要独立曝光和显示变换，直接显示与旧版亮度可能不同。工作空间边界外的负值及超白可能被 LibRaw 裁切，这不是传感器马赛克、无界浮点 HDR 或相机 ICC 流程。
