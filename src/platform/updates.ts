export type UpdateSnapshot = {
  current: string
  kind: 'setup' | 'portable' | 'manual'
  phase: 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'ready' | 'installing' | 'error'
  version?: string
  notes?: string
  verified?: boolean
  total?: number
  received?: number
  error?: 'network' | 'invalid' | 'signature' | 'integrity' | 'storage' | 'launch' | 'portable'
}
export type UpdateBridge = {
  snapshot(): Promise<UpdateSnapshot>
  onChange(listener: (snapshot: UpdateSnapshot) => void): () => void
  check(): Promise<UpdateSnapshot>
  cancel(): Promise<UpdateSnapshot>
  download(): Promise<UpdateSnapshot>
  reveal(): Promise<UpdateSnapshot>
  openReleases(): Promise<void>
  requestInstall(): Promise<'busy' | 'cancel' | 'failed' | 'started'>
}
