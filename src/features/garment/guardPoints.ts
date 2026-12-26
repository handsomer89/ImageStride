import type { ObjectPoint } from '../../engine/masks/objectSelection.ts'

export const maxGuardPoints = 24
export type GuardPoints = {
  previous: ObjectPoint[][]
  current: ObjectPoint[]
  future: ObjectPoint[][]
}
export const noGuardPoints: GuardPoints = { previous: [], current: [], future: [] }
export function guardPoints(
  history: GuardPoints,
  action: ObjectPoint | 'undo' | 'redo' | 'reset',
): GuardPoints {
  const { previous, current, future } = history
  if (action === 'undo') {
    if (!previous.length) return history
    return {
      previous: previous.slice(0, -1),
      current: previous[previous.length - 1],
      future: [current, ...future],
    }
  }
  if (action === 'redo') {
    if (!future.length) return history
    return { previous: [...previous, current], current: future[0], future: future.slice(1) }
  }
  if (action === 'reset') {
    if (!current.length) return history
  } else if (
    current.length >= maxGuardPoints ||
    (!action.positive && !current.length) ||
    !(action.x >= 0 && action.x <= 1 && action.y >= 0 && action.y <= 1)
  )
    return history
  return {
    previous: [...previous.slice(-31), current],
    current: action === 'reset' ? [] : [...current, action],
    future: [],
  }
}

// Aborting one running native inference retires its encoder and image cache.
// Only abort when leaving this photo/dialog. While it is open, replace queued
// hints and let the active encoder finish. Never display a stale prediction.
export type GuardPrediction<T> = { points: ObjectPoint[]; protection?: T; error?: string }
export function guardQueue<T>(
  detect: (points: ObjectPoint[], signal: AbortSignal) => Promise<T>,
  publish: (result: GuardPrediction<T>) => void,
) {
  const request = new AbortController()
  let latest: ObjectPoint[] | undefined
  let running = false
  async function run() {
    if (running || !latest || request.signal.aborted) return
    const points = latest
    running = true
    let output: GuardPrediction<T>
    try {
      output = { points, protection: await detect(points, request.signal) }
    } catch (error) {
      output = { points, error: error instanceof Error ? error.message : '物件识别失败，可撤销或重选。' }
    }
    running = false
    if (request.signal.aborted) return
    if (points === latest) {
      latest = undefined
      publish(output)
    } else if (latest) void run()
  }
  return {
    update(points?: ObjectPoint[]) {
      latest = points?.length ? points : undefined
      void run()
    },
    close() {
      latest = undefined
      request.abort()
    },
  }
}
