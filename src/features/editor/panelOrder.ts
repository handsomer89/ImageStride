// Normalise saved names against this build, including panels hidden on the web.
// A new panel remains discoverable even in a workspace saved before its release.
export function panelOrder<T extends string>(names: readonly T[], saved?: readonly string[]) {
  const available = new Set(names)
  const result: T[] = []
  if (Array.isArray(saved))
    for (const name of saved) {
      if (available.delete(name)) result.push(name)
    }
  return result.concat([...available])
}

// Only visible slots move. A desktop-only category keeps its own place when
// an order is edited in a workspace with fewer categories.
export function movePanel<T extends string>(all: T[], visible: readonly T[], from: number, to: number) {
  if (from === to || !visible[from] || !visible[to]) return all
  const next = visible.slice()
  next.splice(to, 0, ...next.splice(from, 1))
  if (all.length === visible.length) return next
  let index = 0
  return all.map((name) => (visible.includes(name) ? next[index++] : name))
}

type Bounds = { left: number; right: number; top: number; bottom: number }

export function railTarget(
  x: number,
  y: number,
  rail: Bounds,
  buttons: readonly Pick<Bounds, 'top' | 'bottom'>[],
) {
  // Allow a little horizontal drift when dragging along the window edge.
  if (x < rail.left - 20 || x > rail.right + 20 || y < rail.top - 12 || y > rail.bottom + 12) return -1
  for (let i = 1; i < buttons.length; i++) if (y < (buttons[i - 1].bottom + buttons[i].top) / 2) return i - 1
  return buttons.length - 1
}
