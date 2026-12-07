const MAX_SCRUB_DEPTH = 8

/** Shared secret-token prefix for invite links (`dpi_`), email invites (`dpe_`), and transfers (`dpt_`). */
export const INVITE_SECRET_PREFIX_SOURCE = 'dp[iet]_'

// Strips #dpi_, #dpe_, and #dpt_ secret fragments (raw or percent-encoded) before telemetry leaves the browser.
const INVITE_FRAGMENT_PATTERN = String.raw`(?:#|%23)${INVITE_SECRET_PREFIX_SOURCE}[^\s"'\x60<>)}\]]+`
const INVITE_FRAGMENT_TEST_RE = new RegExp(INVITE_FRAGMENT_PATTERN, 'i')
const INVITE_FRAGMENT_REPLACE_RE = new RegExp(INVITE_FRAGMENT_PATTERN, 'gi')

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  Object.prototype.toString.call(value) === '[object Object]'

/** Strips `#dpi_…`, `#dpe_…`, and `#dpt_…` URL fragments while leaving unrelated URLs untouched. */
export function scrubInviteFragmentString(value: string): string {
  if (!INVITE_FRAGMENT_TEST_RE.test(value)) return value
  return value.replace(INVITE_FRAGMENT_REPLACE_RE, '')
}

function scrubUnknown(value: unknown, seen: WeakSet<object>, depth: number): unknown {
  if (typeof value === 'string') return scrubInviteFragmentString(value)
  if (value === null || typeof value !== 'object' || depth >= MAX_SCRUB_DEPTH) return value
  if (seen.has(value)) return value
  seen.add(value)

  if (Array.isArray(value)) {
    let changed = false
    const next = value.map((item) => {
      const scrubbed = scrubUnknown(item, seen, depth + 1)
      if (scrubbed !== item) changed = true
      return scrubbed
    })
    return changed ? next : value
  }

  if (!isPlainObject(value)) return value

  let changed = false
  const next: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) {
    const scrubbed = scrubUnknown(entry, seen, depth + 1)
    if (scrubbed !== entry) changed = true
    next[key] = scrubbed
  }
  return changed ? next : value
}

/** Deep-scrubs invite and transfer token fragments across a Sentry event or breadcrumb payload. */
export function scrubSentryPayload<T extends object>(payload: T): T {
  return scrubUnknown(payload, new WeakSet<object>(), 0) as T
}
