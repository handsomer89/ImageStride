export function displayTable(): Float32Array
export function rawReader(data: Uint16Array, scale: number,
  gains?: { red: number; green: number; blue: number; softGain: number }
): (src: number, dst: Float32Array, i: number) => void
