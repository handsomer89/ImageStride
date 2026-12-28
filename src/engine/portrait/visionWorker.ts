import { hardwareDelegate } from './visionDevice'
import type { FaceBox } from '../../platform/modelTypes'
import { FaceLandmarker, PoseLandmarker, ImageSegmenter, FilesetResolver } from '@mediapipe/tasks-vision'
import type { Point, Landmarks } from './types'

const root = 'stride://editor/vision/'
let face: FaceLandmarker | undefined
let pose: PoseLandmarker | undefined
let segmenter: ImageSegmenter | undefined
type Options = { face: boolean; pose?: 'pose-lite' | 'pose-heavy'; boxes: FaceBox[]; poseHints?: Point[][] }
type Delegate = 'GPU' | 'CPU'
const round = (n: number) => Math.round(n * 100000) / 100000
async function options(name: string, delegate: 'GPU' | 'CPU') {
  const response = await fetch(root + name)
  if (!response.ok) throw Error('无法加载本地模型 ' + name)
  return { modelAssetBuffer: new Uint8Array(await response.arrayBuffer()), delegate }
}

async function detect(image: ImageBitmap, delegate: Delegate, plan: Options): Promise<Landmarks> {
  const wasm = await FilesetResolver.forVisionTasks(root.slice(0, -1))
  // The Emscripten loaders share a factory. Always initialize them sequentially.
  if (plan.face)
    face ??= await FaceLandmarker.createFromOptions(wasm, {
      baseOptions: await options('face_landmarker.task', delegate),
      numFaces: 6,
      minFaceDetectionConfidence: 0.4,
      minFacePresenceConfidence: 0.45,
    })
  if (plan.pose)
    pose ??= await PoseLandmarker.createFromOptions(wasm, {
      baseOptions: await options(
        plan.pose === 'pose-lite' ? 'pose_landmarker_lite.task' : 'pose_landmarker_heavy.task',
        delegate,
      ),
      numPoses: 4,
      minPoseDetectionConfidence: 0.42,
      minPosePresenceConfidence: 0.5,
    })
  const faces: Point[][] = (plan.face ? face!.detect(image).faceLandmarks : []).map((f) =>
    f.map((p) => ({ x: round(p.x), y: round(p.y) })),
  )
  const bodies = (plan.pose ? pose!.detect(image).landmarks : [])
    .filter((b) =>
      [11, 12].every(
        (i) => b[i].visibility >= 0.6 && b[i].x >= 0 && b[i].x <= 1 && b[i].y >= 0 && b[i].y <= 1,
      ),
    )
    .map((b) => b.map((p) => ({ x: round(p.x), y: round(p.y), visibility: round(p.visibility) })))
  const { width: w, height: h } = image
  const distance = (a: Point, b: Point) => Math.hypot((a.x - b.x) * w, (a.y - b.y) * h)
  // Short-range face detection misses people in a wide shot. YuNet and pose
  // boxes propose regions, never editable faces without a verified face mesh.
  const hints = [
    ...plan.boxes.map((b) => ({
      center: { x: b.x + b.w / 2, y: b.y + b.h / 2 },
      edge: Math.max(b.w * w, b.h * h) * 1.85,
    })),
    ...(plan.poseHints ?? bodies)
      .filter((b) => b.length >= 13 && (b[0].visibility ?? 0) >= 0.6)
      .map((b) => ({
        center: b[0],
        edge: Math.max(distance(b[11], b[12]) * 1.65, distance(b[7], b[8]) * 3),
      })),
  ]
  for (const { center, edge } of hints) {
    if (!plan.face || faces.length >= 16) break
    if (faces.some((f) => distance(f[1], center) < distance(f[10], f[152]) * 0.54)) continue
    const size = Math.round(Math.min(Math.max(w, h), Math.max(48, edge)))
    const x = Math.round(center.x * w - size / 2),
      y = Math.round(center.y * h - size / 2)
    const crop = await createImageBitmap(image, x, y, size, size)
    try {
      for (const f of face!.detect(crop).faceLandmarks) {
        const mapped = f.map((p) => ({ x: round((p.x * size + x) / w), y: round((p.y * size + y) / h) }))
        if (
          distance(mapped[1], center) > size * 0.26 ||
          distance(mapped[10], mapped[152]) < 12 ||
          faces.some(
            (other) =>
              distance(other[1], mapped[1]) <
              Math.max(distance(other[10], other[152]), distance(mapped[10], mapped[152])) * 0.48,
          )
        )
          continue
        faces.push(mapped)
        break
      }
    } finally {
      crop.close()
    }
  }
  return { faces: faces.sort((a, b) => a[1].x - b[1].x), bodies: bodies.sort((a, b) => a[0].x - b[0].x) }
}

async function separate(image: ImageBitmap, delegate: Delegate) {
  const wasm = await FilesetResolver.forVisionTasks(root.slice(0, -1))
  segmenter ??= await ImageSegmenter.createFromOptions(wasm, {
    baseOptions: await options('selfie_multiclass_256x256.tflite', delegate),
    outputCategoryMask: false,
    outputConfidenceMasks: true,
  })
  const output = segmenter.segment(image)
  try {
    const masks = output.confidenceMasks
    if (!masks || masks.length !== 6) throw Error('分区模型类别与程序不兼容')
    const planes = masks.map((p) => p.getAsFloat32Array())
    const { width, height } = masks[0]
    // Two dominant classes and the boundary mixture fit into two bytes per pixel.
    const data = new Uint8Array(width * height * 2)
    for (let i = 0; i < width * height; i++) {
      let a = 0,
        b = 1
      if (planes[a][i] < planes[b][i]) {
        a = 1
        b = 0
      }
      for (let c = 2; c < 6; c++) {
        if (planes[c][i] > planes[a][i]) {
          b = a
          a = c
        } else if (planes[c][i] > planes[b][i]) b = c
      }
      data[i] = a * 6 + b
      data[width * height + i] = Math.round(
        (255 * planes[a][i]) / Math.max(1e-6, planes[a][i] + planes[b][i]),
      )
    }
    return { width, height, data }
  } finally {
    output.close()
  }
}

let hardware: boolean | undefined
self.onmessage = async ({ data: { image, delegate, plan } }) => {
  try {
    if (delegate === 'GPU' && !(hardware ??= hardwareDelegate())) {
      self.postMessage({ error: 'WebGL 预览设备不可用', unsupported: true })
      return
    }
    if (plan) {
      self.postMessage(await detect(image, delegate, plan))
    } else {
      const mask = await separate(image, delegate)
      self.postMessage(mask, { transfer: [mask.data.buffer] })
    }
  } catch (error) {
    // MediaPipe Tasks Vision uses GL for image transfer even with its
    // XNNPACK CPU delegate. Check only after failure, never on each image.
    if (delegate === 'CPU') {
      const canvas = new OffscreenCanvas(1, 1)
      const gl = canvas.getContext('webgl2') || canvas.getContext('webgl')
      if (!gl) {
        self.postMessage({ error: 'vision-webgl-unavailable' })
        return
      }
      gl.getExtension('WEBGL_lose_context')?.loseContext()
    }
    self.postMessage({ error: String(error) })
  } finally {
    image.close()
  }
}
