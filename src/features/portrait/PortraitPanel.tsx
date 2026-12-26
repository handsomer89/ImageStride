import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  Cpu,
  Gpu,
  LockKeyhole,
  LockKeyholeOpen,
  RotateCcw,
  UserRound,
  UsersRound,
  WandSparkles,
} from 'lucide-react'
import { adjust, activeValues, labels, sameFace, type Edit } from '../../core/model'
import { Fold, Slider } from '../editor/Adjust'
import { analyze, type Analysis } from '../../engine/portrait/detect'
import { supportedBody, supportedFace } from '../../engine/portrait/shape'
import { faceStyles, faceStylePatch, type FaceStyle } from '../../engine/portrait/facePresets'
import { subjectIndex } from '../../engine/portrait/subjects'
import { subjects, changePortrait, valuesFor, type Person } from '../../engine/portrait/settings'
import {
  portraitDefaults,
  keyNames,
  pairs,
  skinKeys,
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
  onChange: (edit: Edit, title?: string) => void
  onRepair: () => void
  blemishTool?: ReactNode
  skinTool?: ReactNode
  onSubject?: (faceIndex: number | null, points: Landmarks) => void
  onMatch?: (faceIndex: number | null) => void
  smoothing?: string
}
const empty: Landmarks = { faces: [], bodies: [] }
const repair: PortraitKey[] = ['acne', 'spots', 'textureKeep', 'darkCircles']
const skincare = ['smooth', 'even', 'brighten'] as const
const frequency: PortraitKey[] = ['frequency', 'lowFrequency', 'highFrequency']
const skinControls: PortraitKey[] = ['rosy', 'neutralGray', ...frequency]
const clearSkin = { smooth: 0, even: 0, brighten: 0 }
const polish: PortraitPatch = { acne: 70, spots: 46, darkCircles: 28, rosy: 10, eyesLight: 15 }
export default function PortraitPanel({
  original,
  edit,
  base,
  gpu,
  onChange,
  onRepair,
  blemishTool,
  skinTool,
  onSubject,
  onMatch,
  smoothing = 'smooth',
}: Props) {
  const saved = base.portrait?.landmarks
  const head = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = head.current!
    const measure = () => el.parentElement?.style.setProperty('--pt-head-height', el.offsetHeight + 'px')
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  // This panel is keyed by photo, orientation and model plan. Retain this
  // photo's points while a fresh detection follows undo or a device change;
  // otherwise the fold containing the current control would close mid-edit.
  const [analysis, setAnalysis] = useState<Analysis | undefined>(
    () => saved && { points: saved, engine: '已保存' },
  )
  const [failed, setFailed] = useState(false)
  const [attempt, retry] = useState(0)
  const [unlocked, unlock] = useState<string[]>([])
  const [selected, choose] = useState<Person>()
  const [style, setStyle] = useState<{
    choice: FaceStyle
    index: number
    intensity: number
    before?: PortraitEdit
    after?: PortraitEdit
  }>()
  useEffect(() => {
    if (saved) {
      setAnalysis((previous) => (previous?.points === saved ? previous : { points: saved, engine: '已保存' }))
      return
    }
    let live = true
    setFailed(false)
    analyze(original, gpu)
      .then((result) => {
        if (live) setAnalysis(result)
      })
      .catch((error) => {
        if (live) {
          console.warn(error)
          setAnalysis(undefined)
          setFailed(true)
        }
      })
    return () => {
      live = false
    }
  }, [original, gpu, saved, attempt])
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
  const index = subjectIndex(
    people.map((p) => p.person),
    selected,
  )
  const select = (index: number) => choose(people[index]?.person)
  const picked = people[index]
  const person = picked?.person
  const selectedFace = person ? (person.face ?? -1) : selected ? -1 : null
  useLayoutEffect(() => {
    onSubject?.(selectedFace, points)
  }, [selectedFace, points, onSubject])
  const face = picked?.area ?? null
  const facial = person ? !!face : !!points.faces.length
  const eligible = useMemo(() => {
    const keys = new Set<PortraitKey>()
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
  const skin = activeValues({ ...edit, face })
  const backend =
    saved && analysis?.points !== saved
      ? '已保存'
      : !saved && analysis?.engine === '已保存'
        ? '识别中'
        : analysis?.engine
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
        name={name}
        value={values[k]}
        min={skinKeys.includes(k) && k !== 'highFrequency' ? 0 : -100}
        onDrag={(v) => update(patch(v))}
        onCommit={(v) => update(patch(v), name)}
      />
    )
  }
  const sliders = (keys: PortraitKey[]) =>
    keys.map((k) => {
      const right = pairs[k]
      if (!right) {
        if (k === 'textureKeep' && !values.acne && !values.spots) return null
        return control(k)
      }
      if (!eligible.has(k)) return control(right)
      if (!eligible.has(right)) return control(k, keyNames[k] + ' · 左')
      const id = index + ':' + k
      const separate = unlocked.includes(id) || values[k] !== values[right]
      const title = (separate ? '联动' : '解锁') + keyNames[k] + '左右调整'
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
            title={title}
            aria-label={title}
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
  function reset(title: string, keys: PortraitKey[], withSkin = false) {
    return (
      <button
        className="reset"
        title={'重置' + title}
        aria-label={'重置' + title}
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
        keys: group.keys.filter((k) => eligible.has(k) || (pairs[k] && eligible.has(pairs[k]!))),
      }))
      .filter((g) => g.keys.length)
    return (
      <>
        {active.length > 1 && (
          <div className="pt-jump">
            {active.map((g) => (
              <button
                key={g.title}
                aria-label={'定位到' + g.title}
                onClick={(e) => jump(e.currentTarget, g.title)}
              >
                {g.title}
              </button>
            ))}
          </div>
        )}
        {active.map((g) => (
          <div className="pt-part" key={g.title} data-part={g.title}>
            <h4>
              {g.title}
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
  const count = points.faces.length + ' 张脸 · ' + points.bodies.length + ' 个姿态'
  const loading = !failed && !backend
  return (
    <div className="portrait">
      <div className="portrait-head" ref={head}>
        <div className="panel-title">
          人像美化
          {onMatch && (
            <button
              className="pt-match"
              title="跨照片人物匹配"
              aria-label="跨照片人物匹配"
              onClick={() => onMatch(selectedFace === -1 ? null : selectedFace)}
            >
              <span>跨照片</span>人物匹配
            </button>
          )}
          <button className="auto" disabled={!facial} onClick={beautify}>
            <WandSparkles size={14} />
            自然美肤
          </button>
        </div>
        <div className="pt-status" role="status">
          {backend ? (
            <>
              <span>
                {engine}
                {backend === 'GPU' ? 'GPU 优先' : backend}
              </span>
              {count}
            </>
          ) : failed ? (
            '模型加载失败，仍可调整肤色'
          ) : (
            '正在本机识别人脸和身体…'
          )}
          {failed && !saved && <button onClick={() => retry(attempt + 1)}>重试</button>}
        </div>
        {!!people.length && (
          <div className="pt-scope">
            <button aria-pressed={!selected} onClick={() => select(-1)}>
              <UsersRound size={15} />
              所有人
            </button>
            <button
              disabled={!people.length}
              aria-pressed={!!picked}
              onClick={() => select(Math.max(0, index))}
            >
              <UserRound size={14} />
              单人
            </button>
          </div>
        )}
        {analysis?.groupFailed && !saved && <p className="pt-fallback">合照增强不可用，已改用基础识别。</p>}
        {!!people.length && (
          <div className="pt-persons">
            {people.map(({ person: p, url }, i) => {
              const custom =
                (p.face !== undefined &&
                  (edit.portrait?.people[p.face] ||
                    edit.complexion?.people?.[p.face] ||
                    edit.repair?.people?.[p.face])) ||
                (p.body !== undefined && edit.portrait?.bodies[p.body]) ||
                (people[i].area && edit.individuals.some((f) => sameFace(f, people[i].area!)))
              return (
                <button
                  key={i}
                  aria-pressed={index === i}
                  aria-label={'人物 ' + (i + 1)}
                  title={'人物 ' + (i + 1) + (custom ? ' · 已单独调整' : '')}
                  onClick={() => select(i)}
                >
                  <img src={url} alt="" />
                  {custom && <i />}
                </button>
              )
            })}
            {picked ? (
              <button
                className="pt-follow"
                onClick={() => update(portraitDefaults, '还原为所有人', face ? clearSkin : undefined, true)}
              >
                还原为所有人
              </button>
            ) : (
              <small>点头像单独调整</small>
            )}
          </div>
        )}
      </div>
      {selected && !picked ? (
        <p className="pt-fallback" role="status">
          上次选择的人物已不在列表中。请重新选择人物或<button onClick={() => select(-1)}>切换到所有人</button>
          。
        </p>
      ) : (
        <>
          <Fold title="祛除瑕疵" actions={facial && reset('祛除瑕疵', repair)}>
            {facial && blemishTool}
            {facial ? (
              sliders(repair)
            ) : (
              <p>{loading ? '正在定位面部区域…' : '未定位到清晰人脸，可手动点修。'}</p>
            )}
            <button className="pt-link" onClick={onRepair}>
              手动污点修复 <kbd>J</kbd>
            </button>
          </Fold>
          {(!person || face) && (
            <Fold title="皮肤调整" actions={reset('皮肤调整', skinControls, !person || !!face)}>
              {facial && skinTool}
              {facial && control('neutralGray')}
              {skincare.map((k) => (
                <Slider
                  key={k}
                  name={labels[k]}
                  value={skin[k]}
                  onDrag={(v) => update({}, undefined, { [k]: v })}
                  onCommit={(v) => update({}, labels[k], { [k]: v })}
                />
              ))}
              {facial && sliders(['rosy'])}
              {facial && (
                <div className="pt-part pt-frequency">
                  <h4>频率分离 · 面部{reset('频率分离', frequency)}</h4>
                  {sliders(frequency)}
                  <small>高频向左柔化，向右增强纹理</small>
                </div>
              )}
            </Fold>
          )}
          {canShape && (
            <Fold title="面部重塑" closed actions={reset('面部重塑', shapeKeys)}>
              <div className="pt-styles">
                <h4>脸型预设</h4>
                <div role="group" aria-label="脸型预设">
                  <button
                    disabled={!activeStyle?.intensity}
                    onClick={() => activeStyle && applyStyle(activeStyle.choice, 0, true)}
                  >
                    原始
                  </button>
                  {faceStyles.map((choice) => (
                    <button
                      key={choice.name}
                      aria-label={'脸型预设 · ' + choice.name}
                      aria-pressed={activeStyle?.choice === choice && !!activeStyle.intensity}
                      title={choice.hint}
                      disabled={!Object.keys(faceStylePatch(choice, 100, values, eligible)).length}
                      onClick={() => applyStyle(choice, activeStyle?.intensity || 100, true)}
                    >
                      {choice.name}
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
              {parts(shapeGroups)}
            </Fold>
          )}
          {facial && (
            <Fold title="眼部与牙齿" closed actions={reset('眼部与牙齿', ['teeth', 'eyesLight'])}>
              {sliders(['eyesLight', 'teeth'])}
            </Fold>
          )}
          {hasBody && (
            <Fold title="全身美型" closed actions={reset('全身美型', bodyKeys)}>
              {parts(bodyGroups)}
              <p>仅显示已定位的部位。长腿需要膝踝清晰、双腿自然伸展。</p>
            </Fold>
          )}
        </>
      )}
    </div>
  )
}
