export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
