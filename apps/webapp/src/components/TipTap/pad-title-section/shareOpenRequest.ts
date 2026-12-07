type ShareOpenListener = () => void

let openShareHandler: ShareOpenListener | null = null

/** Cross-surface bridge so DocumentAccessWell can open the PadTitle SharePopover. */
export const shareOpenRequest = {
  canRequest: (): boolean => openShareHandler !== null,
  request: (): void => {
    openShareHandler?.()
  },
  subscribe: (handler: ShareOpenListener): (() => void) => {
    openShareHandler = handler
    return () => {
      if (openShareHandler === handler) openShareHandler = null
    }
  }
}
