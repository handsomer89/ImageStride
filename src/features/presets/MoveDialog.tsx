import { folderTitle, matchingItems, presetTitle } from './display'
import { tr } from '../../i18n/index'
import { useMemo, useState } from 'react'
import { FolderInput } from 'lucide-react'
import type { Preset } from '../../core/model'
import { mainFolder, moveEntries, type Item, type Shelf } from '../../core/presets/library'
import { Dialog, FolderPicker, resolveTarget, type Destination } from './LibraryDialogs'

type Props = {
  shelf: Shelf
  presets: Preset[]
  items: Item[]
  destination?: string
  close: () => void
  save: (shelf: Shelf, folder: string, ids: string[]) => void
}

export default function MoveDialog({ shelf, presets, items, destination, close, save }: Props) {
  const [target, move] = useState<Destination>(() => ({
    folder: destination ?? [...shelf.folders, mainFolder].find((f) => f !== items[0]?.folder) ?? '',
  }))
  const [query, search] = useState('')
  const [chosen, choose] = useState(new Set<string>())
  const [error, warn] = useState('')
  const source = useMemo(() => items.filter((item) => item.folder !== target.folder), [items, target.folder])
  const rows = useMemo(() => matchingItems('mine', source, shelf, 'all', query), [source, shelf, query])
  const ids = source.filter((item) => chosen.has(item.id)).map((item) => item.id)
  const all = rows.length > 0 && rows.every((item) => chosen.has(item.id))
  function toggle(entries: Item[], active: boolean) {
    const next = new Set(chosen)
    for (const item of entries) {
      if (active) next.add(item.id)
      else next.delete(item.id)
    }
    choose(next)
    warn('')
  }
  function submit() {
    try {
      const next = resolveTarget(shelf, target)
      const result = moveEntries(presets, next.shelf, ids, next.folder)
      save(result, next.folder, ids)
    } catch (e) {
      warn(e instanceof Error ? tr(e.message) : tr('移动未完成。'))
    }
  }
  return (
    <Dialog title="批量移动预设" close={close}>
      <div className="lb-move">
        <FolderPicker
          items={items}
          folders={shelf.folders}
          target={target}
          choose={(value) => {
            warn('')
            move(value)
          }}
        />
        <div className="lb-pack-head">
          <strong>{tr('已选 {0} 款', ids.length)}</strong>
          <button disabled={!rows.length} onClick={() => toggle(rows, !all)}>
            {all ? tr('取消全选') : tr('全选结果')}
          </button>
        </div>
        <input
          aria-label={tr('查找待移动预设')}
          type="text"
          maxLength={50}
          value={query}
          placeholder={tr('按预设名称或原分类查找')}
          onChange={(e) => search(e.target.value)}
        />
        <div className="lb-pack-groups">
          {rows.map((item) => (
            <label key={item.id}>
              <input
                type="checkbox"
                checked={chosen.has(item.id)}
                onChange={(e) => toggle([item], e.target.checked)}
              />
              <span title={presetTitle(item.preset)}>{presetTitle(item.preset)}</span>
              <small title={folderTitle(item.folder, items)}>{folderTitle(item.folder, items)}</small>
            </label>
          ))}
          {!rows.length && <p>{source.length ? tr('没有匹配的预设。') : tr('当前列表已全部归入这个分类。')}</p>}
        </div>
        <p>{tr('仅列出当前列表中尚未移入的预设。搜索时保留已勾选项，移动不影响收藏或已修照片。')}</p>
        {error && (
          <p role="alert" className="lb-error">
            {tr(error)}
          </p>
        )}
      </div>
      <footer>
        <button onClick={close}>{tr('取消')}</button>
        <button
          className="primary"
          onClick={submit}
          disabled={!ids.length || (!target.folder && !target.draft?.trim())}
        >
          <FolderInput size={14} />
          {tr('移动 {0} 款', ids.length)}
        </button>
      </footer>
    </Dialog>
  )
}
