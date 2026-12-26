import { useState, type ComponentProps } from 'react'
import { Slider } from '../editor/Adjust'
import { keepLandmarks } from '../../engine/portrait/subjects'
import {
  complexionDefaults,
  updateComplexion,
  clearComplexion,
  type ComplexionSettings,
} from '../../engine/portrait/complexion'
import { Box, Columns2, ScanLine, Sparkles, RotateCcw } from 'lucide-react'
import { currentPlan, installed } from '../../platform/models'
import { ModelNeeded, useModels, type OpenModels } from '../models/ModelCenter'
import {
  redetect,
  selectRepair,
  prepareComplexion,
  landmarksFor,
  type Generate,
} from '../../engine/portrait/learned'
import { repairFor, setRepair, clearRepair, type RepairMode } from '../../engine/portrait/repair'
import PortraitPanel from './PortraitPanel'
import './tools.css'

export const modeNames = { classic: '经典', neural: 'AI 祛瑕', hybrid: '混合' }
type Props = ComponentProps<typeof PortraitPanel> & {
  open: OpenModels
  generate: Generate
  compare: boolean
  onCompare: (active: boolean) => void
}

export default function PortraitWorkspace({ open, generate, compare, onCompare, ...props }: Props) {
  const lib = useModels()
  const { base, original, gpu, onChange } = props
  const saved = base.portrait?.landmarks
  const repair = base.repair
  const [protection, setProtection] = useState<Record<string, boolean>>({})
  const [who, subject] = useState<number | null>(null)
  const setting = repairFor(repair, who)
  const protect = repair ? setting.protect : (protection[String(who)] ?? true)
  const skin = props.edit.complexion
  const tone = skin && (who === null ? skin : (skin.people?.[who] ?? skin))
  const toneReady = skin && (who === null ? !!skin.patches.length : skin.patches.some((p) => p.face === who))
  const missingTone = skin && saved && saved.faces.length > skin.patches.length
  async function createTone(fillOnly = false) {
    await generate('AI 匀肤', async (report) => {
      const points = await landmarksFor(original, base, gpu)
      const settings = skin
        ? { strength: skin.strength, texture: skin.texture }
        : who === null
          ? complexionDefaults
          : { strength: 0, texture: 40 }
      const result = await prepareComplexion(original, points, settings, gpu, report, skin, who ?? undefined)
      if (fillOnly && result.patches.length === skin?.patches.length)
        throw Error('剩余人脸较小或不够清晰，已保留原来的匀肤')
      const complexion = fillOnly ? result : updateComplexion(result, complexionDefaults, who)
      return { ...base, complexion, portrait: keepLandmarks(base, points) }
    })
  }
  function adjustTone(k: keyof ComplexionSettings, n: number, done: boolean) {
    if (!skin || !tone) return
    const next = { strength: tone.strength, texture: tone.texture, [k]: n }
    onChange({ ...base, complexion: updateComplexion(skin, next, who) }, done ? 'AI 匀肤' : undefined)
  }
  function resetTone() {
    if (!skin) return
    onChange(
      { ...base, complexion: clearComplexion(skin, who) },
      who === null ? '重置 AI 匀肤' : '还原单人匀肤',
    )
  }
  function panelChange(edit: typeof base, title?: string) {
    let next = edit
    if (title === '重置祛除瑕疵' || title === '还原为所有人') {
      next = { ...next, repair: clearRepair(base.repair, who) }
      if (compare) onCompare(false)
    }
    if ((title === '还原为所有人' || title === '重置皮肤调整') && skin) {
      next = { ...next, complexion: clearComplexion(skin, who) }
    }
    if (!next.portrait && saved && (next.complexion || next.repair))
      next = { ...next, portrait: { landmarks: saved, values: {}, people: {}, bodies: {}, manual: [] } }
    onChange(next, title)
  }
  const skinTool =
    who === -1 ? null : tone && skin && toneReady ? (
      <div className="tone-tool">
        <div>
          <span>AI 匀肤</span>
          <button title="重置 AI 匀肤" onClick={resetTone}>
            <RotateCcw size={13} />
          </button>
        </div>
        {(
          [
            ['strength', '匀肤强度'],
            ['texture', '肌理保留'],
          ] as const
        ).map(([k, name]) => (
          <Slider
            key={k}
            name={name}
            value={tone[k]}
            onDrag={(n) => adjustTone(k, n, false)}
            onCommit={(n) => adjustTone(k, n, true)}
          />
        ))}
        {who === null && missingTone && (
          <button className="mask-scan" onClick={() => createTone(true)}>
            补算其他人脸 · 已处理 {skin.patches.length} / {saved?.faces.length}
          </button>
        )}
      </div>
    ) : installed('smooth') && (installed('face') || saved?.faces.length) ? (
      <button className="mask-scan" onClick={() => createTone()}>
        <Sparkles size={14} />
        AI 匀肤
      </button>
    ) : (
      <ModelNeeded ids={['face', 'smooth']} title="安装 AI 匀肤" small open={open} />
    )
  const plan = currentPlan()
  const key = JSON.stringify(plan)
  const ready = plan.face || saved?.faces.length
  const hasBody = plan.pose || saved?.bodies.length
  function select(mode: RepairMode) {
    if (mode === 'classic') onCompare(false)
    if (mode === 'classic') {
      if (repair) onChange({ ...base, repair: setRepair(repair, who, { mode, protect }) }, '经典祛瑕')
      return
    }
    void generate('祛瑕方式 · ' + modeNames[mode], (report) =>
      selectRepair(original, base, { mode, protect }, gpu, report, who),
    )
  }
  const tool =
    who === -1 ? null : ready && (installed('abpn') || repair) ? (
      <div className="ai-repair">
        <div className="repair-modes" role="group" aria-label="祛瑕方式">
          {(Object.keys(modeNames) as RepairMode[]).map((m) => (
            <button key={m} aria-pressed={setting.mode === m} onClick={() => select(m)}>
              {modeNames[m]}
            </button>
          ))}
        </div>
        {(setting.mode !== 'classic' || !repair) && (
          <div className="repair-options">
            <label title="在模型修补区域保留局部特别深的色点，仍建议放大复核">
              <input
                type="checkbox"
                checked={protect}
                onChange={(e) => {
                  setProtection({ ...protection, [String(who)]: e.target.checked })
                  if (repair)
                    onChange(
                      { ...base, repair: setRepair(repair, who, { ...setting, protect: e.target.checked }) },
                      '保留深色痣',
                    )
                }}
              />
              保留深色痣
            </label>
            {repair && (
              <button aria-pressed={compare} onClick={() => onCompare(!compare)}>
                <Columns2 size={13} />
                {compare ? '退出对比' : '与经典对比'}
              </button>
            )}
          </div>
        )}
        {repair &&
          setting.mode !== 'classic' &&
          ((
            who === null
              ? repair.patches.length < (saved?.faces.length ?? 0)
              : !repair.patches.some((p) => p.face === who)
          ) ? (
            <small>部分人脸使用经典修补。点击当前祛瑕方式可重新尝试。</small>
          ) : (
            repair.patches.filter((p) => who === null || who === p.face).every((p) => !p.count) && (
              <small>模型未找到可修补区域，可改用经典算法。</small>
            )
          ))}
      </div>
    ) : (
      <ModelNeeded ids={['face', 'abpn']} title="安装 AI 祛瑕" open={open} small />
    )
  return (
    <>
      <div className="portrait-models">
        {!ready && <ModelNeeded ids={['face']} title="启用人脸和五官调整" open={open} />}
        {!hasBody && <ModelNeeded ids={['pose-lite']} title="启用全身美型" open={open} />}
        <div>
          <button title="管理本地模型，切换姿态精度与合照识别" onClick={() => open()}>
            <Box size={14} />
            {lib.loaded
              ? [
                  plan.group ? '合照增强' : plan.face ? '面部' : '',
                  plan.pose === 'pose-heavy' ? '精细姿态' : plan.pose ? '轻量姿态' : '',
                ]
                  .filter(Boolean)
                  .join(' · ') || '模型中心'
              : '正在检查模型'}
          </button>
          {saved && (plan.face || plan.pose) && (
            <button onClick={() => generate('重新识别', () => redetect(original, base, gpu))}>
              <ScanLine size={13} />
              重新识别
            </button>
          )}
        </div>
      </div>
      {lib.loaded && (
        <PortraitPanel
          {...props}
          key={key}
          onSubject={subject}
          onChange={panelChange}
          blemishTool={tool}
          skinTool={skinTool}
        />
      )}
    </>
  )
}
