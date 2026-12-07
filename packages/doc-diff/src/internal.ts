export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/** Clamps a heading level to 1..6 so malformed snapshots cannot nest arbitrarily deep. */
export const readHeadingLevel = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.min(6, Math.max(1, Math.trunc(value)))
    : 1
