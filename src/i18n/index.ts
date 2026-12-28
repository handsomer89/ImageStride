import platformAI from './en/platformAI.json' with { type: 'json' }
import platformGeneration from './en/platformGeneration.json' with { type: 'json' }
import platformUpdates from './en/platformUpdates.json' with { type: 'json' }
import app from './en/app.json' with { type: 'json' }
import preferences from './en/preferences.json' with { type: 'json' }
import tools from './en/tools.json' with { type: 'json' }
import models from './en/models.json' with { type: 'json' }
import messages from './en/messages.json' with { type: 'json' }

export const languageKey = 'imagestride.language'
export const languages = { 'zh-CN': '简体中文', 'en-US': 'English' } as const
export type Language = keyof typeof languages
export function languageOf(value: unknown): Language {
  return value === 'en-US' ? value : 'zh-CN'
}

function initialLanguage() {
  try {
    return languageOf(localStorage.getItem(languageKey))
  } catch {
    return 'zh-CN'
  }
}
let language = initialLanguage()
export const locale = () => language
export function changeLanguage(next: Language) {
  language = languageOf(next)
  try {
    localStorage.setItem(languageKey, language)
    return true
  } catch {
    return false
  }
}

const en: Record<string, string> = { ...app, ...tools, ...models, ...messages, ...preferences, ...platformAI, ...platformGeneration, ...platformUpdates }
// Format known UI shortcuts before interpolating paths, names or other user data.
const command = typeof window !== 'undefined' && (window as Window & { imageStride?: { platform?: string } }).imageStride?.platform === 'darwin'
export function shortcut(label: string, mac = command) {
  return mac ? label.replace(/Ctrl/g, '⌘') : label
}
const plurals = new Intl.PluralRules('en-US')

// Chinese source messages double as stable lookup keys. Only translate UI
// labels, never protocol fields. Substitutions are opaque, even if a file or
// project name happens to match a key or contains braces or dollar signs.
export function translate(lang: Language, key: string, ...args: unknown[]): string {
  const known = Object.hasOwn(en, key)
  const label = lang === 'en-US' && known ? en[key] : key
  const format = command && known ? shortcut(label) : label
  if (!args.length) return format
  return format.replace(/\{(\d+)(?::(s|es|ies))?\}/g, (_, i, suffix) => {
    if (!suffix) return String(args[i])
    if (plurals.select(Number(args[i])) === 'one') return suffix === 'ies' ? 'y' : ''
    return suffix
  })
}
export function tr(key: string, ...args: unknown[]): string
export function tr(key: string | undefined, ...args: unknown[]): string | undefined
export function tr(key: string | undefined, ...args: unknown[]) {
  if (typeof key !== 'string' || (language === 'zh-CN' && !args.length && !command)) return key
  if (args.length || Object.hasOwn(en, key)) return translate(language, key, ...args)
  if (language === 'zh-CN') return key
  const trimmed = key.trim()
  if (trimmed !== key && Object.hasOwn(en, trimmed)) return key.replace(trimmed, () => en[trimmed])
  return key
}

// EXIF capture times are camera-local wall times. Never shift them to the
// computer's time zone or parse an arbitrary user-supplied metadata string.
export function cameraTime(value: string) {
  if (!/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value)) return value
  const iso = value.replace(' ', 'T') + '.000Z'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime()) || date.toISOString() !== iso) return value
  return new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium',
    timeStyle: 'medium',
    timeZone: 'UTC',
  }).format(date)
}
