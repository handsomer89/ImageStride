import { Download } from 'lucide-react'
import type { Preset } from '../../core/model'
import { lightingNeeds } from '../../engine/lighting/settings'
import { bodyKeys, portraitKeys, type Body } from '../../engine/portrait/types'
import { desktop } from '../../platform/desktop'
import type { ModelId } from '../../platform/modelTypes'
import { busy, installed, method } from '../../platform/models'
import { useModels, type OpenModels } from '../models/ModelCenter'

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
  if (p.semantic?.length || p.detail?.regions) needs.add('segment')
  if (p.guard?.enabled) needs.add(p.guard.quality === 'matte' ? 'matte' : 'segment')
  if (p.background) needs.add(p.background.quality === 'matte' ? 'matte' : 'segment')
  if (p.lens?.enabled || lights?.depth) needs.add(method('depth') === 'depth' ? 'depth' : 'depth-full')
  if (p.lens?.protect || lights?.matte) needs.add(method('cutout') === 'semantic' ? 'segment' : 'matte')
  if (p.detail && p.detail.model !== 'bicubic') needs.add(p.detail.model ?? 'detail')
  if (p.develop?.neural) needs.add(p.develop.model ?? 'denoise')
  return Array.from(needs)
}

export function RequiredModels({ preset, open }: { preset: Preset; open?: OpenModels }) {
  const library = useModels()
  const needed = modelRequirements(preset).filter((id) => !installed(id))
  if (!needed.length) return null
  if (!desktop) return <p className="lb-dependency">模型步骤需使用桌面版</p>
  if (!library.loaded) return null
  const names = needed.map((id) => library.catalog.find((m) => m.id === id)?.name ?? id).join('、')
  if (!open) return <p className="lb-dependency">尚未安装 {names}</p>
  return (
    <button
      className="lb-dependency"
      onClick={() => open(needed)}
      title={'新照片可能需要 ' + names + '，缺少模型时会跳过相应步骤。'}
    >
      <Download size={12} />
      {needed.every(busy) ? '模型准备中' : '补装 ' + needed.length + ' 款模型'} · 缺失步骤将跳过
    </button>
  )
}
