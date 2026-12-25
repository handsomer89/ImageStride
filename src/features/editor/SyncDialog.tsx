import { useEffect, useRef, useState } from 'react'
import { Check, X } from 'lucide-react'
import { groups, keys, labels, type Key, type Photo, type Preset } from '../../core/model'
import { portraitKeys, pairs, keyNames, type PortraitPatch } from '../../engine/portrait/types'
import { selectPortrait } from '../../engine/portrait/settings'
import './sync.css'

type Props = {
  save: boolean
  layersOnly?: boolean
  photos: Photo[]
  current: Photo
  selected: string[]
  onSave: (preset: Preset) => void
  onSync: (
    ids: string[],
    fields: Key[],
    protect: boolean,
    withMixer: boolean,
    withCurves: boolean,
    withLocal: boolean,
    withLayers: boolean,
    portrait?: PortraitPatch,
  ) => void
  onClose: () => void
}

export default function SyncDialog({
  save,
  layersOnly = false,
  photos,
  current,
  selected,
  onSave,
  onSync,
  onClose,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const values = current.edit.values
  const adjusted = keys.filter((key) => values[key] !== 0)
  const portrait = current.edit.portrait
  const available = portraitKeys.filter(
    (k) => portrait?.values[k] !== undefined || portrait?.manual.includes(k),
  )
  const active = available.filter(
    (k) =>
      portrait?.values[k] ||
      (pairs[k] && portrait?.values[pairs[k]!]) ||
      portraitKeys.some((left) => pairs[left] === k && portrait?.values[left]),
  )
  const [beauty, setBeauty] = useState(layersOnly ? [] : active)
  const [fields, setFields] = useState(layersOnly ? [] : adjusted)
  const [withMixer, setMixer] = useState(!layersOnly && !!current.edit.mixer)
  const [withCurves, setCurves] = useState(!layersOnly && !!current.edit.curves)
  const [withLocal, setLocal] = useState(false)
  const [withLayers, setLayers] = useState(layersOnly)
  const [targets, setTargets] = useState(() => new Set(selected))
  const [protect, setProtect] = useState(true)
  const [name, setName] = useState('')
  const title = save ? '保存新预设' : '同步到选中图片'
  const candidates = photos.filter((photo) => photo.id !== current.id)
  const chosen = candidates.filter((photo) => targets.has(photo.id))
  const conflicts = chosen.filter(
    (photo) =>
      photo.edit.portrait?.manual.some((k) => beauty.includes(k)) ||
      photo.edit.manual.some((key) => fields.includes(key)) ||
      (withMixer && photo.edit.manualMixer) ||
      (withCurves && photo.edit.manualCurves) ||
      (withLocal && photo.edit.local) ||
      (withLayers && photo.edit.layers?.length),
  )
  const count =
    fields.length +
    beauty.length +
    Number(withMixer) +
    Number(withCurves) +
    Number(withLocal) +
    Number(withLayers)
  const valid = count > 0 && (save ? !!name.trim() : chosen.length > 0)

  useEffect(() => {
    const node = dialog.current
    node?.showModal()
    input.current?.focus()
    return () => node?.close()
  }, [])

  function toggleFields(group: Key[], checked: boolean) {
    setFields((previous) => keys.filter((key) => (group.includes(key) ? checked : previous.includes(key))))
  }

  function toggleTarget(id: string) {
    setTargets((previous) => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function submit() {
    if (!valid) return
    const params = beauty.length ? selectPortrait(portrait!.values, beauty) : undefined
    if (save) {
      const preset: Preset = { name: name.trim(), values: {} }
      if (params) preset.portrait = params
      if (withMixer) preset.mixer = current.edit.mixer
      if (withCurves) preset.curves = current.edit.curves
      for (const key of fields) preset.values[key] = values[key]
      onSave(preset)
    } else {
      onSync(
        chosen.map((photo) => photo.id),
        fields,
        protect,
        withMixer,
        withCurves,
        withLocal,
        withLayers,
        params,
      )
    }
  }

  return (
    <dialog
      className="sy-dialog"
      ref={dialog}
      aria-label={title}
      onKeyDown={(e) => e.stopPropagation()}
      onKeyUp={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
    >
      <header className="sy-header">
        <strong>{title}</strong>
        <button aria-label="关闭" onClick={onClose}>
          <X size={17} />
        </button>
      </header>
      <div className="sy-content">
        {save ? (
          <label className="sy-name">
            预设名称
            <input
              type="text"
              ref={input}
              aria-label="预设名称"
              value={name}
              maxLength={20}
              placeholder="输入预设名称"
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) submit()
              }}
            />
          </label>
        ) : (
          <section aria-label="选择目标照片">
            <div className="sy-row">
              <span className="sy-source" title={current.name}>
                样片　{current.name}
              </span>
              <span className="sy-count">
                目标 {chosen.length} / {candidates.length} 张
              </span>
              <button
                disabled={!candidates.length}
                onClick={() =>
                  setTargets(
                    chosen.length === candidates.length ? new Set() : new Set(candidates.map((p) => p.id)),
                  )
                }
              >
                {candidates.length && chosen.length === candidates.length ? '取消全选' : '全选照片'}
              </button>
            </div>
            <div
              className="sy-strip"
              onWheel={(e) => {
                if (!e.deltaX && e.currentTarget.scrollWidth > e.currentTarget.clientWidth) {
                  e.currentTarget.scrollLeft += e.deltaY
                }
              }}
            >
              {!candidates.length && <small>请先向项目添加其他照片</small>}
              {candidates.map((photo) => (
                <button
                  key={photo.id}
                  aria-pressed={targets.has(photo.id)}
                  title={photo.name}
                  aria-label={photo.name}
                  onClick={() => toggleTarget(photo.id)}
                >
                  <img src={photo.thumb} alt="" loading="lazy" draggable={false} />
                  {targets.has(photo.id) && <Check size={14} strokeWidth={3} />}
                </button>
              ))}
            </div>
          </section>
        )}
        <div className="sy-row">
          <span>
            {save ? '预设参数' : '同步参数'} <small>已选 {count} 项</small>
          </span>
          <button
            onClick={() => {
              setBeauty(available)
              setFields(keys)
              setLocal(!save && !!current.edit.local)
              setLayers(!save && !!current.edit.layers?.length)
              setCurves(!!current.edit.curves)
              setMixer(!!current.edit.mixer)
            }}
          >
            全选
          </button>
          <button
            onClick={() => {
              setBeauty(active)
              setFields(adjusted)
              setLocal(!save && !!current.edit.local)
              setLayers(!save && !!current.edit.layers?.length)
              setCurves(!!current.edit.curves)
              setMixer(!!current.edit.mixer)
            }}
          >
            已调整
          </button>
          <button
            onClick={() => {
              setBeauty([])
              setFields([])
              setLocal(false)
              setLayers(false)
              setCurves(false)
              setMixer(false)
            }}
          >
            清空
          </button>
        </div>
        <div className="sy-table">
          {groups.map((group) => {
            const checked = group.keys.filter((key) => fields.includes(key)).length
            return (
              <div className="sy-group" key={group.title}>
                <label className="sy-title">
                  <input
                    type="checkbox"
                    checked={checked === group.keys.length}
                    ref={(node) => {
                      if (node) node.indeterminate = checked > 0 && checked < group.keys.length
                    }}
                    onChange={(e) => toggleFields(group.keys, e.target.checked)}
                  />
                  {group.title}
                </label>
                <div className="sy-options">
                  {group.keys.map((key) => (
                    <label key={key}>
                      <input
                        type="checkbox"
                        aria-label={labels[key]}
                        checked={fields.includes(key)}
                        onChange={(e) => toggleFields([key], e.target.checked)}
                      />
                      {labels[key]}
                      <small>
                        {values[key] > 0 ? '+' : ''}
                        {values[key]}
                      </small>
                    </label>
                  ))}
                </div>
              </div>
            )
          })}
          {available.length > 0 && (
            <div className="sy-group">
              <label className="sy-title">
                <input
                  type="checkbox"
                  checked={beauty.length === available.length}
                  ref={(node) => {
                    if (node) node.indeterminate = beauty.length > 0 && beauty.length < available.length
                  }}
                  onChange={(e) => setBeauty(e.target.checked ? available : [])}
                />
                人像精修
              </label>
              <div className="sy-options">
                {available.map((k) => (
                  <label key={k}>
                    <input
                      type="checkbox"
                      aria-label={keyNames[k]}
                      checked={beauty.includes(k)}
                      onChange={(e) =>
                        setBeauty(e.target.checked ? [...beauty, k] : beauty.filter((v) => v !== k))
                      }
                    />
                    {keyNames[k]}
                    {pairs[k] ? ' · 左' : ''}
                    <small>{portrait?.values[k] ?? 0}</small>
                  </label>
                ))}
              </div>
            </div>
          )}
          {!save && current.edit.local && (
            <div className="sy-group">
              <label className="sy-title">
                <input type="checkbox" checked={withLocal} onChange={(e) => setLocal(e.target.checked)} />
                局部
              </label>
              <div>同步蒙版及其调整，保留画面相对位置</div>
            </div>
          )}
          {!save && !!current.edit.layers?.length && (
            <div className="sy-group">
              <label className="sy-title">
                <input type="checkbox" checked={withLayers} onChange={(e) => setLayers(e.target.checked)} />
                图层
              </label>
              <div>同步文字和图片图层，取消保护将替换已有图层</div>
            </div>
          )}
          {current.edit.curves && (
            <div className="sy-group">
              <label className="sy-title">
                <input type="checkbox" checked={withCurves} onChange={(e) => setCurves(e.target.checked)} />
                曲线
              </label>
              <div>RGB 及各通道控制点</div>
            </div>
          )}
          {current.edit.mixer && (
            <div className="sy-group">
              <label className="sy-title">
                <input type="checkbox" checked={withMixer} onChange={(e) => setMixer(e.target.checked)} />
                HSL
              </label>
              <div className="sy-options">全部色相、饱和度和明度调整</div>
            </div>
          )}
        </div>
        <small className="sy-hint">
          {!count
            ? '请勾选至少一项参数。单人调整和手动修补仅保留在当前照片。'
            : fields.some((k) => values[k] === 0) || beauty.some((k) => !portrait?.values[k])
              ? '勾选值为 0 的参数会将该项设为 0。'
              : '人像仅同步所有人的参数，按目标照片重新定位。单人调整、裁剪、液化和点修留在本张。'}
        </small>
      </div>
      <footer className="sy-footer">
        {!save && (
          <div>
            <label>
              <input type="checkbox" checked={protect} onChange={(e) => setProtect(e.target.checked)} />
              保留单张手动调整
            </label>
            {conflicts.length > 0 && (
              <small className={protect ? '' : 'sy-warning'}>
                {protect ? '将跳过' : '将覆盖'} {conflicts.length} 张照片中手动改过的参数
              </small>
            )}
          </div>
        )}
        <button className="sy-cancel" onClick={onClose}>
          取消
        </button>
        <button className="sy-confirm" disabled={!valid} onClick={submit}>
          {save ? '保存' : '同步至 ' + chosen.length + ' 张'}
        </button>
      </footer>
    </dialog>
  )
}
