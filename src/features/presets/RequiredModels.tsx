import { labelList } from './display'
import { tr } from '../../i18n/index'
import { Download } from 'lucide-react'
import type { Preset } from '../../core/model'
import { lightingNeeds } from '../../engine/lighting/settings'
import { bodyKeys, portraitKeys, type Body } from '../../engine/portrait/types'
import { desktop } from '../../platform/desktop'
import type { ModelId } from '../../platform/modelTypes'
import { busy, installed, method } from '../../platform/models'
import { useModels, type OpenModels } from '../models/ModelCenter'
import { hasGarment } from '../../engine/garment/settings'
import { guardMethod } from '../../engine/guard/automatic'
import { cutoutModel, isMatteQuality, replayCutout } from '../../engine/masks/cutout'
import { missingModelNotes } from './modelNotes'

export function modelRequirements(p: Preset) {
  const needs = new Set<ModelId>()
  const lights = p.lighting && lightingNeeds(p.lighting)
  const body = (k: string) => bodyKeys.includes(k as keyof Body)
  const pose = p.portrait ? portraitKeys.filter((k) => p.portrait?.[k]) : []
  if (pose.some((k) => !body(k)) || lights?.faces || p.complexion?.strength) needs.add('face')
  if (pose.some(body)) needs.add(method('pose') === 'lite' ? 'pose-lite' : 'pose-heavy')
  if (p.repair && p.repair.mode !== 'classic' && (p.portrait?.acne || p.portrait?.spots)) {
    needs.add('face')
    needs.add('abpn')
  }
  if (p.complexion?.strength) needs.add('smooth')
  if (p.semantic?.length || p.detail?.regions || hasGarment(p.garment)) needs.add('segment')
  if (p.guard?.enabled && p.guard.strength) {
    const quality = replayCutout(p.guard.quality, installed)
    const precise = installed(quality === 'semantic' ? 'matte' : quality)
    needs.add(cutoutModel(guardMethod(quality, precise, installed('segment'))))
  }
  if (p.background) needs.add(cutoutModel(replayCutout(p.background.quality, installed)))
  if (p.lens?.enabled || lights?.depth) needs.add(method('depth') === 'depth' ? 'depth' : 'depth-full')
  if (p.lens?.protect || lights?.matte) {
    const quality = method('cutout')
    needs.add(isMatteQuality(quality) ? cutoutModel(quality) : 'matte')
  }
  if (p.detail && p.detail.model !== 'bicubic') needs.add(p.detail.model ?? 'detail')
  if (p.develop?.neural) needs.add(p.develop.model ?? 'denoise')
  return Array.from(needs)
}

export function RequiredModels({ preset, open }: { preset: Preset; open?: OpenModels }) {
  const library = useModels()
  const needed = modelRequirements(preset).filter((id) => !installed(id))
  if (!needed.length) return null
  if (!desktop) return <p className="lb-dependency">{tr('模型步骤需使用桌面版')}</p>
  if (!library.loaded) return null
  const names = labelList(needed.map((id) => library.catalog.find((m) => m.id === id)?.name ?? id))
  const note = missingModelNotes(preset, needed)
  if (!open)
    return (
      <p className="lb-dependency">
        {tr('尚未安装 {0}。{1}', names, note.details)}
      </p>
    )
  return (
    <button
      className="lb-dependency"
      onClick={() => open(needed)}
      title={tr('新照片可能需要 {0}。{1}', names, note.details)}
    >
      <Download size={12} />
      <span>
        {needed.every(busy) ? tr('模型准备中') : tr('补装 {0} 款模型', needed.length)} · {note.short}
      </span>
    </button>
  )
}
