import { tr } from '../../i18n/index'
import { sameEdit } from '../../core/equality'
import { skinFailure, skinNotice, type SkinFailure } from './naturalSkin'
import { useState, useEffect, useCallback, type ComponentProps } from 'react'
import { Slider } from '../editor/Adjust'
import {
  keepLandmarks,
  initialRepair,
  pendingProtection,
  suggestedRepair,
} from '../../engine/portrait/subjects'
import { changePortrait } from '../../engine/portrait/settings'
import type { Landmarks } from '../../engine/portrait/types'
import {
  hasActiveTone,
  naturalMethods,
  naturalResult,
  resetTone,
  switchTone,
  toneFor,
} from '../../engine/portrait/toneMode'
import { complexionDefaults, type ComplexionSettings } from '../../engine/portrait/complexion'
import { Box, Columns2, ScanLine, Sparkles, RotateCcw } from 'lucide-react'
import { currentPlan, installed, method, preferred } from '../../platform/models'
import { ModelNeeded, useModels, type OpenModels } from '../models/ModelCenter'
import {
  detectMissingFaces,
  redetect,
  selectRepair,
  prepareComplexion,
  landmarksFor,
  type Generate,
  type Progress,
} from '../../engine/portrait/learned'
import { repairFor, setRepair, clearRepair, type RepairMode } from '../../engine/portrait/repair'
import PortraitPanel from './PortraitPanel'
import './tools.css'

export const modeNames = { classic: '经典', neural: 'AI 祛瑕', hybrid: '混合' }
type Props = Omit<ComponentProps<typeof PortraitPanel>, 'plan'> & {
  open: OpenModels
  generate: Generate
  compare: boolean
  onCompare: (active: boolean) => void
  compareTone: boolean
  onCompareTone: (active: boolean) => void
  onMatch: (who: number | null) => void
}

