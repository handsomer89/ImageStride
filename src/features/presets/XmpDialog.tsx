import { useMemo } from 'react'
import { FileDown } from 'lucide-react'
import type { Preset } from '../../core/model'
import { xmpExport } from '../../core/presets/xmpExport'
import { downloadPreset } from '../editor/PresetFiles'
import { Dialog } from './LibraryDialogs'

export default function XmpDialog({
  preset,
  close,
  done,
}: {
  preset: Preset
  close: () => void
  done: (file: string) => void
}) {
  const { packet, error } = useMemo(() => {
    try {
      return { packet: xmpExport(preset) }
    } catch (e) {
      return { error: e instanceof Error ? e.message : '此预设无法转换。' }
    }
  }, [preset])
  return (
    <Dialog title="导出调色 XMP" close={close}>
      <div className="lb-convert">
        <strong>{preset.name}</strong>
        {error && (
          <p role="alert" className="lb-error">
            {error}
          </p>
        )}
        {packet && (
          <>
            <p>导出可转换的调色项。不同软件对白平衡、锐化和色彩的处理会有差异。</p>
            {packet.text ? (
              <section>
                <b>写入 XMP</b>
                <p>{packet.included.join('、')}</p>
              </section>
            ) : (
              <p className="lb-error">这款预设没有可以写入 XMP 的参数。</p>
            )}
            {!!packet.skipped.length && (
              <section>
                <b>保留在原生预设</b>
                <p>{packet.skipped.join('、')}</p>
              </section>
            )}
            <p>要保留完整配方，请用「分享 → 导出预设」保存 ISLOOK 文件。</p>
          </>
        )}
      </div>
      <footer>
        <button onClick={close}>取消</button>
        <button
          className="primary"
          disabled={!packet?.text}
          onClick={() => {
            if (!packet?.text) return
            downloadPreset(packet.text, packet.file)
            done(packet.file)
          }}
        >
          <FileDown size={14} />
          保存 XMP
        </button>
      </footer>
    </Dialog>
  )
}
