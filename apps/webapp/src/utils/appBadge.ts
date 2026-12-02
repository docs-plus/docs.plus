/**
 * Copies the bell count onto the installed app icon. Only desktop Chromium promises to
 * show it. Missing APIs, SSR, non-finite inputs, or rejected promises are silent no-ops.
 */
export const writeAppBadge = (count: number): void => {
  if (typeof navigator === 'undefined') return
  const safeCount = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0

  try {
    if (safeCount > 0) {
      if (typeof navigator.setAppBadge === 'function') {
        void Promise.resolve(navigator.setAppBadge(safeCount)).catch(() => {})
      }
      return
    }

    if (typeof navigator.clearAppBadge === 'function') {
      void Promise.resolve(navigator.clearAppBadge()).catch(() => {})
    }
  } catch {
    // Blocked by permissions policy or unsupported browser implementation.
  }
}
