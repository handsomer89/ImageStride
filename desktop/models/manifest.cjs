// Only these immutable, digest-pinned objects may be requested by the app.
// ModelScope mirrors retain their own repository commit IDs. Regardless of the
// host, the bytes must match the same upstream object before local activation.
const ms = (repo, rev, file) => ({
  label: '魔搭 · 国内直连',
  url: 'https://www.modelscope.cn/models/' + repo + '/resolve/' + rev + '/' + file,
})
const hf = (repo, file, rev = 'main') => [
  { label: 'HF 镜像', url: 'https://hf-mirror.com/' + repo + '/resolve/' + rev + '/' + file },
  { label: 'Hugging Face', url: 'https://huggingface.co/' + repo + '/resolve/' + rev + '/' + file },
]
function media(meta, repo, rev, storage) {
  const id = 'litert-community/MediaPipe-' + repo
  return {
    ...meta,
    sourcePage: 'https://huggingface.co/' + id,
    license: 'Apache-2.0',
    sources: [
      ms(id, rev, meta.file),
      hf(id, meta.file)[0],
      {
        label: 'Google 原始仓库',
        url: 'https://storage.googleapis.com/mediapipe-models/' + storage + '/' + meta.file,
      },
    ],
  }
}

const manifest = [
  media(
    {
      id: 'face',
      name: '面部精修',
      model: 'Face Landmarker',
      file: 'face_landmarker.task',
      detail: '定位五官和脸部轮廓，支持单人精修和分侧调整。',
      bytes: 3758596,
      sha256: '64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff',
    },
    'FaceLandmarker',
    '0c0e15501e4dc661158aeff92a914978c98b331f',
    'face_landmarker/face_landmarker/float16/1',
  ),
  {
    id: 'yunet',
    name: '合照增强',
    model: 'OpenCV YuNet',
    file: 'face_detection_yunet_2023mar.onnx',
    detail: '先搜索小脸，再逐个放大定位。适合多人合影和远景。',
    requires: ['face'],
    bytes: 232589,
    sha256: '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4',
    license: 'MIT',
    sourcePage: 'https://huggingface.co/opencv/face_detection_yunet',
    sources: hf(
      'opencv/face_detection_yunet',
      'face_detection_yunet_2023mar.onnx',
      '3cc26e7f1014a5ee5d74a42acee58bafc9d0a310',
    ),
  },
  media(
    {
      id: 'pose-lite',
      name: '全身美型 · 轻量',
      model: 'BlazePose Lite',
      file: 'pose_landmarker_lite.task',
      detail: '识别 33 个姿态点，适合预览和批量处理。',
      bytes: 5777746,
      sha256: '59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a',
    },
    'PoseLandmarker-Lite',
    'a9d30f147193277950f3d79fb15b43b9f9e72dcf',
    'pose_landmarker/pose_landmarker_lite/float16/1',
  ),
  media(
    {
      id: 'pose-heavy',
      name: '全身美型 · 精细',
      model: 'BlazePose Heavy',
      file: 'pose_landmarker_heavy.task',
      detail: '使用更大的姿态网络。与轻量版可二选一，适合精修。',
      bytes: 30664242,
      sha256: '64437af838a65d18e5ba7a0d39b465540069bc8aae8308de3e318aad31fcbc7b',
    },
    'PoseLandmarker-Heavy',
    '24841825d1bab40da6da17897eb68297f9d5bc03',
    'pose_landmarker/pose_landmarker_heavy/float16/1',
  ),
  media(
    {
      id: 'segment',
      name: '智能选区',
      model: 'Selfie Multiclass',
      file: 'selfie_multiclass_256x256.tflite',
      detail: '分开选择脸部、身体皮肤、头发、衣服、配饰和背景。',
      bytes: 16371837,
      sha256: 'c6748b1253a99067ef71f7e26ca71096cd449baefa8f101900ea23016507e0e0',
    },
    'ImageSegmenter-Selfie-Multiclass',
    '5d8f81cef6ce9075970bb7b0b78e05acb0a9a099',
    'image_segmenter/selfie_multiclass_256x256/float32/1',
  ),
  {
    id: 'matte',
    name: '精细抠图',
    model: 'MODNet',
    file: 'modnet.onnx',
    detail: '计算发丝和人物边缘透明度，用于换底色和透明 PNG。',
    bytes: 25888640,
    sha256: '07c308cf0fc7e6e8b2065a12ed7fc07e1de8febb7dc7839d7b7f15dd66584df9',
    license: 'Apache-2.0',
    sourcePage: 'https://huggingface.co/Xenova/modnet',
    sources: [
      ms('Xenova/modnet', 'eb25f7bc36095a47da55218c558e3af852a6bb0b', 'onnx/model.onnx'),
      ...hf('Xenova/modnet', 'onnx/model.onnx'),
    ],
  },
  {
    id: 'detail',
    name: 'AI 超清',
    model: 'Real-ESRGAN General',
    file: 'realesr_general_x4v3.onnx',
    detail: '分块增强细节，导出二倍尺寸照片。适合裁切后的低分辨率照片。',
    bytes: 4872481,
    sha256: 'c176659ed7fcefdb3c1a69c00120af8a909aed9aaa350f2664751e9a6b0571c6',
    license: 'BSD-3-Clause',
    sourcePage: 'https://huggingface.co/qualcomm/Real-ESRGAN-General-x4v3',
    sources: hf(
      'qualcomm/Real-ESRGAN-General-x4v3',
      'Real-ESRGAN-General-x4v3.onnx',
      '8afb649e7a9db2636188a040918af9811593b98e',
    ),
  },
  {
    id: 'smooth',
    name: 'AI 匀肤',
    model: '混合图层 · U-Net',
    file: 'pytorch_model.pt',
    requires: ['face'],
    detail: '预测肤色和明暗修正图层，保留肌理和五官细节。',
    bytes: 53646276,
    sha256: '760d0c0b95c4e0a692165677fe2b82dbdf8fbbd4a3780ca966599c627b082993',
    license: 'Apache-2.0',
    sourcePage: 'https://www.modelscope.cn/models/iic/cv_unet_skin_retouching_torch',
    sources: [
      ms('iic/cv_unet_skin_retouching_torch', 'v1.0.4', 'pytorch_model.pt'),
      {
        label: '魔搭 · 固定版本',
        url: 'https://www.modelscope.cn/api/v1/models/iic/cv_unet_skin_retouching_torch/repo?Revision=30f890aab89b787aae93c3f396dbf32714bd950e&FilePath=pytorch_model.pt',
      },
    ],
  },
  {
    id: 'abpn',
    name: 'AI 祛瑕',
    model: '双 U-Net · ModelScope',
    file: 'joint_20210926.pth',
    requires: ['face'],
    detail: '检测面部瑕疵并在本机分块修补。支持经典、AI、混合三种效果。',
    bytes: 227618450,
    sha256: 'c9e1388b19d9334c90db08308c86de208f535920ee381ae8a9cb63484a78351a',
    license: 'Apache-2.0',
    sourcePage: 'https://www.modelscope.cn/models/iic/cv_unet_skin_retouching_torch',
    sources: [
      ms('iic/cv_unet_skin_retouching_torch', 'v1.0.4', 'joint_20210926.pth'),
      {
        label: '魔搭 · 固定版本',
        url: 'https://www.modelscope.cn/api/v1/models/iic/cv_unet_skin_retouching_torch/repo?Revision=30f890aab89b787aae93c3f396dbf32714bd950e&FilePath=joint_20210926.pth',
      },
    ],
  },
]
const index = new Map(manifest.map((m) => [m.id, m]))
function definition(id) {
  const model = index.get(id)
  if (!model) throw Error('未知模型')
  return model
}
function resolveIds(ids) {
  if (!Array.isArray(ids) || ids.length > manifest.length) throw Error('模型清单无效')
  const wanted = new Set()
  for (const id of ids) {
    const m = definition(id)
    for (const k of m.requires ?? []) wanted.add(k)
    wanted.add(id)
  }
  return [...wanted]
}
module.exports = { manifest, definition, resolveIds }
