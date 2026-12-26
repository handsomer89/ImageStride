# 导入调色预设与分享 ImageStride 配方

[项目首页](../README.md) · [交互规则](product.md) · [3D LUT 滤镜](lut.md) · [解析与校验](../src/core/presetFiles.ts)

在「精修 → 预设 → 我的」点击「导入预设」，选择一个 UTF-8 编码的 `.xmp` 或 `.islook` 文件。单个文件上限为 1 MiB。导入后新预设排在列表首位，重名时按顺序加上「(2)」等后缀。导入动作不会修改当前照片。选择预设后可悬停预览、改变强度，再点击应用。若前后对照需要原片，按住空格。

选中「我的」中的一款预设，点击「导出预设」即可保存 `.islook` 文件。导出的是已保存的原始参数。临时拖动预览强度不会改变导出内容。文件名使用 `ImageStride-` 前缀并固定扩展名，保存位置由系统或浏览器的下载设置决定。

## XMP 近似转换

操作参考像素蛋糕的[桌面端预设分享和导入说明](https://www.pixcakeai.com/guide/158978)及[7.0 版更新日志](https://www.pixcakeai.com/guide/32579)。ImageStride 仅导入部分 [Adobe Camera Raw 属性](https://developer.adobe.com/xmp/docs/xmp-namespaces/crs/)。两个渲染引擎对白平衡、曲线、色域和影调的处理不同。应用后请对照原片检查肤色、高光及暗部。

| XMP 项目 | ImageStride 转换规则 |
| --- | --- |
| `Exposure2012`、`Contrast2012` | 曝光按 EV 导入，范围 −5 到 +5，保留两位小数。对比度范围 −100 到 +100。两项都支持不带 2012 后缀的旧字段，新字段优先。 |
| `Highlights2012`、`Shadows2012`、`Whites2012`、`Blacks2012` | 分别映射高光、阴影、白色色阶和黑色色阶。 |
| `Temperature`、`Tint` | 相对色温和色调按 −100 到 +100 导入。缺少对应字段时读取 `IncrementalTemperature`、`IncrementalTint`。只有白平衡名称时不会猜测相机的实际白点。 |
| `Saturation`、`Vibrance`、`ConvertToGrayscale` | 分别映射饱和度、自然饱和度。黑白开启时将饱和度设为 −100。 |
| `LuminanceSmoothing`、`LuminanceNoiseReductionDetail`、`LuminanceNoiseReductionContrast` | 映射亮度降噪、保留细节和对比度。 |
| `ColorNoiseReduction`、`ColorNoiseReductionDetail`、`ColorNoiseReductionSmoothness` | 映射颜色降噪、颜色细节和平滑度。 |
| `SharpenRadius`、`SharpenDetail`、`SharpenEdgeMasking` | 任一出现时，将 `Sharpness` 一并写入细节组。数量 0–150，半径 0.5–3.0。 |
| `Texture`、`Clarity2012` 或 `Clarity`、`Dehaze` | 映射纹理、清晰度与去除薄雾。厂商模型和输出像素不会导入。 |
| `Sharpness`、`GrainAmount`、`PostCropVignetteAmount` | 映射锐化、颗粒和暗角。暗角为负数时取绝对值，正数亮角暂时跳过。 |
| `ToneCurvePV2012` 及红、绿、蓝通道 | 按 RDF 序列读取各控制点，兼容旧版 `ToneCurve`。每条曲线 2–256 个点，输入严格递增，坐标为 0–255 的整数。 |
| `HueAdjustment`、`SaturationAdjustment`、`LuminanceAdjustment` 各色段 | 分别映射八组 HSL。未指定的色段设为 0。 |

Adobe 的 [RAW 白平衡与 JPEG/TIFF 相对色温](https://helpx.adobe.com/my_ms/camera-raw/desktop/using/make-color-tonal-adjustments-camera.html)使用不同单位。ImageStride 目前处理已解码的 sRGB 图像。对 2000–50000 K 的绝对色温，使用 5500 K 作为中性参考，以色温倒数的差分别映射冷暖两端。5500 K 是本项目的近似参考值，实际相机白点可能不同。

「转换说明」列出限制到滑杆边界的提示、特殊换算和已跳过的项目。相机配置文件、镜头校正、蒙版、裁剪、部分颜色分级和第三方专有设置暂不转换。遇到缺少可用调色项的文件，或数值、曲线、XML 结构无效，会停止导入并保留已有预设。

## 原生 ISLOOK

0.5 可附加调色细节、降噪与放大模型 ID、液化背景保护、灯光和镜头参数。读取时逐项验证范围与模型标识，拒绝深度图、冻结区、对焦坐标和未知字段。只保存全局处理方式，切换本机默认算法不会改写预设。

支持保存全局祛瑕方式和保护开关、匀肤强度和肌理、高低频与中性灰参数、智能选区设置、内置背景、LUT、全图或分区超清。只携带参数和所选滤镜。人脸关键点、单人设置、原片、逐像素修补、智能蒙版、画笔和自定义背景照片均留在当前项目。预设强度为 0 时不应用。

`.islook` 是带版本号的单预设 JSON 文件。以下示例可直接存为 UTF-8 文本 `晴天.islook` 后导入。

```json
{
  "format": "ImageStride",
  "version": 1,
  "preset": {
    "name": "晴天",
    "values": { "exposure": 0.2, "temp": 6, "highlights": -12, "vibrance": 8 },
    "portrait": { "acne": 30, "spots": 16 },
    "repair": { "mode": "classic", "protect": true }
  }
}
```

原生格式可以携带基础调色、HSL、曲线、全局人像设置、祛瑕方式、智能匀肤参数、智能选区类别及调整、背景设置和压缩后的 LUT 表。需要模型的项目在目标照片上重新识别。分享包含 LUT 的预设前，请确认自己有权分发该滤镜。

导入器只接受已知字段并校验数据类型、取值范围和数组上限。不会导入原图、文件路径、项目 ID、人物定位点、单人身份、画笔像素、修补块、本地滤镜库 ID 或外部链接。XMP 读取器只解析限定的 [RDF/XML](https://www.w3.org/TR/REC-rdf-syntax/) 结构，不执行脚本、不读取外部实体，也不访问网络。两种文件均在本机处理。

运行 `node --experimental-strip-types --test tests/unit/presetFiles.test.ts` 可验证兼容性、往返一致性、边界和异常输入。
