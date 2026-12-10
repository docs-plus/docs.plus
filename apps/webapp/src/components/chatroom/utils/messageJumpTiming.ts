/** Keep in sync with `--motion-flash-hold` in _entry.scss and `.msg_card--flash` in globals.scss */
export const MESSAGE_HIGHLIGHT_MS = 2200

export const MESSAGE_FLASH_AFTER_SMOOTH_SCROLL_MS = 400
export const MESSAGE_FLASH_AFTER_INSTANT_SCROLL_MS = 250

const MESSAGE_FLASH_MOUNT_OBSERVE_MS = 1500
const MESSAGE_FEED_SELECTOR = '.message-feed'

export type GenerationGate = {
  isActive: (ticket: number) => boolean
  runAfter: (delayMs: number, fn: () => void) => number
  invalidate: () => void
}

export function createGenerationGate(): GenerationGate {
  let generation = 0
  let timer: number | null = null

  const clearTimer = () => {
    if (timer !== null) {
      window.clearTimeout(timer)
      timer = null
    }
  }

  return {
    isActive(ticket: number): boolean {
      return ticket === generation
    },
    runAfter(delayMs: number, fn: () => void): number {
      clearTimer()
      const ticket = ++generation
      timer = window.setTimeout(() => {
        timer = null
        if (ticket !== generation) return
        fn()
      }, delayMs)
      return ticket
    },
    invalidate(): void {
      generation++
      clearTimer()
    }
  }
}

export type MessageFlashScheduler = {
  schedule: (flash: (id: string) => void, messageId: string, delayMs: number) => void
  invalidate: () => void
}

const defaultFeedEl = (): HTMLElement | null =>
  document.querySelector<HTMLElement>(MESSAGE_FEED_SELECTOR)

/**
 * Per-window message flash scheduler scoped to a feed container and isolated generation gate
 * so multi-window Floating Chat instances never collide on a shared timer or DOM lookup.
 */
export function createMessageFlashScheduler(
  getFeedEl: () => HTMLElement | null = defaultFeedEl
): MessageFlashScheduler {
  const gate = createGenerationGate()
  let cancelActiveWatch: (() => void) | null = null

  const findMessageCardInFeed = (messageId: string): Element | null => {
    const feed = getFeedEl()
    return feed?.querySelector(`[data-msg-id="${CSS.escape(messageId)}"]`) ?? null
  }

  const watchFeedForMount = (messageId: string, ticket: number, fn: () => void): void => {
    if (!gate.isActive(ticket)) return
    const feed = getFeedEl()
    if (!feed) return
    if (findMessageCardInFeed(messageId)) {
      fn()
      return
    }

    let stopped = false
    const stop = () => {
      if (stopped) return
      stopped = true
      observer.disconnect()
      window.clearTimeout(timer)
      if (cancelActiveWatch === stop) cancelActiveWatch = null
    }
    cancelActiveWatch?.()
    cancelActiveWatch = stop

    const tryRun = () => {
      if (stopped || !gate.isActive(ticket)) {
        stop()
        return
      }
      if (findMessageCardInFeed(messageId)) {
        stop()
        fn()
      }
    }

    const observer = new MutationObserver(tryRun)
    observer.observe(feed, { childList: true, subtree: true })
    const timer = window.setTimeout(stop, MESSAGE_FLASH_MOUNT_OBSERVE_MS)
  }

  return {
    schedule(flash, messageId, delayMs) {
      cancelActiveWatch?.()
      const ticket = gate.runAfter(delayMs, () => {
        watchFeedForMount(messageId, ticket, () => flash(messageId))
      })
    },
    invalidate() {
      gate.invalidate()
      cancelActiveWatch?.()
    }
  }
}

export const highlightClearGate = createGenerationGate()
