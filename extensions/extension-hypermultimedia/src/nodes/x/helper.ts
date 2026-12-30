import { HTMLSanitizer } from '../../utils/sanitizeHtml'

/** Matches x.com / twitter.com status URLs, including share params like `?s=20`;
 * the (?=\s|$) boundary lets bare mid-sentence URLs match without eating trailing text. */
export const X_URL_REGEX_GLOBAL =
  /(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x\.com|twitter\.com)\/[A-Za-z0-9_]{1,15}\/status\/[0-9]+(?:[/?#][^\s]*)?(?=\s|$)/gi

const X_OEMBED_HREF_HOSTS = ['x.com', 'twitter.com'] as const

/** Canonical `https://x.com/{user}/status/{id}` or null when not a status URL. */
export function normalizeXUrl(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null

  try {
    const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
    const parsed = new URL(withProtocol)
    const host = parsed.hostname.replace(/^www\./i, '').replace(/^mobile\./i, '')
    if (host !== 'x.com' && host !== 'twitter.com') return null

    const match = parsed.pathname.match(/^\/([A-Za-z0-9_]{1,15})\/status\/([0-9]+)\/?$/i)
    if (!match) return null

    return `https://x.com/${match[1]}/status/${match[2]}`
  } catch {
    return null
  }
}

export function isValidXUrl(url: string): boolean {
  return normalizeXUrl(url) !== null
}

interface TwttrWidgets {
  load: (element: HTMLElement) => void
}

interface Twttr {
  widgets: TwttrWidgets
}

// No `declare global` Window augmentation: the shipped .d.ts must not mutate
// consumers' Window type or collide with their own `twttr` declarations.
const getTwttr = (): Twttr | undefined => (window as Window & { twttr?: Twttr }).twttr

const X_SCRIPT_POLL_MS = 200
const X_SCRIPT_TIMEOUT_MS = 10_000
const X_LAYOUT_TIMEOUT_MS = 8_000
const X_LAYOUT_MIN_HEIGHT_PX = 50
const X_LAYOUT_STABLE_FRAMES = 2

function hasRenderableXEmbed(wrapper: HTMLElement): boolean {
  const blockquote = wrapper.querySelector('blockquote.twitter-tweet')
  if (blockquote) {
    const href = blockquote.querySelector('a')?.getAttribute('href') ?? ''
    if (normalizeXUrl(href)) return true
  }
  return wrapper.querySelector('iframe') != null
}

function measureEmbedHeight(element: HTMLElement): number {
  return Math.max(
    Math.ceil(element.scrollHeight),
    Math.ceil(element.getBoundingClientRect().height)
  )
}

interface XEmbedHeightSyncOptions {
  /** Reserved shell height before the widget reports a real size. */
  minHeight: number
  /** When true, host uses fluid/auto height and only min-height tracks growth. */
  isFluid?: () => boolean
}

/** Tracks widget layout until dispose — pending fixed height, then fluid min-height. */
export function watchXEmbedHeight(
  wrapper: HTMLElement,
  host: HTMLElement,
  options: XEmbedHeightSyncOptions
): () => void {
  const apply = (height: number) => {
    const floor = Math.max(options.minHeight, height)
    if (options.isFluid?.()) {
      host.style.minHeight = `${floor}px`
      return
    }
    host.style.height = `${floor}px`
  }

  const measure = () => {
    const h = measureEmbedHeight(wrapper)
    if (h > 0) apply(h)
  }

  const ro = new ResizeObserver(measure)
  ro.observe(wrapper)
  const mo = new MutationObserver(measure)
  mo.observe(wrapper, { childList: true, subtree: true, attributes: true })
  measure()

  return () => {
    ro.disconnect()
    mo.disconnect()
  }
}

function delayMs(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const id = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      window.clearTimeout(id)
      resolve()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

async function resolveXEmbedMeasureTarget(
  wrapper: HTMLElement,
  signal?: AbortSignal
): Promise<HTMLElement> {
  const deadline = Date.now() + 6_000
  while (Date.now() < deadline) {
    if (signal?.aborted) return wrapper
    const iframe = wrapper.querySelector('iframe')
    if (iframe instanceof HTMLIFrameElement) return iframe
    await delayMs(100, signal)
  }
  return wrapper
}

async function waitForStableSize(element: HTMLElement, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return

  await new Promise<void>((resolve) => {
    let lastHeight = 0
    let stableFrames = 0
    let finished = false

    const finish = () => {
      if (finished) return
      finished = true
      ro.disconnect()
      window.clearTimeout(timeoutId)
      signal?.removeEventListener('abort', finish)
      resolve()
    }

    const timeoutId = window.setTimeout(finish, X_LAYOUT_TIMEOUT_MS)

    const ro = new ResizeObserver(() => {
      const h = Math.ceil(element.getBoundingClientRect().height)
      if (h < X_LAYOUT_MIN_HEIGHT_PX) return
      if (h === lastHeight) {
        stableFrames++
        if (stableFrames >= X_LAYOUT_STABLE_FRAMES) finish()
      } else {
        lastHeight = h
        stableFrames = 0
      }
    })

    ro.observe(element)
    signal?.addEventListener('abort', finish, { once: true })
  })
}

async function waitForXEmbedStable(wrapper: HTMLElement, signal?: AbortSignal): Promise<void> {
  const target = await resolveXEmbedMeasureTarget(wrapper, signal)
  await waitForStableSize(target, signal)
}

const X_SCRIPT_SRC = 'https://platform.twitter.com/widgets.js'

function getOrAddXScript(): HTMLScriptElement | null {
  const existing = document.querySelector<HTMLScriptElement>(`script[src="${X_SCRIPT_SRC}"]`)
  // The host page may bring its own `twttr` from another tag.
  if (existing || getTwttr()) return existing

  const script = document.createElement('script')
  script.src = X_SCRIPT_SRC
  script.async = true
  // A failed tag never loads again. Without it, the next post can add a new one.
  script.addEventListener('error', () => script.remove())
  document.head.append(script)
  return script
}

function loadXScript(signal?: AbortSignal): Promise<Twttr> {
  if (signal?.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'))

  const ready = getTwttr()
  if (ready?.widgets) return Promise.resolve(ready)

  const script = getOrAddXScript()

  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearInterval(pollId)
      clearTimeout(timeoutId)
      signal?.removeEventListener('abort', onAbort)
      script?.removeEventListener('load', resolveIfReady)
      script?.removeEventListener('error', onError)
    }
    const fail = (error: Error) => {
      cleanup()
      reject(error)
    }
    const resolveIfReady = () => {
      const twttr = getTwttr()
      if (!twttr?.widgets) return
      cleanup()
      resolve(twttr)
    }
    const onAbort = () => fail(new DOMException('Aborted', 'AbortError'))
    const onError = () => fail(new Error('Failed to load X widgets script'))

    const pollId = setInterval(resolveIfReady, X_SCRIPT_POLL_MS)
    const timeoutId = setTimeout(
      () => fail(new Error('X widgets script timed out')),
      X_SCRIPT_TIMEOUT_MS
    )
    signal?.addEventListener('abort', onAbort, { once: true })
    script?.addEventListener('load', resolveIfReady)
    script?.addEventListener('error', onError)
  })
}

function sanitizeXEmbedHtml(html: string): string {
  return HTMLSanitizer.sanitize(html, { hrefHosts: X_OEMBED_HREF_HOSTS })
}

/** Minimal blockquote widgets.js needs when oEmbed is empty or scrubbed away. */
function seedXEmbedMarkup(wrapper: HTMLElement, params: Record<string, string | number>): void {
  if (hasRenderableXEmbed(wrapper)) return

  const url = normalizeXUrl(String(params.url ?? ''))
  if (!url) return

  wrapper.replaceChildren()
  const blockquote = document.createElement('blockquote')
  blockquote.className = 'twitter-tweet'
  // widgets.js reads these attributes when oEmbed cannot supply its own markup.
  for (const [parameter, attribute] of [
    ['theme', 'data-theme'],
    ['maxwidth', 'data-width'],
    ['lang', 'data-lang'],
    ['align', 'data-align']
  ]) {
    if (params[parameter] != null) blockquote.setAttribute(attribute, String(params[parameter]))
  }
  blockquote.dataset.dnt = params.dnt === 0 ? 'false' : 'true'
  if (params.hide_media) blockquote.dataset.cards = 'hidden'
  if (params.hide_thread) blockquote.dataset.conversation = 'none'
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.textContent = url
  blockquote.append(anchor)
  wrapper.append(blockquote)
}

async function fetchOEmbedHtml(
  params: Record<string, string | number>,
  signal?: AbortSignal
): Promise<string> {
  const urlParams = new URLSearchParams(
    Object.entries(params).map(([key, value]) => [key, String(value)])
  )
  const urlWithParams = `https://publish.x.com/oembed?${urlParams.toString()}`

  const response = await fetch(urlWithParams, { signal })

  if (!response.ok) {
    throw new Error('Failed to fetch oEmbed HTML')
  }

  const data = (await response.json()) as { html?: string }
  return data.html ?? ''
}

/** Returns true when the wrapper has embed markup after oEmbed and/or widgets.js. */
export async function mountXEmbed(
  wrapper: HTMLDivElement,
  params: Record<string, string | number>,
  signal?: AbortSignal
): Promise<boolean> {
  if (signal?.aborted) return false

  try {
    const html = await fetchOEmbedHtml(params, signal)
    if (signal?.aborted) return false
    wrapper.innerHTML = sanitizeXEmbedHtml(html)
  } catch {
    // oEmbed may fail; fall back to a blockquote seed for widgets.js.
  }

  seedXEmbedMarkup(wrapper, params)

  if (signal?.aborted) return false

  try {
    const twttr = await loadXScript(signal)
    if (signal?.aborted) return false
    twttr.widgets.load(wrapper)
    await waitForXEmbedStable(wrapper, signal)
  } catch {
    if (signal?.aborted) return false
    return hasRenderableXEmbed(wrapper)
  }

  if (signal?.aborted) return false
  return hasRenderableXEmbed(wrapper)
}
