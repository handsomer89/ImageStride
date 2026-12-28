export const outputSrgbIcc: Uint8Array<ArrayBuffer>
export function tiffHeader(width: number, height: number): Uint8Array<ArrayBuffer>
export function inspectOwnTiff(bytes: Uint8Array): { width: number; height: number; offset: number } | undefined
