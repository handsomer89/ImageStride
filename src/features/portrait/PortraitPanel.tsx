import { ModelButton } from '../models/ModelHint'
import { tr } from '../../i18n/index'
import { toolLabel, toolList } from '../editor/toolLabels'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  Cpu,
  ListFilter,
  Gpu,
  LockKeyhole,
  LockKeyholeOpen,
  RotateCcw,
  ScanLine,
  UserRound,
  UsersRound,
  WandSparkles,
} from 'lucide-react'
import { adjust, activeValues, labels, sameFace, type Edit } from '../../core/model'
import { Slider } from '../editor/Adjust'
import Fold from './PortraitSection'
import { FaceBoxToggle, type FaceControls } from './FaceBoxes'
import { faceMark, orientDetections } from './faceBoxGeometry'
import { analyze, type Analysis } from '../../engine/portrait/detect'
import type { currentPlan } from '../../platform/models'
import { supportedBody, supportedFace } from '../../engine/portrait/shape'
import { faceStyles, faceStylePatch, type FaceStyle } from '../../engine/portrait/facePresets'
import { texturePreservingFrequency } from '../../engine/portrait/frequency'
import { colourCorrections } from '../../engine/portrait/skinFinish/colour'
import { selectedIndex, type SubjectSelection } from '../../engine/portrait/subjects'
import { portraitScope, resetPortraitSubject, skincare } from '../../engine/portrait/scope'
import { subjects, changePortrait, valuesFor } from '../../engine/portrait/settings'
import {
  keyNames,
  pairs,
  skinKeys,
  skinColourKeys,
  neckKeys,
  shapeKeys,
  bodyKeys,
  bodyGroups,
  shapeGroups,
  type PortraitEdit,
  type PortraitKey,
  type PortraitPatch,
  type Landmarks,
} from '../../engine/portrait/types'
import './portrait.css'
import './frequency.css'

