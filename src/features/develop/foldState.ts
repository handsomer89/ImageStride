const groups = ['RAW 影调', '白平衡', '光线', '颜色', '细节 · 降噪', '超清放大', '效果', '滤镜 · LUT'] as const
export type DevelopFold = (typeof groups)[number]
export type Expanded = Partial<Record<DevelopFold, boolean>>

// Store only the visible group names. A project can move between JPEG and RAW
// photographs without losing the RAW-only choice while that heading is hidden.
export function foldPreferences(storage: () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>) {
  const pending = new Map<string, Expanded>()
  const key = (id: string) => 'imagestride.develop.folds.v1.' + id
  return {
    read(id: string): Expanded {
      const local = pending.get(id)
      if (local) return local
      try {
        const raw = storage().getItem(key(id))
        if (!raw || raw.length > 512) return {}
        const saved: unknown = JSON.parse(raw)
        if (Array.isArray(saved))
          return Object.fromEntries(groups.filter((g) => saved.includes(g)).map((g) => [g, true]))
      } catch {
        // A missing or damaged preference never prevents opening a project.
      }
      return {}
    },
    save(id: string, state: Expanded) {
      const open = groups.filter((g) => state[g])
      try {
        if (open.length) storage().setItem(key(id), JSON.stringify(open))
        else storage().removeItem(key(id))
        pending.delete(id)
      } catch {
        // Keep changes for this session when storage is unavailable or full.
        pending.set(id, state)
      }
    },
  }
}
