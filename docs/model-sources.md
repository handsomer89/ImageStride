# 本地关键点模型的来源和许可

ImageStride 采用 Google 发布的两份 MediaPipe 模型包，固定到 `float16/1`。原始下载文件、权重与元数据保持不变。[模型声明](../third_party/mediapipe/NOTICE.md)记录了作者、下载地址和完整性校验值。

## 发布记录

| 模型 | 固定版本 | 字节数 | Google 对象版本号 |
| --- | --- | ---: | --- |
| [Face Landmarker](https://developers.google.com/edge/mediapipe/solutions/vision/face_landmarker#models) | [face_landmarker.task](https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task) | 3,758,596 | `1683136941916318` |
| [Pose Landmarker Lite](https://developers.google.com/edge/mediapipe/solutions/vision/pose_landmarker#models) | [pose_landmarker_lite.task](https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task) | 5,777,746 | `1682624736756847` |

Google 开发者文档在 **Models** 表格中链接到下列模型卡。两张卡片均明确标注 `apache-2.0`，并记录整个 `.task` 文件的大小和 SHA-256。下载的固定版本与模型卡记录相符。表中对象版本号取自固定版本的响应头，模型卡列出的 `latest` 别名有独立的对象版本号。

- [Face Landmarker 模型卡](https://huggingface.co/litert-community/MediaPipe-FaceLandmarker/blob/cfb66f449dc5cb9f8dada3d52174d4cdae1c9ef1/README.md)包含人脸检测、478 个面部关键点、表情系数以及几何元数据。SHA-256 为 `64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff`。
- [Pose Landmarker Lite 模型卡](https://huggingface.co/litert-community/MediaPipe-PoseLandmarker-Lite/blob/105f65fd3484e46a25fe517a3722932d4392083c/README.md)包含人体检测和 33 个姿态关键点的轻量模型。SHA-256 为 `59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a`。

## 再分发依据

以上声明对应模型包本身。Google 在各组件的模型卡中也注明了 Apache License 2.0，分别见 [BlazeFace 第 1 页](https://huggingface.co/litert-community/MediaPipe-FaceLandmarker/blob/cfb66f449dc5cb9f8dada3d52174d4cdae1c9ef1/MediaPipe%20BlazeFace%20Model%20Card%20%28Short%20Range%29.pdf)、[Face Mesh V2 第 1 页](https://huggingface.co/litert-community/MediaPipe-FaceLandmarker/blob/cfb66f449dc5cb9f8dada3d52174d4cdae1c9ef1/Model%20Card%20MediaPipe%20Face%20Mesh%20V2.pdf)、[Blendshape V2 第 1 页](https://huggingface.co/litert-community/MediaPipe-FaceLandmarker/blob/cfb66f449dc5cb9f8dada3d52174d4cdae1c9ef1/Model%20Card%20Blendshape%20V2.pdf)和 [BlazePose GHUM 3D 第 2 页](https://huggingface.co/litert-community/MediaPipe-PoseLandmarker-Lite/blob/105f65fd3484e46a25fe517a3722932d4392083c/Model%20Card%20BlazePose%20GHUM%203D.pdf)。

根据 [Apache License 2.0 第 2、4 节](https://www.apache.org/licenses/LICENSE-2.0)，在遵循许可条件时可复制、分发这些模型。发布 ImageStride 时请随模型附上 [LICENSE](../third_party/mediapipe/LICENSE) 和 [NOTICE.md](../third_party/mediapipe/NOTICE.md)，保留适用的上游声明。若后续修改模型，需要明确标注修改，重新核对来源和校验值。运行库和其他依赖各自的声明另见[第三方组件声明](../THIRD_PARTY_NOTICES.md)。

## 适用范围

面部模型用于定位五官，姿态模型适合单人且头部可见的场景。严重遮挡、侧脸、多人重叠或人物过小都可能导致定位错误。编辑时应先检查作用区域，保留手动修正与撤销。模型卡将身份识别、监控与生命安全决策列为适用范围之外的用途。

## 校验本地文件

在仓库根目录使用 PowerShell 计算校验值，与上方记录逐一核对。

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath 'third_party/mediapipe/face_landmarker.task', 'third_party/mediapipe/pose_landmarker_lite.task'
```
