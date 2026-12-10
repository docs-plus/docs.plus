export function setsEqual<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): boolean {
  if (a === b) return true
  if (a.size !== b.size) return false
  for (const item of a) {
    if (!b.has(item)) return false
  }
  return true
}

export function setsDiffer<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): boolean {
  return !setsEqual(a, b)
}
