import { tr } from '../../i18n/index'
import { useEffect, useLayoutEffect, useReducer, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { LoaderCircle, MinusCircle, PlusCircle, Redo2, RotateCcw, ShieldCheck, Undo2, X } from 'lucide-react'
import { hasGarment, type GarmentEdit } from '../../engine/garment'
import { protectHeldObject, type ObjectProtection } from '../../engine/garment/objectGuard'
import type { Landmarks } from '../../engine/portrait/types'
import { selectObject } from '../../engine/masks/objectSelection'
import { guardPoints, guardQueue, maxGuardPoints, noGuardPoints, type GuardPrediction } from './guardPoints'
import ObjectGuardView, { type GuardView } from './ObjectGuardView'
import './objectGuard.css'

type Props = {
  source: HTMLCanvasElement
  garment: GarmentEdit
  gpu: boolean
  landmarks?: Landmarks
  onApply: (result: GarmentEdit) => void
  onClose: () => void
}
const modes = [
  ['mask', '选区'],
  ['before', '保护前'],
  ['after', '保护后'],
] as const
export default function ObjectGuardDialog({ source, garment, landmarks, gpu, onApply, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [initial] = useState({ source, garment, landmarks })
  const stable = initial.source === source && initial.garment === garment && initial.landmarks === landmarks
  const [adding, setAdding] = useState(true)
  const [mode, display] = useState<GuardView>('mask')
  const [{ previous, current, future }, dispatch] = useReducer(guardPoints, noGuardPoints)
  const [result, receive] = useState<GuardPrediction<ObjectProtection>>()
  const queue = useRef<ReturnType<typeof guardQueue<ObjectProtection>> | null>(null)
  const latest = stable && result?.points === current ? result : undefined
  const preview = latest?.protection
  const busy = stable && current.length > 0 && !latest
  const changed = preview?.edit
  const showMode = changed ? mode : 'mask'
  const canSubtract = !!current.length

  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    node.querySelector('canvas')?.focus()
    return () => node.close()
  }, [])
  useLayoutEffect(() => {
    const current = document.activeElement
    if (!current || current === document.body || current.matches(':disabled'))
      dialog.current?.querySelector('canvas')?.focus()
  })
  useEffect(() => {
    if (!stable) return
    const requests = guardQueue(async (points, signal) => {
      const object = await selectObject(source, points, gpu, signal)
      return protectHeldObject(garment, object, landmarks)
    }, receive)
    queue.current = requests
    return () => {
      requests.close()
      queue.current = null
    }
  }, [stable, source, garment, landmarks, gpu])
  useEffect(() => {
    queue.current?.update(busy ? current : undefined)
  }, [current, busy, source, garment, landmarks, gpu])

  function prompt(action: Parameters<typeof guardPoints>[1]) {
    if (typeof action === 'object' && !action.positive && !canSubtract) return
    if (action === 'reset' || (action === 'undo' && current.length <= 1)) setAdding(true)
    dispatch(action)
    display('mask')
  }
  function key(event: KeyboardEvent<HTMLDialogElement>) {
    event.stopPropagation()
    if (event.key === 'Alt') event.preventDefault()
    if (!event.ctrlKey && !event.metaKey) return
    const key = event.key.toLowerCase()
    if (key === 'z' || key === 'y') {
      event.preventDefault()
      prompt(key === 'y' || event.shiftKey ? 'redo' : 'undo')
    }
  }
  function status() {
    if (!stable) return '照片或衣物调整已变化，请关闭后重试。'
    if (busy) return '正在本机点选物件…'
    if (latest?.error || preview?.issue) return latest?.error || preview?.issue
    if (!current.length) return '点击花束、手袋等物件内部。按住 Alt 点击可减选。'
    if (current.length >= maxGuardPoints) return '已达 24 点上限，可撤销、重选或确认。'
    if (showMode !== 'mask') return '基于原片预览，仅显示衣物调整。'
    if (!preview) return
    const ratio = (preview.fraction * 100).toFixed(1) + '%'
    return preview.fraction > 0.8
      ? tr('将排除 {0} 的衣物选区，请检查是否误选。', ratio)
      : tr('将排除 {0} 的衣物选区。可继续加选，或在误选的衣料上减选。', ratio)
  }
  return createPortal(
    <dialog
      className="gg-dialog"
      aria-label={tr('保护手持物')}
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onKeyDown={key}
      onKeyUp={(event) => event.stopPropagation()}
    >
      <header>
        <ShieldCheck size={17} />
        <strong>{tr('保护手持物')}</strong>
        <small>{tr('仅本图')}</small>
        <div className="gg-hints" role="group" aria-label={tr('点选物件')}>
          <button
            aria-pressed={adding}
            onClick={() => {
              setAdding(true)
              display('mask')
            }}
          >
            <PlusCircle size={14} />
            {tr('加选')}
          </button>
          <button
            disabled={!canSubtract}
            aria-pressed={!adding}
            onClick={() => {
              setAdding(false)
              display('mask')
            }}
          >
            <MinusCircle size={14} />
            {tr('减选')}
          </button>
          <button
            aria-label={tr('撤销选点')}
            title={tr('撤销选点 (Ctrl+Z)')}
            disabled={!previous.length}
            onClick={() => prompt('undo')}
          >
            <Undo2 size={15} />
          </button>
          <button
            aria-label={tr('重做选点')}
            title={tr('重做选点 (Ctrl+Y)')}
            disabled={!future.length}
            onClick={() => prompt('redo')}
          >
            <Redo2 size={15} />
          </button>
          <button disabled={!current.length} onClick={() => prompt('reset')}>
            <RotateCcw size={14} />
            {tr('重选')}
          </button>
          <small>
            {current.length} / {maxGuardPoints}
          </small>
        </div>
        <button aria-label={tr('关闭手持物保护')} onClick={onClose}>
          <X size={16} />
        </button>
      </header>
      <ObjectGuardView
        source={source}
        garment={garment}
        protection={preview}
        landmarks={landmarks}
        points={current}
        adding={adding}
        mode={showMode}
        onPoint={prompt}
      />
      <div className="gg-options">
        <div className="gg-legend">
          <i />
          {tr('继续修饰')}
          <i />
          {tr('保护范围')}
        </div>
        <small>{tr('滚轮缩放 · 拖动平移 · Alt 减选')}</small>
        {hasGarment(garment) && (
          <div className="garment-switch" role="group" aria-label={tr('衣物保护对照')}>
            {modes.map(([id, name]) => (
              <button
                key={id}
                aria-pressed={showMode === id}
                disabled={id !== 'mask' && !changed}
                onClick={() => display(id)}
              >
                {tr(name)}
              </button>
            ))}
          </div>
        )}
      </div>
      <footer>
        <div role="status" className={latest?.error || preview?.issue || !stable ? 'gg-warning' : ''}>
          {busy && <LoaderCircle className="mc-spin" size={15} />}
          {tr(status())}
        </div>
        <button onClick={onClose}>{tr('取消')}</button>
        <button
          className="primary"
          disabled={!changed}
          onClick={() => {
            if (changed) onApply(changed)
          }}
        >
          {tr('确定保护')}
        </button>
      </footer>
    </dialog>,
    document.body,
  )
}
