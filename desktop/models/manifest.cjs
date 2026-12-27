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

function sam(meta) {
  const repo = 'agriggio/smart-onnx-models'
  const revision = '147fac7377264ca3a8942e681b8016a74d7d93bf'
  return {
    ...meta,
    model: 'SAM 2.1 Hiera Small',
    license: 'Apache-2.0',
    sourcePage: 'https://huggingface.co/' + repo,
    sources: hf(repo, meta.file, revision),
  }
}

function biref(meta, repo, msRevision, hfRevision) {
  const file = 'onnx/model_fp16.onnx'
  return {
    ...meta,
    license: 'MIT',
    sourcePage: 'https://huggingface.co/' + repo,
    sources: [ms(repo, msRevision, file), ...hf(repo, file, hfRevision)],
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
    id: 'sface',
    name: '跨照片人物匹配',
    model: 'OpenCV SFace',
    requires: ['face'],
    file: 'face_recognition_sface_2021dec.onnx',
    bytes: 38696353,
    sha256: '0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79',
    detail: '在本机查找同一人物，确认后按人同步。人脸特征仅在本次任务中使用。',
    license: 'Apache-2.0',
    sourcePage: 'https://huggingface.co/opencv/face_recognition_sface',
    sources: hf(
      'opencv/face_recognition_sface',
      'face_recognition_sface_2021dec.onnx',
      '89e1f6f89ab68a12ab974b5b65162abf464a461f',
    ),
  },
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
  sam({
    id: 'sam-encoder',
    name: '点击选物 · 编码器',
    file: 'sam2.1_hiera_small_encoder.onnx',
    detail: '提取照片特征。与解码器配套使用，两份合计 147.4 MiB。',
    bytes: 138018779,
    sha256: 'd1eee90b60dd814dd16db38f4adcb7b7bf39686235b9afe5f00404bdde9188e5',
  }),
  sam({
    id: 'sam-decoder',
    name: '点击选物 · 解码器',
    file: 'sam2.1_hiera_small_decoder.onnx',
    requires: ['sam-encoder'],
    detail: '根据点击位置圈出物体，支持加选和减选。需要配套的编码器。',
    bytes: 16508159,
    sha256: 'a5e2fdb10ed20763df5e2d5937bdbcb6ee108e63ea8bdb87582489360e847c76',
  }),
  {
    id: 'depth-full',
    name: '场景深度 · 全精度',
    model: 'Depth Anything V2 Small · FP32',
    file: 'depth_anything_v2_small.onnx',
    bytes: 99060839,
    sha256: 'afb6a5c28f3b6bf1618c6e43f02073ef9dfdc70e937502d51603e57b0a1df10c',
    detail: '保留完整计算精度，适合多灯重塑、景深分析与精细边缘。',
    license: 'Apache-2.0',
    sourcePage: 'https://huggingface.co/onnx-community/depth-anything-v2-small',
    sources: [
      ms(
        'onnx-community/depth-anything-v2-small',
        '412694b964262937af8683baa8a5433485787a9a',
        'onnx/model.onnx',
      ),
      ...hf(
        'onnx-community/depth-anything-v2-small',
        'onnx/model.onnx',
        '4472b7362082ad9968fee890ca0f1e5aca36b93d',
      ),
    ],
  },
  {
    id: 'depth',
    name: '场景深度 · 轻量',
    model: 'Depth Anything V2 Small · FP16',
    file: 'depth_anything_v2_small_fp16.onnx',
    bytes: 49642442,
    sha256: '2df6223f206b5164e21f664ace61dabeb9bb6a49b8b5a3e00510b4807d0f5b04',
    detail: '估计画面远近与表面起伏，用于立体打光、光影重塑与景深虚化。',
    license: 'Apache-2.0',
    sourcePage: 'https://huggingface.co/onnx-community/depth-anything-v2-small',
    sources: [
      ms(
        'onnx-community/depth-anything-v2-small',
        '412694b964262937af8683baa8a5433485787a9a',
        'onnx/model_fp16.onnx',
      ),
      ...hf(
        'onnx-community/depth-anything-v2-small',
        'onnx/model_fp16.onnx',
        '4472b7362082ad9968fee890ca0f1e5aca36b93d',
      ),
    ],
  },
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
  biref(
    {
      id: 'biref',
      name: '通用抠图',
      model: 'BiRefNet · FP16',
      file: 'birefnet_fp16.onnx',
      detail: '分离完整前景，适合礼服、深色西装和手持花束。可用于换底色、透明 PNG 和 AI 背景。',
      bytes: 489666272,
      sha256: '3654c741eb80bd926ada8fed1713b506ccf8d30eb1f6487e87eb9f234f33df09',
    },
    'onnx-community/BiRefNet-ONNX',
    '7ad37b089f4e810d5a1bb1b08ae9c35435a7d5bd',
    '534d3c82d3bb8b2f0867db6dfbc3a525b8e42f67',
  ),
  biref(
    {
      id: 'biref-lite',
      name: '轻量抠图',
      model: 'BiRefNet Lite · FP16',
      file: 'birefnet_lite_fp16.onnx',
      detail: '用较小的模型分离前景。适合预览和批量换底，可与通用版分别安装。',
      bytes: 114538221,
      sha256: 'd39b897ceb16ae654c1731f3dba0cf9b368d9cae74b5a57459b455cc8bfec402',
    },
    'onnx-community/BiRefNet_lite-ONNX',
    '7a387b7aa4fa82a33adf7a0f32e2ea6678106a08',
    'de15b22ba131738a16dff04aab8bdf8dc32e3ac1',
  ),
  {
    id: 'drunet',
    name: 'AI 降噪 · DRUNet',
    model: 'DRUNet Color',
    file: 'drunet_color.onnx',
    bytes: 130589232,
    sha256: '2ae3ab5eb15daac2ee79be984d584b908ce7f0f60b27be87d005f728c2aa0087',
    detail: '按噪声水平去除细密杂色。建议放大检查纹理，使用前请查阅模型来源说明。',
    license: 'MIT',
    sourcePage: 'https://huggingface.co/synthscript/drunet-color-onnx',
    sources: hf(
      'synthscript/drunet-color-onnx',
      'drunet_color.onnx',
      'a2b9fccfa27b197f44a3876c567f5e48970c44a7',
    ),
  },
  {
    id: 'denoise',
    name: 'AI 降噪',
    model: 'NAFNet SIDD · FP16',
    file: 'nafnet-sidd-w32-fp16.onnx',
    bytes: 58957563,
    sha256: '74bb136d6e78ebab8490c7db29b5bda37c270bd382a03990c66d9cc17271f581',
    detail: '处理 RAW 解码后的颗粒和彩色噪点，也可用于 JPEG，支持原尺寸局部检查。',
    license: 'MIT',
    sourcePage: 'https://huggingface.co/tomfl/obscura-models',
    sources: hf(
      'tomfl/obscura-models',
      'nafnet-sidd-w32-fp16.onnx',
      'd55684db2a6d43c29bed6223c6bbf0fb11bbcdae',
    ),
  },
  {
    id: 'quick',
    name: 'AI 超清 · 轻量',
    model: 'QuickSRNet Large',
    file: 'quicksrnet_large_4x_checkpoint_float32.pth.tar',
    bytes: 5259689,
    sha256: 'c366b9e2f1436cec4d49d4cc18f65af53ee82a8f4a1a8af13a64cf1ef6a9c0fb',
    detail: '快速二倍放大。适合批量交付和较保守的增强，建议从 35 开始。',
    license: 'BSD-3-Clause',
    sourcePage: 'https://github.com/quic/aimet-model-zoo/tree/develop/aimet_zoo_torch/quicksrnet',
    sources: [
      {
        label: 'GH-Proxy · 国内直连',
        url: 'https://gh-proxy.com/https://github.com/quic/aimet-model-zoo/releases/download/phase_2_january_artifacts/quicksrnet_large_4x_checkpoint_float32.pth.tar',
      },
      {
        label: 'GitHub 原始仓库',
        url: 'https://github.com/quic/aimet-model-zoo/releases/download/phase_2_january_artifacts/quicksrnet_large_4x_checkpoint_float32.pth.tar',
        redirectHosts: ['release-assets.githubusercontent.com', 'objects.githubusercontent.com'],
      },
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
