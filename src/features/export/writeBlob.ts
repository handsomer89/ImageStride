import type { DesktopBridge } from '../../platform/desktop.ts'

const block = 4 * 1024 * 1024

export async function* slices(blob: Blob, signal: AbortSignal) {
  signal.throwIfAborted()
  let next = blob.slice(0, block).arrayBuffer()
  for (let i = 0; i < blob.size; i += block) {
    signal.throwIfAborted()
    const bytes = new Uint8Array(await next)
    signal.throwIfAborted()
    const final = i + bytes.length === blob.size
    if (!final) {
      // Overlap just one Blob read with the current write. IPC and file
      // publication stay serial. The consumer can stop before the next yield.
      next = blob.slice(i + block, i + 2 * block).arrayBuffer()
      void next.catch(() => {})
    }
    yield { bytes, final }
  }
}

export async function writeBlob(
  host: Pick<DesktopBridge, 'writePart' | 'writeExport'>,
  folder: string,
  name: string,
  blob: Blob,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  if (!host.writePart || blob.size <= block * 2) {
    const bytes = new Uint8Array(await blob.arrayBuffer())
    signal.throwIfAborted()
    return host.writeExport(folder, name, bytes)
  }
  const id = await host.writePart({ op: 'open', folder, name, size: blob.size })
  try {
    for await (const { bytes } of slices(blob, signal)) await host.writePart({ op: 'append', id, bytes })
    signal.throwIfAborted()
    // Once publication starts, count a committed file even if the user just cancelled.
    return await host.writePart({ op: 'finish', id })
  } catch (error) {
    await host.writePart({ op: 'abort', id }).catch(() => {})
    throw error
  }
}
