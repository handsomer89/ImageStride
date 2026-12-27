// Compare immutable edit trees. Unchanged image maps, patches and palettes
// usually share an object identity. Avoid serializing their base64 at every edit.
export function sameEdit(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) || Array.isArray(b))
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((value, i) => sameEdit(value, b[i]))
    )
  const left = a as Record<string, unknown>,
    right = b as Record<string, unknown>
  for (const key of Object.keys(left)) if (!sameEdit(left[key], right[key])) return false
  for (const key of Object.keys(right))
    if (right[key] !== undefined && !Object.hasOwn(left, key)) return false
  return true
}
