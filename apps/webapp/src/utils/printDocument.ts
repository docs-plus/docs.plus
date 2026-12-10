const PRINT_MEDIA_TIMEOUT_MS = 2500

let printInFlight = false

/**
 * Switches lazy pad images and iframes to eager loading so Safari/WebKit print
 * snapshots include off-screen media, then waits for image decode up to a cap.
 */
export async function eagerLoadPadMedia(
  root: ParentNode = document,
  timeoutMs = PRINT_MEDIA_TIMEOUT_MS
): Promise<void> {
  const imgs = new Set<HTMLImageElement>()

  root
    .querySelectorAll<HTMLImageElement | HTMLIFrameElement>(
      '.ProseMirror img[loading="lazy"], .ProseMirror iframe[loading="lazy"]'
    )
    .forEach((el) => {
      el.setAttribute('loading', 'eager')
      if (el.tagName === 'IMG') {
        const img = el as HTMLImageElement
        img.decoding = 'sync'
        imgs.add(img)
      }
    })

  // Also settle any already-eager pad images that have not finished decoding yet.
  root.querySelectorAll<HTMLImageElement>('.ProseMirror img').forEach((img) => {
    if (!img.complete || img.naturalWidth === 0) {
      img.decoding = 'sync'
      imgs.add(img)
    }
  })

  if (imgs.size === 0) return

  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      Promise.all([...imgs].map((img) => img.decode().catch(() => undefined))),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs)
      })
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/** Eager-loads pad media and opens the browser print dialog once images decode. */
export async function printPadDocument(): Promise<void> {
  if (printInFlight) return
  printInFlight = true
  try {
    await eagerLoadPadMedia()
    window.print()
  } finally {
    printInFlight = false
  }
}

/**
 * Registers `beforeprint` and `Mod+P` listeners for a mounted document page.
 * Returns an unsubscribe callback for React effect cleanup.
 */
export function registerPadPrintListeners(): () => void {
  const onBeforePrint = () => {
    void eagerLoadPadMedia()
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      !(event.metaKey || event.ctrlKey) ||
      event.altKey ||
      event.shiftKey ||
      event.key.toLowerCase() !== 'p'
    ) {
      return
    }
    event.preventDefault()
    void printPadDocument()
  }
  window.addEventListener('beforeprint', onBeforePrint)
  window.addEventListener('keydown', onKeyDown)
  return () => {
    window.removeEventListener('beforeprint', onBeforePrint)
    window.removeEventListener('keydown', onKeyDown)
  }
}
