const DAY_MS = 24 * 60 * 60 * 1000

/** Missing or unparseable stamps return null so callers widen the window instead of dropping updates. */
export function parseLastVisitStamp(raw: string | null | undefined): Date | null {
  if (!raw) return null
  const at = new Date(raw)
  return Number.isNaN(at.getTime()) ? null : at
}

/** Clamps a change-window start to the retention floor and never past `now` (#345). */
export function clampChangeWindowStart(start: Date, now: Date, retentionDays: number): Date {
  // 0 disables pruning entirely (env.schema.ts), so there is no floor to clamp to.
  const floor =
    retentionDays > 0 ? now.getTime() - retentionDays * DAY_MS : Number.NEGATIVE_INFINITY
  // A clock-skewed future visit would give compute a baseline newer than its own
  // head, so the window never starts after it ends.
  return new Date(Math.min(Math.max(start.getTime(), floor), now.getTime()))
}
