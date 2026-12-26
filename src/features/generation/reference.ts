export type Reference = { name: string; image: HTMLCanvasElement }

type Options = {
  canvas: (width: number, height: number) => HTMLCanvasElement
  accept: (reference: Reference) => void
  loading: (value: boolean) => void
  warn: (message: string) => void
  decode?: (file: File) => Promise<ImageBitmap>
}

// The dialog owns the request, not the picker. It can invalidate the pending
// bitmap before a mode switch, even if React reuses the same input element.
export function createReferenceReader({
  canvas,
  accept,
  loading,
  warn,
  decode = (file) => createImageBitmap(file),
}: Options) {
  let active: { timer: ReturnType<typeof setTimeout> } | undefined
  function cancel() {
    if (!active) return
    clearTimeout(active.timer)
    active = undefined
    loading(false)
  }
  async function load(file: File) {
    if (active) clearTimeout(active.timer)
    const job = {
      timer: setTimeout(() => {
        if (active !== job) return
        cancel()
        warn('读取参考图超时，请重试或换用尺寸较小的照片。')
      }, 30000),
    }
    active = job
    warn('')
    loading(true)
    try {
      if (
        !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) ||
        !file.size ||
        file.size > 32 * 1024 * 1024
      )
        throw Error('请选择不超过 32 MiB 的 JPG、PNG 或 WebP 参考图。')
      const bitmap = await decode(file).catch(() => {
        throw Error('无法解码参考图，请检查文件是否完整。')
      })
      try {
        if (active !== job) return
        const scale = Math.min(1, 1200 / Math.max(bitmap.width, bitmap.height))
        if (Math.min(bitmap.width, bitmap.height) * scale < 110) throw Error('参考图过窄或分辨率过低')
        const image = canvas(bitmap.width * scale, bitmap.height * scale)
        const context = image.getContext('2d')
        if (!context) throw Error('无法创建参考图画布')
        context.imageSmoothingQuality = 'high'
        context.drawImage(bitmap, 0, 0, image.width, image.height)
        accept({ name: file.name, image })
      } finally {
        // createImageBitmap cannot be aborted. Release even a stale result.
        bitmap.close()
      }
    } catch (e) {
      if (active === job) warn(e instanceof Error ? e.message : '无法读取参考图')
    } finally {
      if (active === job) cancel()
    }
  }
  return {
    load,
    cancel,
    get busy() {
      return !!active
    },
  }
}
