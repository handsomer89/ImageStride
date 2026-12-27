import { useEffect, useRef, useState } from 'react'
import { loadHub, type HubKind } from '../../core/hub'
import { hubSources, type HubSources } from '../../core/hubSources'

type Directory = {
  source: string
  value?: Awaited<ReturnType<typeof loadHub>>
  pending?: boolean
  error?: string
}

// Only the two built-in mirrors share the four-part official code namespace.
export const isOfficialSource = (id?: string) => id === 'official' || id === 'cloudflare'
export const defaultSource = 'cloudflare'

export function useHubDirectory(kind: HubKind, pinned?: string) {
  const [settings, setSettings] = useState<HubSources>()
  const [switching, switchSource] = useState(false)
  const [sourceError, warn] = useState('')
  const [directory, setDirectory] = useState<Directory>()
  const [revision, retry] = useState(0)
  const lastRevision = useRef(0)
  const model = kind === 'model'
  // Wait for persisted choices before resolving any code or reading a catalog.
  const preferred = settings && (settings.active[kind] ?? defaultSource)
  const official = isOfficialSource(preferred) ? preferred : 'official'
  const selected = model ? 'official' : pinned === 'official' ? official : (pinned ?? preferred)
  const match = settings?.sources.find((s) => s.id === selected)
  const source = model ? 'official' : match?.id
  const current = source && directory?.source === source ? directory : undefined
  const missing = !model && !!settings && !match

  useEffect(() => {
    if (model || source) return
    let live = true
    warn('')
    hubSources()
      .then((data) => {
        if (live) setSettings(data)
      })
      .catch((e) => {
        if (live) warn(e instanceof Error ? e.message : '无法读取共享库来源。')
      })
    return () => {
      live = false
    }
  }, [model, source, revision])

  useEffect(() => {
    const refresh = lastRevision.current !== revision
    lastRevision.current = revision
    if (!source) return
    let live = true
    setDirectory((old) => ({ source, value: old?.source === source ? old.value : undefined, pending: true }))
    loadHub(refresh, kind, source)
      .then((value) => {
        if (live) setDirectory({ source, value })
      })
      .catch((e) => {
        const error = e instanceof Error ? e.message : '无法加载共享库，请重试。'
        if (live) setDirectory((old) => ({ source, value: old?.value, error }))
      })
    return () => {
      live = false
    }
  }, [kind, source, revision])

  async function change(id: string) {
    if (kind === 'model' || switching) return false
    switchSource(true)
    warn('')
    try {
      const data = await hubSources(
        id === defaultSource ? { action: 'reset', kind } : { action: 'activate', kind, id },
      )
      setSettings(data)
      return true
    } catch (e) {
      warn(e instanceof Error ? e.message : '无法切换来源，请重试。')
      return false
    } finally {
      switchSource(false)
    }
  }

  return {
    sources: settings?.sources ?? [],
    preferred,
    selected,
    source,
    missing,
    switching,
    change,
    sourceError,
    catalog: current?.value,
    failure: current?.error,
    loading: switching || (source ? !current || !!current.pending : !missing && !sourceError),
    refresh: () => {
      warn('')
      retry((n) => n + 1)
    },
  }
}