type Props = {
  original: HTMLCanvasElement
  edit: Edit
  base: Edit
  gpu: boolean
  plan: ReturnType<typeof currentPlan>
  onLocateFaces?: () => void
  onChange: (edit: Edit, title?: string) => void
  onRepair: () => void
  blemishTool?: ReactNode
  skinTool?: ReactNode
  toneInstall?: ReactNode
  onSubject?: (faceIndex: number | null, points: Landmarks) => void
  onMatch?: (faceIndex: number | null) => void
  faceControls?: FaceControls
  smoothing?: string
}
const empty: Landmarks = { faces: [], bodies: [] }
const repair: PortraitKey[] = ['acne', 'spots', 'textureKeep', 'oilControl', 'darkCircles', 'eyeBags']
const lines: PortraitKey[] = ['foreheadLines', 'browLines', 'eyeLines', 'smileLines', 'lipLines']
const eyes: PortraitKey[] = [
  'eyesLight',
  'browEyeDetail',
  'sclera',
  'irisLight',
  'flashReflection',
  'catchlight',
]
const teeth: PortraitKey[] = ['teeth', 'toothTone', 'toothDetail']
const makeup = ['browColor', 'lipColor', 'lipGloss'] as const
const softLines: PortraitPatch = {
  foreheadLines: 28,
  browLines: 22,
  eyeLines: 24,
  smileLines: 34,
  smileLinesRight: 34,
  lipLines: 23,
}
const tints = [
  ['淡妆', { browColor: 22, lipColor: 23, lipGloss: 12 }],
  ['柔亮', { browColor: 14, lipColor: 35, lipGloss: 52 }],
  ['浓郁', { browColor: 47, lipColor: 65, lipGloss: 20 }],
] as const
const frequency = ['frequency', 'lowFrequency', 'highFrequency'] as const
const skinControls: PortraitKey[] = ['rosy', 'neutralGray', ...frequency, ...neckKeys]
const clearSkin = { smooth: 0, even: 0, brighten: 0 }
const polish: PortraitPatch = { acne: 70, spots: 46, darkCircles: 28, rosy: 10, eyesLight: 15 }
export default function PortraitPanel({
  original,
  edit,
  base,
  gpu,
  plan,
  onLocateFaces,
  onChange,
  onRepair,
  blemishTool,
  skinTool,
  toneInstall,
  onSubject,
  onMatch,
  faceControls,
  smoothing = 'smooth',
}: Props) {
  const saved = base.portrait?.landmarks
  const memory = faceControls?.memory
  const request = JSON.stringify([gpu, plan.face, plan.pose, plan.group])
  const [rotated] = useState(() => {
    const prior = memory?.current
    if (
      !prior ||
      prior.plan !== request ||
      (prior.rotation === base.rotation && prior.mirror === base.mirror)
    )
      return
    return { ...prior, points: orientDetections(prior.points, prior, base), source: original }
  })
  const head = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = head.current!
    const measure = () => el.parentElement?.style.setProperty('--pt-head-height', el.offsetHeight + 'px')
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  // Only a photo or orientation change remounts the panel. Keep the current
  // controls and person while a new model or device refreshes unsaved points.
  const [analysis, setAnalysis] = useState<(Analysis & { plan?: string }) | undefined>(() =>
    saved ? { points: saved, engine: '已保存' } : rotated,
  )
  const [failed, setFailed] = useState<false | 'graphics' | 'model'>(false)
  const [detecting, setDetecting] = useState(false)
  const [attempt, retry] = useState(0)
  const [unlocked, unlock] = useState<string[]>([])
  const [selected, choose] = useState<SubjectSelection | undefined>(
    () => rotated?.person && { person: rotated.person, points: rotated.points },
  )
  const previous = useRef<SubjectSelection | undefined>(selected)
  const [filtered, setFiltered] = useState(false)
  const strip = useRef<HTMLDivElement>(null)
  const [style, setStyle] = useState<{
    choice: FaceStyle
    index: number
    intensity: number
    before?: PortraitEdit
    after?: PortraitEdit
  }>()
  useEffect(() => {
    if (saved) {
      setDetecting(false)
      setAnalysis((previous) => (previous?.points === saved ? previous : { points: saved, engine: '已保存' }))
      return
    }
    if (!attempt && rotated?.source === original && rotated.plan === request && rotated.engine !== '已保存') {
      setDetecting(false)
      setFailed(false)
      setAnalysis(rotated)
      return
    }
    let live = true
    setDetecting(true)
    setFailed(false)
    analyze(original, gpu)
      .then((result) => {
        if (live) {
          setAnalysis({ ...result, plan: request })
          setDetecting(false)
        }
      })
      .catch((error) => {
        if (live) {
          console.warn(error)
          setDetecting(false)
          setFailed(error?.message === 'vision-webgl-unavailable' ? 'graphics' : 'model')
        }
      })
    return () => {
      live = false
    }
  }, [original, gpu, saved, attempt, request, rotated])
  const points = saved ?? analysis?.points ?? empty
  const people = useMemo(
    () =>
      subjects(points, original.width / original.height).map((person) => {
        const f = person.face === undefined ? null : points.faces[person.face]
        const b = person.body === undefined ? null : points.bodies[person.body]
        const { width: w, height: h } = original
        const x = f ? (f[234].x + f[454].x) / 2 : b![0].x,
          y = f ? (f[10].y + f[152].y) / 2 : b![0].y
        const size = f
          ? Math.hypot(f[10].x - f[152].x, ((f[10].y - f[152].y) * h) / w)
          : Math.max(0.06, Math.hypot(b![11].x - b![12].x, ((b![11].y - b![12].y) * h) / w))
        const avatar = document.createElement('canvas')
        avatar.width = avatar.height = 88
        const r = Math.max(8, size * w * 0.7)
        avatar.getContext('2d')!.drawImage(original, x * w - r, y * h - r, 2 * r, 2 * r, 0, 0, 88, 88)
        return { person, area: f ? { x, y, size } : null, url: avatar.toDataURL() }
      }),
    [points, original],
  )
  const locate = (selection?: SubjectSelection) =>
    selectedIndex(
      people.map((p) => p.person),
      selection,
      points,
      original.width / original.height,
    )
  const index = locate(selected)
  const select = useCallback(
    (index: number) => {
      if (people[index]) previous.current = { person: people[index].person, points }
      choose(people[index] ? previous.current : undefined)
    },
    [people, points],
  )
  const marks = useMemo(
    () =>
      people.flatMap(({ person }, i) => {
        const mark = person.face === undefined ? undefined : faceMark(points.faces[person.face], i)
        return mark ? [mark] : []
      }),
    [people, points],
  )
  const picked = people[index]
  const person = picked?.person
  useLayoutEffect(() => {
    if (!memory || !points.faces.length || (!saved && analysis?.plan !== request)) return
    memory.current = {
      points,
      person,
      rotation: base.rotation,
      mirror: base.mirror,
      plan: request,
      engine: saved ? '已保存' : analysis!.engine,
      groupFailed: !saved && analysis?.groupFailed,
    }
  }, [memory, points, person, saved, analysis, request, base.rotation, base.mirror])
  const selectedFace = person ? (person.face ?? -1) : selected ? -1 : null
  useLayoutEffect(() => {
    onSubject?.(selectedFace, points)
  }, [selectedFace, points, onSubject])
  const face = picked?.area ?? null
  const local = useMemo(() => people.map((p) => portraitScope(base, p.person, p.area)), [base, people])
  const scope = local[index] ?? portraitScope(base)
  const hasPersonal = local.some((s) => s.adjusted)
  const showAvatar = (i: number) => !filtered || !hasPersonal || local[i].adjusted || i === index
  function single() {
    const last = locate(previous.current)
    if (last >= 0 && showAvatar(last)) select(last)
    else select(people.findIndex((_, i) => showAvatar(i)))
  }
  useLayoutEffect(() => {
    const row = strip.current
    if (!row) return
    const active = row.querySelector<HTMLButtonElement>('[aria-pressed="true"]')
    if (!active) return
    const left = active.offsetLeft,
      right = left + active.offsetWidth
    if (left < row.scrollLeft || right > row.scrollLeft + row.clientWidth)
      row.scrollLeft = left - (row.clientWidth - active.offsetWidth) / 2
  }, [filtered, index, people, hasPersonal])
  function toggleReview() {
    const area = head.current?.closest('.inspector')
    const panel = head.current?.parentElement
    if (area && panel)
      area.scrollTop += Math.min(0, panel.getBoundingClientRect().top - area.getBoundingClientRect().top)
    setFiltered(!filtered)
  }
  function resetPerson() {
    if (!person || !scope.adjusted) return
    const next = resetPortraitSubject(base, person, face)
    if (next === base) return
    setStyle(undefined)
    unlock(unlocked.filter((id) => !id.startsWith(index + ':')))
    onChange(next, '重置人物 ' + (index + 1))
  }
  const facial = selected ? !!face : !!points.faces.length
  const showTeeth = points.faces.some((row, i) => {
    if ((person && person.face !== i) || !row[13] || !row[14] || !row[61] || !row[291]) return false
    const distance = (a: number, b: number) =>
      Math.hypot((row[a].x - row[b].x) * original.width, (row[a].y - row[b].y) * original.height)
    return distance(13, 14) > Math.max(1.5, distance(61, 291) * 0.043)
  })
  const eligible = useMemo(() => {
    const keys = new Set<PortraitKey>(skinKeys)
    for (const key of shapeKeys) {
      if (
        points.faces.some(
          (row, i) =>
            (!person || person.face === i) && supportedFace(row, original.width, original.height, key),
        )
      )
        keys.add(key)
    }
    for (const key of bodyKeys) {
      if (
        points.bodies.some(
          (row, i) =>
            (!person || person.body === i) && supportedBody(row, original.width, original.height, key),
        )
      )
        keys.add(key)
    }
    return keys
  }, [points, person, original])
  const canShape = shapeKeys.some((k) => eligible.has(k))
  const hasBody = bodyKeys.some((k) => eligible.has(k))
  const values = valuesFor(edit.portrait, person)
  const textureApplied = frequency.every(
    (k) => values[k] === texturePreservingFrequency[k] && (!person || scope.fields.has(k)),
  )
  const skin = activeValues({ ...edit, face })
  const changed = (k: PortraitKey) =>
    scope.fields.has(k) || (pairs[k] !== undefined && scope.fields.has(pairs[k]!))
  const show = (keys: readonly PortraitKey[]) => !filtered || keys.some(changed)
  const section = (keys: readonly PortraitKey[], extra = false) => ({
    filtered,
    adjusted: extra || keys.some(changed),
  })
  const backend = saved ? '已保存' : detecting || failed ? undefined : analysis?.engine
  const engine = backend === 'GPU' ? <Gpu size={14} /> : backend === 'CPU' ? <Cpu size={14} /> : null
  const resetIndividual = (e: Edit) =>
    face ? e.individuals.filter((f) => !sameFace(f, face)) : e.individuals
  function beautify() {
    // Natural skin uses a single smoothing route. Keep independent low/high
    // frequency refinements and person-specific overrides on other faces.
    const frequency = smoothing === 'frequency' ? 34 : 0
    const neutralGray = smoothing === 'neutral' ? 45 : 0
    update({ ...polish, frequency, neutralGray }, '自然美肤', {
      smooth: smoothing === 'smooth' ? 32 : 0,
      even: 24,
      brighten: 14,
    })
  }
  function update(
    patch: PortraitPatch,
    title?: string,
    skinPatch?: Partial<typeof clearSkin>,
    reset = false,
  ) {
    const next = {
      ...base,
      face: null,
      portrait: changePortrait(base.portrait, points, patch, person, reset ? 'reset' : 'manual'),
    }
    if (skinPatch) {
      if (reset && face) next.individuals = resetIndividual(next)
      else Object.assign(next, adjust({ ...next, face }, skinPatch), { face: null })
    }
    onChange(next, title)
  }
  // A sequence of preset clicks or strength drags always starts at the
  // pre-style adjustments. A manual edit/undo invalidates the current session.
  const activeStyle = style && style.index === index && style.after === base.portrait ? style : undefined
  function applyStyle(choice: FaceStyle, intensity: number, commit: boolean) {
    const before = activeStyle ? activeStyle.before : base.portrait
    const changes = faceStylePatch(choice, intensity, valuesFor(before, person), eligible)
    const portrait = intensity ? changePortrait(before, points, changes, person) : before
    setStyle({ choice, index, intensity, before, after: commit ? portrait : base.portrait })
    onChange(
      { ...base, portrait },
      commit ? (intensity ? '脸型预设 · ' + choice.name : '还原脸型预设') : undefined,
    )
  }
  function control(k: PortraitKey, name = keyNames[k], right?: PortraitKey) {
    const patch = (v: number) => (right ? { [k]: v, [right]: v } : { [k]: v })
    return (
      <Slider
        key={k}
        name={toolLabel(name)}
        value={values[k]}
        min={skinKeys.includes(k) && k !== 'highFrequency' ? 0 : -100}
        onDrag={(v) => update(patch(v))}
        onCommit={(v) => update(patch(v), name)}
      />
    )
  }
  const sliders = (keys: readonly PortraitKey[]) =>
    keys.map((k) => {
      if (filtered && !changed(k)) return null
      const right = pairs[k]
      if (!right) {
        if (!filtered && k === 'textureKeep' && !values.acne && !values.spots) return null
        return control(k)
      }
      if (filtered && scope.fields.has(k) !== scope.fields.has(right))
        return scope.fields.has(k) ? control(k, keyNames[k] + ' · 左') : control(right)
      if (!eligible.has(k)) return control(right)
      if (!eligible.has(right)) return control(k, keyNames[k] + ' · 左')
      const id = index + ':' + k
      const separate = unlocked.includes(id) || values[k] !== values[right]
      const title = (separate ? '联动' : '解锁') + keyNames[k] + '左右调整'
      const label = tr(separate ? '联动{0}左右调整' : '解锁{0}左右调整', toolLabel(keyNames[k]))
      return (
        <div className="pt-pair" key={k}>
          <div>
            {separate ? (
              <>
                {control(k, keyNames[k] + ' · 左')}
                {control(right)}
              </>
            ) : (
              control(k, keyNames[k], right)
            )}
          </div>
          <button
            title={label}
            aria-label={label}
            onClick={() => {
              if (separate) {
                unlock(unlocked.filter((v) => v !== id))
                if (values[k] !== values[right]) update({ [right]: values[k] }, title)
              } else unlock([...unlocked, id])
            }}
          >
            {separate ? <LockKeyholeOpen size={13} /> : <LockKeyhole size={13} />}
          </button>
        </div>
      )
    })
  function reset(title: string, keys: readonly PortraitKey[], withSkin = false) {
    return (
      <button
        className="reset"
        title={tr('重置{0}', tr(title))}
        aria-label={tr('重置{0}', tr(title))}
        onClick={() =>
          update(
            Object.fromEntries(keys.map((k) => [k, 0])),
            '重置' + title,
            withSkin ? clearSkin : undefined,
            true,
          )
        }
      >
        <RotateCcw size={13} />
      </button>
    )
  }
  function jump(button: HTMLButtonElement, title: string) {
    const area = button.closest('.inspector')
    const part = button.closest('.fold-body')?.querySelector('[data-part="' + title + '"]')
    const header = area?.querySelector('.portrait-head')
    if (!area || !part || !header) return
    const top = getComputedStyle(header).position === 'sticky' ? header.clientHeight : 0
    const target =
      part.getBoundingClientRect().top -
      area.getBoundingClientRect().top -
      top -
      (button.parentElement?.clientHeight ?? 0) -
      5
    area.scrollTop += target
  }
  function parts(groups: { title: string; keys: PortraitKey[] }[]) {
    const active = groups
      .map((group) => ({
        title: group.title,
        keys: group.keys.filter(
          (k) => (!filtered || changed(k)) && (eligible.has(k) || (pairs[k] && eligible.has(pairs[k]!))),
        ),
      }))
      .filter((g) => g.keys.length)
    return (
      <>
        {active.length > 1 && (
          <div className="pt-jump">
            {active.map((g) => (
              <button
                key={g.title}
                aria-label={tr('定位到{0}', tr(g.title))}
                onClick={(e) => jump(e.currentTarget, g.title)}
              >
                {tr(g.title)}
              </button>
            ))}
          </div>
        )}
        {active.map((g) => (
          <div className="pt-part" key={g.title} data-part={g.title}>
            <h4>
              {tr(g.title)}
              {reset(
                g.title,
                g.keys.flatMap((k) => (pairs[k] ? [k, pairs[k]!] : [k])),
              )}
            </h4>
            {sliders(g.keys)}
          </div>
        ))}
      </>
    )
  }
  const count = tr('{0} 张脸 · {1} 个姿态', points.faces.length, points.bodies.length)
  const loading = !failed && !backend
  const retryGroup = !saved && plan.group && analysis?.plan === request && analysis.groupFailed
  return (
    <div className="portrait">
      <div className="portrait-head" ref={head}>
        <div className="panel-title">
          {tr('人像美化')}
          {onMatch && (
            <button
              className="pt-match"
              disabled={!!selected && !picked}
              title={tr('跨照片人物匹配')}
              aria-label={tr('跨照片人物匹配')}
              onClick={() => onMatch(selectedFace === -1 ? null : selectedFace)}
            >
              <span>{tr('跨照片')}</span>{tr('人物匹配')}
            </button>
          )}
          <ModelButton
            requires={!plan.face ? ['face'] : undefined}
            title={tr('按当前范围一键祛瑕、匀肤和磨皮，可一步撤销。')}
            className="auto" disabled={!facial} onClick={beautify}
          >
            <WandSparkles size={14} />
            {tr('自然美肤')}
          </ModelButton>
        </div>
        <div className="pt-status" role="status" aria-description={backend ? count : undefined}>
          {backend ? (
            <span>
              {engine}
              {backend === 'GPU' ? tr('GPU 优先') : backend === '已保存' ? tr('定位已保存') : tr(backend)}
            </span>
          ) : failed ? (
            people.length ? (
              tr('识别失败，已保留上次定位')
            ) : (
              tr(failed === 'graphics' ? 'WebGL 不可用，仍可调整肤色' : '模型加载失败，仍可调整肤色')
            )
          ) : (
            tr('正在本机识别人脸和身体…')
          )}
          {failed && !saved && !retryGroup && <button onClick={() => retry(attempt + 1)}>{tr('重试')}</button>}
          <button
            className="pt-filter"
            aria-pressed={filtered}
            title={tr('仅显示本范围已调的项目和有单人调整的头像')}
            disabled={!!selected && !picked && !filtered}
            onClick={toggleReview}
          >
            <ListFilter size={14} />
            {tr('仅看已调')}
          </button>
        </div>
        {!!people.length && (
          <div className="pt-scope">
            <button aria-pressed={!selected} onClick={() => select(-1)}>
              <UsersRound size={15} />
              {tr('所有人')}
            </button>
            <button disabled={!people.length} aria-pressed={!!picked} aria-label={tr('单人')} onClick={single}>
              <UserRound size={14} />
              {picked ? tr('单人 · {0}', (index + 1)) : tr('单人')}
            </button>
            {faceControls && !!marks.length && (
              <FaceBoxToggle
                controls={faceControls}
                source={original}
                marks={marks}
                selected={index}
                pick={select}
              />
            )}
          </div>
        )}
        {retryGroup && (
          <p className="pt-fallback" role="status">
            {tr('合照增强的本机推理失败，暂用基础识别。')}
            <button className="pt-link" disabled={detecting} onClick={() => retry(attempt + 1)}>
              {tr('重试合照增强')}
            </button>
          </p>
        )}
        {!!people.length && (
          <div className="pt-subjects">
            <div className="pt-persons" ref={strip}>
              {people.map(({ url }, i) => {
                if (!showAvatar(i)) return null
                const custom = local[i].adjusted
                return (
                  <button
                    key={i}
                    aria-pressed={index === i}
                    aria-label={tr('人物 {0}', (i + 1))}
                    title={tr('人物 {0}{1}', (i + 1), (custom ? tr(' · 已单独调整') : ''))}
                    onClick={() => select(i)}
                  >
                    <img src={url} alt="" />
                    {custom && <i />}
                  </button>
                )
              })}
            </div>
            {picked ? (
              <button
                className="pt-follow"
                disabled={!scope.adjusted}
                title={tr('重置人物 {0} 的单独调整，恢复共用参数，其他人不变', (index + 1))}
                onClick={resetPerson}
              >
                <RotateCcw size={13} /> {tr('重置此人')}
              </button>
            ) : people.length < 4 ? (
              <small>{tr('点头像单独调整')}</small>
            ) : null}
          </div>
        )}
      </div>
      {selected && !picked ? (
        <p className="pt-fallback" role="status">
          {tr('上次选择的人物已不在列表中。请重新选择人物或')}<button onClick={() => select(-1)}>{tr('切换到所有人')}</button>
          。
        </p>
      ) : (
        <>
          {filtered && !scope.adjusted && (
            <p className="pt-empty" role="status">
              {picked
                ? tr('此人未单独调整。')
                : hasPersonal
                  ? tr('暂无共用调整，点头像查看单人调整。')
                  : tr('暂无人像调整。')}
              <button onClick={toggleReview}>{tr('显示全部')}</button>
            </p>
          )}
          <Fold
            title="祛除瑕疵"
            {...section(repair, scope.blemish)}
            actions={facial && reset('祛除瑕疵', repair)}
          >
            {facial && (!filtered || scope.blemish) && blemishTool}
            {facial ? (
              sliders(repair)
            ) : onLocateFaces ? (
              <button
                className="pt-link"
                onClick={onLocateFaces}
                title={tr('只补充人脸，保留已保存的姿态和单人调整')}
              >
                <ScanLine size={14} /> {tr('补识别人脸')}
              </button>
            ) : (
              <p>
                {!plan.face
                  ? tr('启用面部定位后可自动祛瑕，当前可手动点修。')
                  : loading
                    ? tr('正在定位面部区域…')
                    : tr('未定位到清晰人脸，可手动点修。')}
              </p>
            )}
            {!filtered && (
              <button className="pt-link" onClick={onRepair}>
                {tr('手动污点修复')} <kbd>J</kbd>
              </button>
            )}
          </Fold>
          {facial && (
            <Fold
              title="肤色校正"
              {...section(skinColourKeys)}
              closed
              actions={reset('肤色校正', skinColourKeys)}
            >
              {!filtered && (
                <div className="pt-tints" role="group" aria-label={tr('肤色校正方案')}>
                  {colourCorrections.map(([name, patch]) => {
                    const active = skinColourKeys.every(
                      (key) => values[key] === patch[key] && (!person || scope.fields.has(key)),
                    )
                    return (
                      <button
                        key={name}
                        title={toolList(skinColourKeys.map((key) => tr(keyNames[key]) + ' ' + patch[key]))}
                        aria-pressed={active}
                        onClick={() => !active && update(patch, '肤色校正 · ' + name)}
                      >
                        {tr(name)}
                      </button>
                    )
                  })}
                </div>
              )}
              {sliders(skinColourKeys)}
              {!filtered && !person && <p>{tr('逐脸取样。两人受光不同时，可点头像单独调整。')}</p>}
            </Fold>
          )}
          {facial && (
            <Fold
              title="面部祛纹"
              {...section(lines)}
              closed
              actions={reset('面部祛纹', [...lines, 'smileLinesRight'])}
            >
              {!filtered && (
                <div className="pt-finish-action">
                  <small>{tr('保留皮肤纹理与表情')}</small>
                  <button onClick={() => update(softLines, '自然淡纹')}>
                    <WandSparkles size={13} />
                    {tr('自然淡纹')}
                  </button>
                </div>
              )}
              {sliders(lines)}
            </Fold>
          )}
          {(!person || face) && (
            <Fold
              title="皮肤调整"
              {...section(skinControls, scope.tone || !!scope.basic.size)}
              actions={reset('皮肤调整', skinControls, !person || !!face)}
            >
              {facial && (!filtered || scope.tone) && skinTool}
              {facial && sliders(['neutralGray'])}
              {skincare
                .filter((k) => !filtered || scope.basic.has(k))
                .map((k) => (
                  <Slider
                    key={k}
                    name={labels[k]}
                    value={skin[k]}
                    onDrag={(v) => update({}, undefined, { [k]: v })}
                    onCommit={(v) => update({}, labels[k], { [k]: v })}
                  />
                ))}
              {facial && sliders(['rosy'])}
              {facial && !filtered && toneInstall}
              {facial && show(neckKeys) && (
                <div className="pt-part pt-neck">
                  <h4>
                    {tr('下颌与颈部')}
                    {reset('下颌与颈部', neckKeys)}
                  </h4>
                  {sliders(neckKeys)}
                  {!filtered && <small>{tr('保留下颌主阴影。脸部过小、侧脸或遮挡时可能跳过。')}</small>}
                </div>
              )}
              {facial && show(frequency) && (
                <div className="pt-part pt-frequency">
                  <h4>
                    {tr('频率分离 · 面部')}
                    {!filtered && (
                      <button
                        className="pt-texture"
                        aria-pressed={textureApplied}
                        title={tr('高低频磨皮 30、低频平整 0、高频增强 18，仅调整本组，可一步撤销')}
                        onClick={() => !textureApplied && update(texturePreservingFrequency, '保纹细调')}
                      >
                        <WandSparkles size={13} />
                        {tr('保纹细调')}
                      </button>
                    )}
                    {reset('频率分离', frequency)}
                  </h4>
                  {sliders(frequency)}
                  {!filtered && <small>{tr('高频向左柔化，向右增强纹理')}</small>}
                </div>
              )}
            </Fold>
          )}
          {canShape && (
            <Fold title="面部重塑" {...section(shapeKeys)} closed actions={reset('面部重塑', shapeKeys)}>
              {!filtered && (
                <div className="pt-styles">
                  <h4>{tr('脸型预设')}</h4>
                  <div role="group" aria-label={tr('脸型预设')}>
                    <button
                      disabled={!activeStyle?.intensity}
                      onClick={() => activeStyle && applyStyle(activeStyle.choice, 0, true)}
                    >
                      {tr('原始')}
                    </button>
                    {faceStyles.map((choice) => (
                      <button
                        key={choice.name}
                        aria-label={tr('脸型预设 · {0}', tr(choice.name))}
                        aria-pressed={activeStyle?.choice === choice && !!activeStyle.intensity}
                        title={tr(choice.hint)}
                        disabled={!Object.keys(faceStylePatch(choice, 100, values, eligible)).length}
                        onClick={() => applyStyle(choice, activeStyle?.intensity || 100, true)}
                      >
                        {tr(choice.name)}
                      </button>
                    ))}
                  </div>
                  {activeStyle && (
                    <Slider
                      name="预设程度"
                      value={activeStyle.intensity}
                      onDrag={(n) => applyStyle(activeStyle.choice, n, false)}
                      onCommit={(n) => applyStyle(activeStyle.choice, n, true)}
                    />
                  )}
                </div>
              )}
              {parts(shapeGroups)}
            </Fold>
          )}
          {facial && (
            <>
              <Fold
                title="眼部与牙齿"
                {...section([...eyes, ...teeth])}
                closed
                actions={reset('眼部与牙齿', [...eyes, ...teeth])}
              >
                {show(eyes) && (
                  <div className="pt-detail">
                    <h4>{tr('眼睛增强')}{reset('眼睛增强', eyes)}</h4>
                    {sliders(eyes)}
                    {!filtered && (
                      <small>
                        {tr('闪光反色只修正瞳孔附近的青绿、红色亮点。眼神光只增强已有反光，闭眼时跳过。')}
                      </small>
                    )}
                  </div>
                )}
                {show(teeth) && (
                  <div className="pt-detail">
                    <h4>{tr('牙齿美化')}{reset('牙齿美化', teeth)}</h4>
                    {sliders(teeth)}
                    {!filtered && !showTeeth && <small>{tr('当前未检测到明显张口，仅处理露出的牙齿。')}</small>}
                  </div>
                )}
              </Fold>
              <Fold title="妆容调整" {...section(makeup)} closed actions={reset('妆容调整', makeup)}>
                {!filtered && (
                  <div className="pt-tints" role="group" aria-label={tr('眉唇妆效')}>
                    {tints.map(([label, patch]) => (
                      <button
                        key={label}
                        aria-pressed={makeup.every((k) => values[k] === patch[k])}
                        onClick={() => update(patch, '妆容调整 · ' + label)}
                      >
                        {tr(label)}
                      </button>
                    ))}
                  </div>
                )}
                {sliders(makeup)}
              </Fold>
            </>
          )}
          {hasBody && (
            <Fold title="全身美型" {...section(bodyKeys)} closed actions={reset('全身美型', bodyKeys)}>
              {parts(bodyGroups)}
              {!filtered && <p>{tr('仅显示已定位的部位。长腿需要膝踝清晰、双腿自然伸展。')}</p>}
            </Fold>
          )}
        </>
      )}
    </div>
  )
}
