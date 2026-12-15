import type {
  BrowserFullscreenController,
  BrowserFullscreenReleaseOptions,
  FullscreenDocument,
  FullscreenElementTarget,
  FullscreenOwner
} from './types'

// A projector in a dark room needs a dark screen. The high-contrast theme is tuned for projection.
export const PRESENT_THEMES = { light: 'docsplus', dark: 'docsplus-dark-hc' } as const

/**
 * Coordinates browser fullscreen ownership across desktop features (`'full-read'` and `'present-qr'`).
 * - Owner-scoped exit: releasing an owner that did not acquire fullscreen is a strict no-op.
 * - In-flight abort safety: releasing while `requestFullscreen()` is pending exits on resolve.
 * - Zero global state leaks: pass a fake `doc` in tests instead of mutating `document`.
 */
export function createBrowserFullscreenController(
  docOverride?: FullscreenDocument | null
): BrowserFullscreenController {
  let activeOwner: FullscreenOwner | null = null
  let pendingOwner: FullscreenOwner | null = null
  let pendingGeneration = 0

  const resolveDoc = (): FullscreenDocument | null => {
    if (docOverride !== undefined) return docOverride
    return typeof document !== 'undefined' ? document : null
  }

  const acquire = (
    owner: FullscreenOwner,
    element?: FullscreenElementTarget | null
  ): Promise<boolean> => {
    const doc = resolveDoc()
    if (!doc || doc.fullscreenElement || pendingOwner !== null) {
      return Promise.resolve(false)
    }

    const target = element ?? doc.documentElement
    if (!target || typeof target.requestFullscreen !== 'function') {
      return Promise.resolve(false)
    }

    pendingOwner = owner
    const generation = ++pendingGeneration

    return Promise.resolve(target.requestFullscreen()).then(
      () => {
        if (pendingGeneration === generation && pendingOwner === owner) {
          pendingOwner = null
          activeOwner = owner
          return true
        }

        // Released while requestFullscreen() was still in flight: unwind fullscreen cleanly
        // unless another owner took over in the meantime.
        if (
          activeOwner === null &&
          pendingOwner === null &&
          doc.fullscreenElement &&
          typeof doc.exitFullscreen === 'function'
        ) {
          doc.exitFullscreen().catch(() => {})
        }
        return false
      },
      () => {
        if (pendingGeneration === generation && pendingOwner === owner) {
          pendingOwner = null
          if (activeOwner === owner) activeOwner = null
        }
        return false
      }
    )
  }

  const release = (
    owner: FullscreenOwner,
    options: BrowserFullscreenReleaseOptions = {}
  ): Promise<void> => {
    const owned = activeOwner === owner || pendingOwner === owner
    if (!owned) return Promise.resolve()

    if (activeOwner === owner) activeOwner = null
    if (pendingOwner === owner) pendingOwner = null
    pendingGeneration += 1

    const doc = resolveDoc()
    if (
      !options.skipBrowserExit &&
      doc &&
      doc.fullscreenElement &&
      typeof doc.exitFullscreen === 'function'
    ) {
      return Promise.resolve(doc.exitFullscreen()).catch(() => {})
    }

    return Promise.resolve()
  }

  const owns = (owner: FullscreenOwner): boolean => activeOwner === owner || pendingOwner === owner

  const isActive = (): boolean => Boolean(resolveDoc()?.fullscreenElement)

  return { acquire, release, owns, isActive }
}

/** Shared desktop browser fullscreen controller for Read full screen and Present QR. */
export const browserFullscreen: BrowserFullscreenController = createBrowserFullscreenController()
