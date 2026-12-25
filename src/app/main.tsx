import { createRoot } from 'react-dom/client'
import { LoaderCircle } from 'lucide-react'
import { Studio } from './Studio'
import { loadLibrary } from '../platform/storage'
import { desktop } from '../platform/desktop'
import { prepareLayers } from '../engine/layers'
import { setHardware, samples } from '../engine/render'
import type { Library } from '../core/model'

async function main() {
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
    initial = await loadLibrary()
    if (initial)
      for (const p of initial.projects)
        for (const photo of p.photos) if (photo.edit.layers?.length) await prepareLayers(photo.edit.layers)
  } catch {
    if (desktop) throw new Error('无法读取本地项目。已停止写入，以保留现有数据。')
    persistent = false
  }
  setHardware(localStorage.getItem('compute') !== 'cpu')
  if (!initial) {
    const photos = await samples()
    initial = {
      projects: [{ id: 'demo', name: '夏日原野', photos, current: photos[2].id }],
      active: 'demo',
      presets: [],
    }
  }
  root.render(<Studio initial={initial} persistent={persistent} />)
}
main().catch((e) => {
  document.getElementById('root')!.textContent = '无法加载本地工作区。' + e.message
})
