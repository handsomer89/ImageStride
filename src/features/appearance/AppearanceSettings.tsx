import { tr } from '../../i18n/index'
import { useId, useState } from 'react'
import { Check, RotateCcw } from 'lucide-react'
import { applyTheme, defaultTheme, readTheme, resolveTheme, saveTheme, themes, type Theme } from './theme.ts'
import './appearance.css'

// Imported by Studio before the first render, including when the settings
// dialog stays closed. Portals and native dialogs share the document root.
applyTheme(readTheme().id)

export default function AppearanceSettings() {
  const group = useId()
  const [selected, setSelected] = useState(() =>
    typeof document === 'undefined' ? defaultTheme : resolveTheme(document.documentElement.dataset.theme),
  )
  const [unsaved, warn] = useState(false)
  function choose(id: Theme['id']) {
    setSelected(applyTheme(id))
    warn(!saveTheme(id))
  }
  return (
    <section className="appearance-settings">
      <div className="appearance-heading">
        <strong id={group}>{tr('主题色')}</strong>
        <button
          type="button"
          aria-label={tr('恢复默认主题色')}
          title={tr('恢复葱绿')}
          disabled={selected === defaultTheme && !unsaved}
          onClick={() => choose(defaultTheme.id)}
        >
          <RotateCcw size={13} />
          {tr('恢复默认')}
        </button>
      </div>
      <div role="radiogroup" aria-labelledby={group} className="appearance-swatches">
        {themes.map(({ id, color, label }) => (
          <label key={id}>
            <input
              type="radio"
              name={group}
              value={id}
              checked={selected.id === id}
              onChange={() => choose(id)}
            />
            <span style={{ backgroundColor: color }} aria-hidden="true">
              {selected.id === id && <Check size={14} />}
            </span>
            {tr(label)}
          </label>
        ))}
      </div>
      <div className="appearance-note">
        <i aria-hidden="true" />
        {tr('大型 AI 模型的启动按钮始终为红色。')}
      </div>
      {unsaved && <div role="status">{tr('本次主题已生效，未能保存到本机。')}</div>}
    </section>
  )
}
