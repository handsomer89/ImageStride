// The preference stores only a known key. An untrusted or stale value must
// never become a CSS declaration or change the colours of exported images.
export const themes = [
  { id: 'scallion', label: '葱绿', color: '#98d553' },
  { id: 'jade', label: '松石', color: '#60d8ad' },
  { id: 'sky', label: '晴蓝', color: '#73b9ff' },
  { id: 'iris', label: '鸢紫', color: '#bba5ff' },
  { id: 'amber', label: '琥珀', color: '#ffcf54' },
  { id: 'silver', label: '银灰', color: '#cbd2de' },
] as const

export type Theme = (typeof themes)[number]
export const defaultTheme = themes[0]
export const themeKey = 'imagestride.appearance.theme'

type LocalPreference = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export function resolveTheme(value: unknown): Theme {
  return themes.find((entry) => entry.id === value) ?? defaultTheme
}

// UI guides only. Image adjustments and export pixels never use this colour.
export function guideColor() {
  return resolveTheme(globalThis.document?.documentElement?.dataset?.theme).color
}

export function readTheme(storage?: Pick<LocalPreference, 'getItem'>): Theme {
  try {
    return resolveTheme((storage ?? window.localStorage).getItem(themeKey))
  } catch {
    return defaultTheme
  }
}

export function saveTheme(id: Theme['id'], storage?: Omit<LocalPreference, 'getItem'>) {
  try {
    const local = storage ?? window.localStorage
    const theme = resolveTheme(id)
    if (theme === defaultTheme) local.removeItem(themeKey)
    else local.setItem(themeKey, theme.id)
    return true
  } catch {
    return false
  }
}

export function applyTheme(id: Theme['id']) {
  const theme = resolveTheme(id)
  if (typeof document !== 'undefined') {
    const root = document.documentElement
    root.dataset.theme = theme.id
    root.style.setProperty('--accent', theme.color)
  }
  return theme
}
