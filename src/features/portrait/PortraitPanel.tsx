import { useEffect, useMemo, useState } from 'react'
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
import { supportedBody } from '../../engine/portrait/shape'
import { subjects, changePortrait, valuesFor } from '../../engine/portrait/settings'
import {
  portraitDefaults,
  keyNames,
  pairs,
  skinKeys,
  shapeKeys,
  bodyKeys,
  type Body,
  type PortraitKey,
  type PortraitPatch,
  type Landmarks,
} from '../../engine/portrait/types'
import './portrait.css'

type Props = {
  original: HTMLCanvasElement
  edit: Edit
  base: Edit
  gpu: boolean
  onChange: (edit: Edit, title?: string) => void
  onRepair: () => void
}
const empty: Landmarks = { faces: [], bodies: [] }
const repair: PortraitKey[] = ['acne', 'spots', 'textureKeep', 'darkCircles']
const skincare = ['smooth', 'even', 'brighten'] as const
const clearSkin = { smooth: 0, even: 0, brighten: 0 }
const polish: PortraitPatch = { acne: 70, spots: 46, darkCircles: 28, rosy: 10, eyesLight: 15 }
export default function PortraitPanel({ original, edit, base, gpu, onChange, onRepair }: Props) {
  const saved = base.portrait?.landmarks
  const [analysis, setAnalysis] = useState<Analysis>()
  const [failed, setFailed] = useState(false)
  const [attempt, retry] = useState(0)
  const [unlocked, unlock] = useState<string[]>([])
  const [index, select] = useState(-1)
  useEffect(() => {
    if (saved) return
    let live = true
    setFailed(false)
    setAnalysis(undefined)
    analyze(original, gpu)
      .then((result) => {
        if (live) setAnalysis(result)
      })
      .catch((error) => {
        if (live) {
          console.warn(error)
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
  const picked = people[index]
  const person = picked?.person
  const face = picked?.area ?? null
  const facial = person ? !!face : !!points.faces.length
  const visible = (k: keyof Body) =>
    points.bodies.some(
      (b, i) => (!person || person.body === i) && supportedBody(b, original.width, original.height, k),
    )
  const eligible = bodyKeys.filter(visible)
  const hasBody = eligible.length > 0
  const values = valuesFor(edit.portrait, person)
  const skin = activeValues({ ...edit, face })
  const backend = saved && analysis?.points !== saved ? '已保存' : analysis?.engine
  const engine = backend === 'GPU' ? <Gpu size={14} /> : backend === 'CPU' ? <Cpu size={14} /> : null
  const resetIndividual = (e: Edit) =>
    face ? e.individuals.filter((f) => !sameFace(f, face)) : e.individuals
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
  function control(k: PortraitKey, name = keyNames[k], right?: PortraitKey) {
    const patch = (v: number) => (right ? { [k]: v, [right]: v } : { [k]: v })
    return (
      <Slider
        key={k}
        name={name}
        value={values[k]}
        min={skinKeys.includes(k) ? 0 : -100}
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
  const count = points.faces.length + ' 张脸 · ' + points.bodies.length + ' 个姿态'
  const loading = !failed && !backend
  return (
    <div className="portrait">
      <div className="portrait-head">
        <div className="panel-title">
          人像美化
          <button
            className="auto"
            disabled={!facial}
            onClick={() => update(polish, '自然美肤', { smooth: 32, even: 24, brighten: 14 })}
          >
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
        <div className="pt-scope">
          <button aria-pressed={!picked} onClick={() => select(-1)}>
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
        {!!people.length && (
          <div className="pt-persons">
            {people.map(({ person: p, url }, i) => {
              const custom =
                (p.face !== undefined && edit.portrait?.people[p.face]) ||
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
      <Fold title="祛除瑕疵" actions={facial && reset('祛除瑕疵', repair)}>
        {facial ? sliders(repair) : <p>{loading ? '正在定位面部区域…' : '未定位到清晰人脸，可手动点修。'}</p>}
        <button className="pt-link" onClick={onRepair}>
          手动污点修复 <kbd>J</kbd>
        </button>
      </Fold>
      <Fold title="皮肤调整" actions={reset('皮肤调整', ['rosy'], !person || !!face)}>
        {!person || face ? (
          <>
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
          </>
        ) : (
          <p>单人肤色调整需要清晰的人脸。</p>
        )}
      </Fold>
      <Fold
        title="面部重塑"
        closed
        actions={facial && reset('面部重塑', [...shapeKeys, ...Object.values(pairs)])}
      >
        {facial ? (
          <>
            {[
              ['脸型', 0, 4],
              ['眼睛', 4, 7],
              ['鼻子', 7, 9],
              ['嘴巴', 9, 11],
            ].map(([name, start, end]) => (
              <div className="pt-part" key={name}>
                <h4>{name}</h4>
                {sliders(shapeKeys.slice(+start, +end))}
              </div>
            ))}
          </>
        ) : (
          <p>需要识别到五官。</p>
        )}
      </Fold>
      <Fold title="眼部与牙齿" closed actions={facial && reset('眼部与牙齿', ['teeth', 'eyesLight'])}>
        {facial ? sliders(['eyesLight', 'teeth']) : <p>需要识别到五官。</p>}
      </Fold>
      <Fold title="全身美型" closed actions={hasBody && reset('全身美型', bodyKeys)}>
        {hasBody ? (
          <>
            {sliders(eligible)}
            <p>仅处理可见部位。长腿需要膝踝清晰、双腿自然伸展。</p>
          </>
        ) : (
          <p>未识别到完整躯干。请选择肩部清晰的照片。</p>
        )}
      </Fold>
    </div>
  )
}
