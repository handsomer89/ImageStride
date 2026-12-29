import { locale, tr } from '../i18n/index'
import { createRoot } from 'react-dom/client'
import { LoaderCircle } from 'lucide-react'
import { Studio } from './Studio'
import { loadLibrary, seedPresets } from '../platform/storage'
import { desktop } from '../platform/desktop'
import { setHardware, samples } from '../engine/render'
import type { Library } from '../core/model'

async function main() {
  document.documentElement.lang = locale()
  if (desktop?.platform) document.documentElement.dataset.platform = desktop.platform
  const root = createRoot(document.getElementById('root')!)
  root.render(
    <div className="loading">
      <LoaderCircle />
      ImageStride
    </div>,
  )
  let initial: Library | undefined,
    persistent = true
  try {
    // Verify the catalog here. Decode artwork only as previews or exports
    // need it, so one unreadable raster cannot block unrelated projects.
    initial = await loadLibrary()
  } catch {
    if (desktop) throw new Error('无法读取本地项目。已停止写入，以保留现有数据。')
    persistent = false
  }
  setHardware(localStorage.getItem('compute') !== 'cpu')
  if (!initial) {
    if (desktop) throw Error('无法读取本地项目。已停止写入，以保留现有数据。')
    const photos = await samples()
    initial = {
      projects: [{ id: 'demo', name: '夏日原野', photos, current: photos[2].id }],
      active: 'demo',
      presets: [],
    }
  }
  root.render(<Studio initial={seedPresets(initial)} persistent={persistent} />)
}
if (desktop?.diagnosticEvent) {
  // The browser's message, URL, stack and rejection value may contain private data.
  window.addEventListener('error', () => desktop?.diagnosticEvent?.('renderer.error'))
  window.addEventListener('unhandledrejection', () => desktop?.diagnosticEvent?.('renderer.rejection'))
}
main().catch((e) => {
  desktop?.diagnosticEvent?.('app.failed')
  document.getElementById('root')!.textContent = tr('无法加载本地工作区。') + tr(e.message)
})
