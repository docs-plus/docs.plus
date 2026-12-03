import { lookup } from 'node:dns/promises'

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/
const HEX_GROUP_RE = /^[0-9a-f]{1,4}$/

const unbracket = (host: string): string =>
  host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host

const normalizeHost = (hostname: string): string =>
  unbracket(hostname.toLowerCase().replace(/\.+$/, ''))

const parseIpv4 = (host: string): [number, number, number, number] | null => {
  const m = host.match(IPV4_RE)
  if (!m) return null
  const a = Number(m[1])
  const b = Number(m[2])
  const c = Number(m[3])
  const d = Number(m[4])
  if (a > 255 || b > 255 || c > 255 || d > 255) return null
  return [a, b, c, d]
}

/** Checks RFC 6890 non-global IPv4 ranges. */
const isPrivateIpv4 = ([a, b, c]: [number, number, number, number]): boolean => {
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true
  if (a === 192 && b === 88 && c === 99) return true
  if (a === 192 && b === 168) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a === 198 && b === 51 && c === 100) return true
  if (a === 203 && b === 0 && c === 113) return true
  if (a >= 224) return true
  return false
}

/** Parses an IPv6 literal (with optional zone ID or embedded IPv4) into 8 groups. */
const parseIpv6 = (raw: string): Uint16Array | null => {
  const addr = raw.split('%')[0]
  const halves = addr.split('::')
  if (halves.length > 2) return null

  const parsePart = (part: string, allowIpv4: boolean): number[] | null => {
    if (!part) return []
    const tokens = part.split(':')
    const out: number[] = []
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i]
      if (allowIpv4 && i === tokens.length - 1 && token.includes('.')) {
        const v4 = parseIpv4(token)
        if (!v4) return null
        out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3])
      } else if (HEX_GROUP_RE.test(token)) {
        out.push(parseInt(token, 16))
      } else {
        return null
      }
    }
    return out
  }

  const head = parsePart(halves[0], halves.length === 1)
  if (!head) return null
  if (halves.length === 1) return head.length === 8 ? Uint16Array.from(head) : null

  const tail = parsePart(halves[1], true)
  if (!tail || head.length + tail.length > 7) return null

  const groups = new Uint16Array(8)
  groups.set(head, 0)
  groups.set(tail, 8 - tail.length)
  return groups
}

/** Checks RFC 6890 non-global IPv6 prefixes; fails closed on malformed IPv6. */
const isPrivateIpv6 = (host: string): boolean => {
  const g = parseIpv6(host)
  if (!g) return true

  // ::/96 covers ::, ::1, and deprecated IPv4-compatible ::0.0.0.0/96.
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0) {
    if (g[5] === 0) return true
    if (g[5] === 0xffff) {
      return isPrivateIpv4([g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff])
    }
  }
  // ::ffff:0:0:0/96 (IPv4-translated RFC 2765).
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0) {
    return true
  }
  // 64:ff9b::/96 and 64:ff9b:1::/48 (NAT64).
  if (
    g[0] === 0x0064 &&
    g[1] === 0xff9b &&
    ((g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) || g[2] === 1)
  ) {
    return true
  }
  // 100::/64 (discard-only).
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true
  // 2001::/32 (Teredo), 2001:2::/48 (benchmark), 2001:10::/28, 2001:20::/28, 2001:db8::/32.
  if (g[0] === 0x2001) {
    if (g[1] === 0 || g[1] === 0x0db8) return true
    if (g[1] === 0x0002 && g[2] === 0) return true
    if ((g[1] & 0xfff0) === 0x0010 || (g[1] & 0xfff0) === 0x0020) return true
  }
  // 2002::/16 (6to4), fc00::/7 (ULA), fe80::/10 (link-local), fec0::/10 (site-local), ff00::/8.
  if (g[0] === 0x2002) return true
  if ((g[0] & 0xfe00) === 0xfc00) return true
  if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0) return true
  if ((g[0] & 0xff00) === 0xff00) return true

  return false
}

/** Ranges no outbound request may reach, over a bare address with no brackets. */
const isPrivateAddress = (address: string): boolean => {
  const host = address.toLowerCase()
  if (host.includes(':')) return isPrivateIpv6(host)
  const v4 = parseIpv4(host)
  return v4 ? isPrivateIpv4(v4) : true
}

const isIpLiteral = (host: string): boolean => host.includes(':') || IPV4_RE.test(host)

/**
 * Checks the URL hostname and blocks private IP ranges and single-label names.
 * Callers that connect must pair this with `resolvesToPublicAddress`.
 */
export const isSafeUrl = (rawUrl: string): boolean => {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return false
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false

  const host = normalizeHost(parsed.hostname)
  if (!host) return false

  if (host === 'localhost' || host.endsWith('.localhost')) return false
  if (host.endsWith('.local') || host.endsWith('.internal')) return false
  if (isIpLiteral(host)) return !isPrivateAddress(host)

  // Every backend and observability container shares one Docker network, so
  // `redis` or `docsplus-grafana` resolves from here while matching no range
  // rule above. A public link never has a single-label host.
  return host.includes('.')
}

/** `lookup` takes no signal, so a stage timeout could not cut a slow resolver short. */
const rejectOnAbort = <T>(promise: Promise<T>, signal: AbortSignal): Promise<T> => {
  if (signal.aborted) {
    promise.catch(() => {})
    return Promise.reject(signal.reason)
  }
  let onAbort: (() => void) | undefined
  const abortPromise = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
  })
  // Silence a late rejection from lookup if abort wins the race.
  promise.catch(() => {})
  return Promise.race([promise, abortPromise]).finally(() => {
    if (onAbort) signal.removeEventListener('abort', onAbort)
  })
}

/**
 * Resolve the host and allow it only if every answer is public. This is what
 * stops an ordinary registered domain pointing at 127.0.0.1. It is not a
 * rebinding defence, since `fetch` resolves again on its own — risk accepted.
 */
export const resolvesToPublicAddress = async (
  rawUrl: string,
  signal?: AbortSignal | null
): Promise<boolean> => {
  let host: string
  try {
    host = normalizeHost(new URL(rawUrl).hostname)
  } catch {
    return false
  }

  if (isIpLiteral(host)) return !isPrivateAddress(host)

  try {
    const resolving = lookup(host, { all: true })
    const answers = await (signal ? rejectOnAbort(resolving, signal) : resolving)
    return answers.length > 0 && answers.every(({ address }) => !isPrivateAddress(address))
  } catch {
    // Fail closed. A resolver error is not proof the name is public, and
    // EAI_AGAIN is transient by definition, so trusting it admits under load the
    // exact fetch this check exists to refuse. The cost is that a DNS blip also
    // refuses a public host; every caller treats that as an ordinary miss.
    return false
  }
}
