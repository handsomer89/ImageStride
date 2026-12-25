import { FaceLandmarker, PoseLandmarker, FilesetResolver } from '@mediapipe/tasks-vision'
import type { Point, Landmarks } from './types'

const root = 'stride://editor/vision/'
let face: FaceLandmarker | undefined
let pose: PoseLandmarker | undefined
const round = (n: number) => Math.round(n * 100000) / 100000
async function options(name: string, delegate: 'GPU' | 'CPU') {
  const response = await fetch(root + name + '.task')
  if (!response.ok) throw Error('无法加载本地模型 ' + name)
  return { modelAssetBuffer: new Uint8Array(await response.arrayBuffer()), delegate }
}

async function detect(image: ImageBitmap, delegate: 'GPU' | 'CPU'): Promise<Landmarks> {
  const wasm = await FilesetResolver.forVisionTasks(root.slice(0, -1))
  // The two WASM loaders share a factory. Initialise sequentially, once per worker.
  face ??= await FaceLandmarker.createFromOptions(wasm, {
    baseOptions: await options('face_landmarker', delegate),
    numFaces: 6,
    minFaceDetectionConfidence: 0.4,
    minFacePresenceConfidence: 0.45,
  })
  pose ??= await PoseLandmarker.createFromOptions(wasm, {
    baseOptions: await options('pose_landmarker_lite', delegate),
    numPoses: 4,
    minPoseDetectionConfidence: 0.42,
    minPosePresenceConfidence: 0.5,
  })
  const faces: Point[][] = face
    .detect(image)
    .faceLandmarks.map((f) => f.map((p) => ({ x: round(p.x), y: round(p.y) })))
  const bodies = pose
    .detect(image)
    .landmarks.filter((b) =>
      [11, 12].every(
        (i) => b[i].visibility >= 0.6 && b[i].x >= 0 && b[i].x <= 1 && b[i].y >= 0 && b[i].y <= 1,
      ),
    )
    .map((b) => b.map((p) => ({ x: round(p.x), y: round(p.y), visibility: round(p.visibility) })))
  // A full-length portrait can have a face smaller than the detector input stride.
  // Retry the head region around the pose nose, projecting results back onto the original.
  const { width: w, height: h } = image
  const distance = (a: Point, b: Point) => Math.hypot((a.x - b.x) * w, (a.y - b.y) * h)
  for (const b of bodies) {
    const nose = b[0]
    if (
      faces.length >= 6 ||
      nose.visibility < 0.6 ||
      faces.some((f) => distance(f[1], nose) < distance(f[10], f[152]) * 0.65)
    )
      continue
    const size = Math.round(
      Math.min(Math.max(w, h), Math.max(96, distance(b[11], b[12]) * 1.65, distance(b[7], b[8]) * 3)),
    )
    const x = Math.round(nose.x * w - size / 2),
      y = Math.round(nose.y * h - size / 2)
    const crop = await createImageBitmap(image, x, y, size, size)
    try {
      for (const f of face.detect(crop).faceLandmarks) {
        const mapped = f.map((p) => ({ x: round((p.x * size + x) / w), y: round((p.y * size + y) / h) }))
        if (
          distance(mapped[1], nose) > size * 0.22 ||
          faces.some((other) => distance(other[1], mapped[1]) < distance(mapped[10], mapped[152]) * 0.55)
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

self.onmessage = async ({ data: { image, delegate } }) => {
  try {
    self.postMessage(await detect(image, delegate))
  } catch (error) {
    self.postMessage({ error: String(error) })
  } finally {
    image.close()
  }
}
