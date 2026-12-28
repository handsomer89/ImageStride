import { useLayoutEffect, useSyncExternalStore } from 'react'

// Panel-local file reads may change a project after the picker has closed.
// IPC can be idle while these jobs decode or wait for an IndexedDB write.
let active = 0
const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
const pending = () => active > 0
function change(delta: number) {
  active += delta
  listeners.forEach((listener) => listener())
}

export function usePendingEdit(busy: boolean) {
  useLayoutEffect(() => {
    if (!busy) return
    change(1)
    return () => change(-1)
  }, [busy])
}

export function useHasPendingEdit() {
  return useSyncExternalStore(subscribe, pending)
}
