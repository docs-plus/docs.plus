const DAY_MS = 24 * 60 * 60 * 1000

/**
 * A missing or unparseable stamp is no Last left, and the caller then falls back
 * to the wider window. That widens the window rather than costing the reader
 * updates, which is the safe direction for a fact this cannot read.
 */
export function parseLastVisitStamp(raw: string | null | undefined): Date | null {
  if (!raw) return null
  const at = new Date(raw)
  return Number.isNaN(at.getTime()) ? null : at
}

/**
 * Clamps a change-window start to the retention floor (when pruning is enabled)
 * and never past `now`. Shared by the change digest and MCP `get_changes` (#345).
 */
export function clampChangeWindowStart(start: Date, now: Date, retentionDays: number): Date {
  // 0 disables pruning entirely (env.schema.ts), so there is no floor to clamp to.
  const floor =
    retentionDays > 0 ? now.getTime() - retentionDays * DAY_MS : Number.NEGATIVE_INFINITY
  // A clock-skewed future visit would give compute a baseline newer than its own
  // head, so the window never starts after it ends.
  return new Date(Math.min(Math.max(start.getTime(), floor), now.getTime()))
}