export default function PortraitWorkspace({
  open,
  generate,
  compare,
  onCompare,
  compareTone,
  onCompareTone,
  ...props
}: Props) {
  const lib = useModels()
  const { base, original, gpu, onChange } = props
  const saved = base.portrait?.landmarks
  const repair = base.repair
  const [pending, setPending] = useState<{ points?: Landmarks; values: Record<string, boolean> }>({
    values: {},
  })
  const [{ who, points }, setSubject] = useState<{ who: number | null; points?: Landmarks }>({ who: null })
  const subject = useCallback((who: number | null, points: Landmarks) => {
    setSubject({ who, points })
  }, [])
  const [notice, warn] = useState<string | {
    who: number | null
    portrait: typeof base.portrait
    skipped: SkinFailure[]
  }>('')
  const message = typeof notice === 'string' ? tr(notice)
    : notice.who === who && notice.portrait === base.portrait ? skinNotice(notice.skipped) : ''
  const setting = repairFor(repair, who)
  const skin = props.edit.complexion
  const tone = toneFor(skin, who)
  const canCompareTone = tone.neural && tone.settings.strength > 0 && hasActiveTone(props.edit, who)
  const known = saved ?? points
  const missingTone = !!(skin && known && known.faces.length > skin.patches.length)
  const canTone = installed('smooth') && !!(installed('face') || known?.faces.length)
  const canRepair = installed('abpn') && !!(installed('face') || known?.faces.length)
  // New, untouched faces start with the user's chosen method. Never change
  // an older recipe just because more models have been installed since.
  const suggested = suggestedRepair(base, who, method('repair'), canRepair)
  const protection = pendingProtection(
    pending.values,
    pending.points,
    known,
    original.width / original.height,
  )
  const protect = suggested ? (protection[String(who)] ?? setting.protect) : setting.protect
  const visibleMode = suggested ?? setting.mode
  const explicitBase = known ? { ...base, portrait: keepLandmarks(base, known) } : base
  // Changes to the active subject must not leave a comparison behind with
  // no corresponding control in view.
  useEffect(() => {
    if (compareTone && !canCompareTone) onCompareTone(false)
    if (compare && (who === -1 || setting.mode === 'classic')) onCompare(false)
  }, [who, compareTone, compare, canCompareTone, setting.mode, onCompare, onCompareTone])

  async function createTone(edit: typeof base, report: Progress, fillOnly = false) {
    const prev = edit.complexion
    const landmarks = await landmarksFor(original, edit, gpu)
    const settings = { strength: prev?.strength ?? 0, texture: prev?.texture ?? complexionDefaults.texture }
    const result = await prepareComplexion(original, landmarks, settings, gpu, report, prev, who ?? undefined)
    if (fillOnly && result.patches.length === prev?.patches.length)
      throw Error('剩余人脸较小或不够清晰，已保留原来的匀肤')
    const complexion = fillOnly ? result : switchTone(result, who, 'neural', toneFor(prev, who).settings)
    return { ...edit, complexion, portrait: keepLandmarks(edit, landmarks) }
  }
  function selectTone(neural: boolean) {
    warn('')
    if (!neural) {
      if (compareTone) onCompareTone(false)
      if (tone.neural || !tone.explicit || (who !== null && !skin?.people?.[who]))
        onChange({ ...explicitBase, complexion: switchTone(base.complexion, who, 'classic') }, '经典匀肤')
      return
    }
    if (tone.computed && !(canTone && who === null && missingTone && !tone.neural)) {
      if (!tone.neural || !tone.explicit || (who !== null && !skin?.people?.[who]))
        onChange({ ...base, complexion: switchTone(base.complexion, who, 'neural') }, 'AI 匀肤')
      return
    }
    if (!canTone) {
      open(['face', 'smooth'])
      return
    }
    void generate('AI 匀肤', (report) => createTone(explicitBase, report))
  }
  function adjustTone(k: keyof ComplexionSettings, n: number, done: boolean) {
    if (!skin) return
    const settings = { ...tone.settings, [k]: n }
    onChange({ ...base, complexion: switchTone(skin, who, 'neural', settings) }, done ? 'AI 匀肤' : undefined)
  }
  function clearTone() {
    if (!skin) return
    if (compareTone) onCompareTone(false)
    onChange({ ...base, complexion: resetTone(skin, who) }, who === null ? '重置 AI 匀肤' : '还原单人匀肤')
  }
  function natural(edit: typeof base) {
    warn('')
    const { mode, neural } = naturalMethods(base, who, {
      repair: method('repair'),
      tone: method('tone'),
      canTone,
      canRepair,
    })
    // Natural skin uses the selected models only when available. Build all
    // layers before committing so one Undo restores the entire prior edit.
    if (mode === 'classic' && repair && setting.mode !== 'classic')
      edit = { ...edit, repair: setRepair(repair, who, { mode, protect }, false) }
    if (!neural && tone.neural) edit = { ...edit, complexion: switchTone(edit.complexion, who, 'classic') }
    if (mode === 'classic' && !neural) {
      onChange(naturalResult(base, edit, who), '自然美肤')
      return
    }
    void generate('自然美肤', async (report) => {
      let result = edit
      const skipped: SkinFailure[] = []
      if (mode !== 'classic') {
        try {
          result = await selectRepair(original, result, { mode, protect }, gpu, report, who)
        } catch (error) {
          skipped.push(skinFailure('AI 祛瑕', error))
        }
      }
      if (neural) {
        try {
          result = await createTone(result, report)
        } catch (error) {
          skipped.push(skinFailure('AI 匀肤', error))
        }
      }
      const next = naturalResult(base, result, who)
      if (skipped.length) {
        // Check cancellation after the last model call. Show the warning only
        // for this subject and committed portrait, including a no-op retry.
        report('自然美肤')
        warn({ who, portrait: sameEdit(base, next) ? base.portrait : next.portrait, skipped })
      }
      return next
    })
  }
  function panelChange(edit: typeof base, title?: string) {
    if (suggested && (title === '祛痘' || title === '祛斑') && edit.portrait) {
      const local = who === null ? edit.portrait.values : edit.portrait.people[who]
      if (local?.acne || local?.spots) {
        void generate(title, async (report) => {
          try {
            return await selectRepair(original, edit, { mode: suggested, protect }, gpu, report, who)
          } catch (error) {
            if (error instanceof Error && error.message === '已取消') throw error
            warn(tr('此处无法使用首选模型，已保留滑杆值并采用经典祛瑕。'))
            return edit
          }
        })
        return
      }
    }
    if (title === '自然美肤') {
      natural(edit)
      return
    }
    let next = edit
    if (title?.startsWith('重置人物 ')) {
      if (compare) onCompare(false)
      if (compareTone) onCompareTone(false)
      const values = { ...protection }
      delete values[String(who)]
      setPending({ points: known, values })
      warn('')
    }
    if (title === '重置祛除瑕疵') {
      next = { ...next, repair: clearRepair(base.repair, who) }
      if (compare) onCompare(false)
    }
    if (title === '重置皮肤调整' && skin) {
      next = { ...next, complexion: resetTone(skin, who) }
      if (compareTone) onCompareTone(false)
    }
    if (!next.portrait && saved && (next.complexion || next.repair))
      next = { ...next, portrait: { landmarks: saved, values: {}, people: {}, bodies: {}, manual: [] } }
    onChange(next, title)
  }
  const needTone = !canTone && !tone.computed
  const skinTool =
    who === -1 || needTone ? null : (
      <div className="tone-tool">
        <div className="repair-modes" role="group" aria-label={tr('匀肤方式')}>
          <button
            aria-label={tr('经典匀肤')}
            aria-pressed={!tone.neural}
            onClick={() => selectTone(false)}
            title={tr('保留基础磨皮和肤色调整，关闭当前范围的 AI 匀肤')}
          >
            {tr('经典')}
          </button>
          <button
            aria-pressed={tone.neural}
            onClick={() => selectTone(true)}
            title={tr('在基础调整上校正面部肤色与光影')}
          >
            <Sparkles size={13} /> {tr('AI 匀肤')}
          </button>
        </div>
        {tone.neural && tone.computed && skin ? (
          <>
            <div className="repair-options">
              <button title={tr('重置 AI 匀肤')} aria-label={tr('重置 AI 匀肤')} onClick={clearTone}>
                <RotateCcw size={13} />
                {tr('重置')}
              </button>
              <button
                aria-pressed={compareTone}
                disabled={!canCompareTone}
                aria-label={compareTone ? tr('退出匀肤对比') : tr('匀肤与经典对比')}
                title={tr('左侧沿用经典磨皮与细节匀色，未调时使用当前脸同强度的经典细节匀色。')}
                onClick={() => onCompareTone(!compareTone)}
              >
                <Columns2 size={13} />
                {compareTone ? tr('退出对比') : tr('与经典对比')}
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
                value={tone.settings[k]}
                onDrag={(n) => adjustTone(k, n, false)}
                onCommit={(n) => adjustTone(k, n, true)}
              />
            ))}
            {who === null && missingTone && canTone && (
              <button
                className="mask-scan"
                onClick={() => generate('AI 匀肤', (report) => createTone(base, report, true))}
              >
                {tr('补算其他人脸 · 已处理')} {skin.patches.length} / {known?.faces.length}
              </button>
            )}
          </>
        ) : (
          tone.neural && <small>{tr('当前人脸未计算，请点击 AI 匀肤重试。')}</small>
        )}
      </div>
    )
  const plan = currentPlan()
  const modelSummary = lib.loaded
    ? [
        plan.group ? '合照增强' : plan.face ? '面部' : '',
        plan.pose === 'pose-heavy' ? '精细姿态' : plan.pose ? '轻量姿态' : '',
      ]
        .filter(Boolean)
        .map((name) => tr(name))
        .join(' · ') || '未安装人像模型'
    : '正在检查模型'
  const ready = plan.face || saved?.faces.length
  const hasBody = plan.pose || saved?.bodies.length
  function select(mode: RepairMode) {
    warn('')
    if (mode === 'classic') {
      if (compare) onCompare(false)
      onChange({ ...explicitBase, repair: setRepair(repair, who, { mode, protect }) }, '经典祛瑕')
      return
    }
    if (!canRepair && !repair?.patches.some((p) => who === null || p.face === who)) {
      open(['face', 'abpn'])
      return
    }
    // An explicit choice of classic, without touching either slider, is
    // still a first use of AI repair. Never replace a manually selected zero.
    const blankChoice =
      setting.mode === 'classic' &&
      known &&
      !repair?.patches.some((p) => who === null || p.face === who) &&
      initialRepair({ ...base, repair: undefined }, who)
    const start = blankChoice
      ? {
          ...explicitBase,
          portrait: changePortrait(
            base.portrait,
            known,
            { acne: 75, spots: 75 },
            who === null ? undefined : { face: who },
          ),
        }
      : explicitBase
    void generate('祛瑕方式 · ' + modeNames[mode], (report) =>
      selectRepair(original, start, { mode, protect }, gpu, report, who),
    )
  }
  const tool =
    who === -1 ? null : ready && (installed('abpn') || repair) ? (
      <div className="ai-repair">
        <div className="repair-modes" role="group" aria-label={tr('祛瑕方式')}>
          {(Object.keys(modeNames) as RepairMode[]).map((m) => (
            <button
              key={m}
              aria-pressed={visibleMode === m}
              title={m === 'classic' ? tr('用「祛痘」和「祛斑」滑杆调节修补力度') : undefined}
              onClick={() => select(m)}
            >
              {tr(modeNames[m])}
            </button>
          ))}
        </div>
        {visibleMode !== 'classic' && (
          <div className="repair-options">
            <label title={tr('在模型修补区域保留局部特别深的色点，仍建议放大复核')}>
              <input
                type="checkbox"
                checked={protect}
                onChange={(e) => {
                  if (suggested)
                    setPending({ points: known, values: { ...protection, [String(who)]: e.target.checked } })
                  else if (repair)
                    onChange(
                      { ...base, repair: setRepair(repair, who, { ...setting, protect: e.target.checked }) },
                      '保留深色痣',
                    )
                }}
              />
              {tr('保留深色痣')}
            </label>
            {!suggested && repair?.patches.some((p) => who === null || p.face === who) && (
              <button aria-pressed={compare} onClick={() => onCompare(!compare)}>
                <Columns2 size={13} />
                {compare ? tr('退出对比') : tr('与经典对比')}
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
            <small>{tr('部分人脸使用经典修补。点击当前祛瑕方式可重新尝试。')}</small>
          ) : (
            repair.patches.filter((p) => who === null || who === p.face).every((p) => !p.count) && (
              <small>{tr('模型未找到可修补区域，可改用经典算法。')}</small>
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
        {!hasBody && (
          <ModelNeeded ids={preferred('pose').selected.requires} title="启用全身美型" open={open} />
        )}
        <div>
          <button aria-haspopup="dialog" aria-description={tr(modelSummary)} onClick={() => open([], 'faces')}>
            <Box size={14} />
            {tr('算法·模型选择')}
          </button>
          {saved && ((plan.face && saved.faces.length > 0) || plan.pose) && (
            <button
              title={plan.group ? tr('重试合照增强') : undefined}
              onClick={() => generate('重新识别', () => redetect(original, base, gpu))}
            >
              <ScanLine size={13} />
              {tr('重新识别')}
            </button>
          )}
        </div>
      </div>
      {message && (
        <p role="status" className="pt-notice">
          {message}
        </p>
      )}
      {lib.loaded && (
        <PortraitPanel
          {...props}
          plan={plan}
          onLocateFaces={
            saved && !saved.faces.length && plan.face
              ? () => void generate('补识别人脸', () => detectMissingFaces(original, base, gpu))
              : undefined
          }
          onSubject={subject}
          onChange={panelChange}
          blemishTool={tool}
          skinTool={skinTool}
          toneInstall={
            needTone && <ModelNeeded ids={['face', 'smooth']} title="安装 AI 匀肤" small open={open} />
          }
          smoothing={method('texture')}
        />
      )}
    </>
  )
}
