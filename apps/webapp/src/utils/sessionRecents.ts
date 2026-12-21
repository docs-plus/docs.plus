/**
 * Bounded, deduplicated, most-recent-first in-memory session list (zero `localStorage`,
 * zero React/TipTap/Supabase dependencies).
 */

export interface SessionRecents {
  record: (id: string) => void
  list: () => readonly string[]
  reset: () => void
}

export function createSessionRecents(maxSize = 3): SessionRecents {
  const limit = Math.max(0, Math.floor(maxSize))
  let items: string[] = []

  return {
    record(id: string): void {
      if (!id || limit === 0) return
      items = [id, ...items.filter((existing) => existing !== id)].slice(0, limit)
    },
    list(): readonly string[] {
      return items
    },
    reset(): void {
      items = []
    }
  }
}
