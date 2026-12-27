import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { X } from 'lucide-react'
import type { Preset } from '../../core/model'
import {
  keywordLengthLimit,
  keywordLimit,
  keywordSeparators,
  normalizeKeywords,
  suggestKeywords,
} from '../../core/presets/keywords'
import './keywordEditor.css'

// Absence means an older recipe can use suggestions. An explicit [] must
// survive a second export, including repeated edits of an item in a pack.
export function exportKeywords(preset: Preset, folder?: string) {
  return preset.keywords === undefined ? suggestKeywords(preset, folder) : normalizeKeywords(preset.keywords)
}

const includes = (words: string[], word: string) => words.some((w) => w.toLowerCase() === word.toLowerCase())

function issue(word: string, words: string[]) {
  if (!word || includes(words, word)) return ''
  if (words.length === keywordLimit) return '最多 ' + keywordLimit + ' 个关键词，请先移除一个。'
  if ([...word].length > keywordLengthLimit) return '每个关键词最多 ' + keywordLengthLimit + ' 个字符。'
  if (!normalizeKeywords(word).length) return '请去掉链接、路径或特殊符号。'
  return ''
}

export function useKeywordEditor(preset: Preset, folder?: string, local = false) {
  const id = useId()
  const field = useRef<HTMLInputElement>(null)
  const composing = useRef(false)
  const suggestions = useMemo(() => suggestKeywords(preset, folder), [preset, folder])
  const [saved, setSaved] = useState(() =>
    preset.keywords !== undefined ? normalizeKeywords(preset.keywords) : local ? undefined : suggestions,
  )
  const [draft, type] = useState('')
  const [warning, warn] = useState('')
  const tags = saved ?? []
  // A click on Save must include a valid last word even without a final comma.
  const value = draft ? normalizeKeywords([...tags, draft]) : saved
  const error = issue(draft, tags)
  const available = suggestions.filter((word) => !includes(tags, word))
  const matches = available.filter((word) => word.toLowerCase().includes(draft.toLowerCase())).slice(0, 4)

  // Long tags may fill several rows. Keep the caret, not the whole dialog,
  // in view when a paste wraps or Backspace removes the last chip.
  useLayoutEffect(() => {
    const input = field.current
    if (!input || input.ownerDocument.activeElement !== input) return
    const box = input.parentElement!
    box.scrollTop = box.scrollHeight
  }, [saved])

  function enter(raw: string, commit = false) {
    if (composing.current) return type(raw)
    const parts = raw.split(keywordSeparators)
    const pending = commit ? '' : parts.pop()!
    const words = parts.filter(Boolean)
    type(pending)
    warn('')
    if (!words.length) return
    const next = normalizeKeywords([...tags, ...words])
    const skipped = words.find((word) => !includes(next, word))
    if (skipped) warn('已跳过无效或超限的关键词。' + issue(skipped, next))
    if (next.length !== tags.length) setSaved(next)
  }
  function replace(words: string[]) {
    setSaved(normalizeKeywords(words))
    type('')
    warn('')
    field.current?.focus({ preventScroll: true })
  }
  function remove(index: number) {
    setSaved(tags.filter((_, i) => i !== index))
    warn('')
    field.current?.focus({ preventScroll: true })
  }
  const input = (
    <div className="lb-keywords">
      <div className="lb-keywords-heading">
        <label htmlFor={id}>关键词</label>
        <small>
          {value?.length ?? 0} / {keywordLimit}{!local && ' · 随文件分享'}
        </small>
        <button
          type="button"
          aria-label="添加建议关键词"
          title="根据预设名称、分类和效果补充关键词"
          disabled={!available.length || value?.length === keywordLimit || !!error}
          onClick={() => replace([...(value ?? []), ...available])}
        >
          添加建议
        </button>
        <button
          type="button"
          aria-label="清空关键词"
          disabled={saved?.length === 0 && !draft}
          onClick={() => replace([])}
        >
          清空
        </button>
      </div>
      <div className="lb-keyword-box">
        {tags.map((word, index) => (
          <button
            key={word}
            type="button"
            aria-label={'移除关键词「' + word + '」'}
            title={'移除「' + word + '」'}
            onClick={() => remove(index)}
          >
            {word}
            <X size={12} />
          </button>
        ))}
        <input
          ref={field}
          id={id}
          autoComplete="off"
          spellCheck={false}
          maxLength={512}
          value={draft}
          aria-invalid={!!error}
          aria-description={'按回车或逗号分隔，每个关键词最多 ' + keywordLengthLimit + ' 个字符'}
          placeholder={tags.length === keywordLimit ? '已达上限' : '回车或逗号分隔'}
          onCompositionStart={() => {
            composing.current = true
          }}
          onCompositionEnd={(e) => {
            composing.current = false
            enter(e.currentTarget.value)
          }}
          onChange={(e) => enter(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return
            if (e.key === 'Enter' || keywordSeparators.test(e.key)) {
              e.preventDefault()
              enter(draft, true)
            } else if (e.key === 'Backspace' && !draft && tags.length) {
              e.preventDefault()
              if (!e.repeat) remove(tags.length - 1)
            }
          }}
        />
      </div>
      {error || warning ? (
        <p className="lb-error" role="alert">{error || warning}</p>
      ) : matches.length > 0 && tags.length < keywordLimit ? (
        <div className="lb-keyword-matches">
          <span>建议</span>
          {matches.map((word) => (
            <button
              key={word}
              type="button"
              aria-label={'添加关键词「' + word + '」'}
              onClick={() => replace([...tags, word])}
            >
              {word}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
  return { input, value, invalid: !!error }
}
