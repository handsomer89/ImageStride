'use strict'

// The main process never reads browser storage. The editor supplies its
// language after startup and on each switch, before opening the next dialog.
const en = {
  ...require('../src/i18n/en/models.json'),
  ...require('../src/i18n/en/platformAI.json'),
  ...require('../src/i18n/en/platformGeneration.json'),
  ...require('../src/i18n/en/platformUpdates.json'),
  ...require('./locales/en-US.json'),
}
let locale = 'zh-CN'
function setLanguage(value) {
  locale = value === 'en-US' ? 'en-US' : 'zh-CN'
}
function language() {
  return locale
}
function tr(key, ...args) {
  const text = locale === 'en-US' && Object.hasOwn(en, key) ? en[key] : key
  if (!args.length) return text
  // Insert paths and names literally, even if they look like catalog entries,
  // dollar substitutions or placeholders. Only the template is interpreted.
  return text.replace(/\{(\d+)(:s)?\}/g, (_, index, suffix) => {
    const value = args[index]
    if (suffix) return value === 1 ? '' : 's'
    return typeof value === 'number' ? value.toLocaleString(locale) : String(value)
  })
}

module.exports = { language, setLanguage, tr }
