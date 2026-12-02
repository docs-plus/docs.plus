const defaultCache = require('next-pwa/cache')

// next-pwa serializes each route's urlPattern and plugin functions via Function.toString()
// into sw.js. Matchers and plugin callbacks must be self-contained: no module-scope
// references inside them or the worker throws ReferenceError on intercept.

// Strip one-shot `notification_id` query param from Workbox cache keys so opening a push
// link never stores duplicate per-notification entries in `others` or `next-data`.
// workbox-build flattens plugin callbacks to a single line in sw.js while Prettier (`semi: false`)
// omits statement semicolons, so every internal statement must terminate with `}` (no ASI).
const stripNotificationIdPlugin = {
  cacheKeyWillBeUsed: async ({ request }) =>
    ((url) => {
      if (!url.searchParams.has('notification_id')) {
        return request
      }
      if (url.searchParams.delete('notification_id') === undefined) {
        return url.href
      }
      return url.href
    })(new URL(request.url))
}

// Default next-pwa rules 3/5/6 and 13 intercept cross-origin subresources. SW fetch()
// is gated by connect-src, not img/media/script-src. Do not enumerate remote hosts in
// connect-src — skip SW for cross-origin image/audio/video (load as plain tags) and
// script (NetworkFirst has no cache fallback, so a blocked gtag.js/widgets.js throws
// an uncaught `no-response`).
let adapted = 0
let cacheKeyAdapted = 0

const cache = defaultCache.map((route) => {
  const pattern = route.urlPattern

  if (
    route.handler === 'StaleWhileRevalidate' &&
    pattern instanceof RegExp &&
    pattern.source.includes('jpg|jpeg')
  ) {
    adapted++
    return {
      ...route,
      urlPattern: ({ url }) => {
        if (self.origin !== url.origin) return false
        return /\.(?:jpg|jpeg|gif|png|svg|ico|webp)$/i.test(url.href)
      }
    }
  }

  if (route.handler === 'CacheFirst' && pattern instanceof RegExp) {
    if (pattern.source.includes('mp3|wav|ogg')) {
      adapted++
      return {
        ...route,
        urlPattern: ({ url }) => {
          if (self.origin !== url.origin) return false
          return /\.(?:mp3|wav|ogg)$/i.test(url.href)
        }
      }
    }
    if (pattern.source.includes('mp4')) {
      adapted++
      return {
        ...route,
        urlPattern: ({ url }) => {
          if (self.origin !== url.origin) return false
          return /\.(?:mp4)$/i.test(url.href)
        }
      }
    }
  }

  if (route.handler === 'NetworkFirst' && typeof pattern === 'function') {
    // Rule 13 (cross-origin catch-all) uniquely returns `!isSameOrigin` directly;
    // rules 11/12 are same-origin NetworkFirst for pages/data and use
    // `if (!isSameOrigin) return false` + pathname logic — must stay untouched.
    if (pattern.toString().includes('return !isSameOrigin')) {
      adapted++
      return {
        ...route,
        urlPattern: ({ url, request }) => {
          if (self.origin === url.origin) return false
          const dest = request?.destination
          if (dest === 'image' || dest === 'audio' || dest === 'video' || dest === 'script') {
            return false
          }
          return true
        }
      }
    }
  }

  if (route.options?.cacheName === 'next-data' || route.options?.cacheName === 'others') {
    cacheKeyAdapted++
    return {
      ...route,
      options: {
        ...route.options,
        plugins: [...(route.options.plugins || []), stripNotificationIdPlugin]
      }
    }
  }

  return route
})

// Fail the build loud if a next-pwa bump renames/reorders/retitles these rules:
// a silent fall-through would re-intercept cross-origin media and reinstate the
// CSP connect-src prod bug with code that still "looks fine".
const EXPECTED_ADAPTED = 4
if (adapted !== EXPECTED_ADAPTED) {
  throw new Error(
    `[workbox-runtime-caching] adapted ${adapted} cross-origin media rules, expected ${EXPECTED_ADAPTED}. ` +
      `The next-pwa default cache changed — re-verify the rule discriminators.`
  )
}

const EXPECTED_CACHE_KEY_ADAPTED = 2
if (cacheKeyAdapted !== EXPECTED_CACHE_KEY_ADAPTED) {
  throw new Error(
    `[workbox-runtime-caching] adapted ${cacheKeyAdapted} notification_id cache-key rules, expected ${EXPECTED_CACHE_KEY_ADAPTED}. ` +
      `The next-pwa default cache changed — re-verify next-data/others rules.`
  )
}

// A request with a token or Authorization header never enters Cache Storage.
// supabase-js always sends Authorization. Sign-out does not clear the cache.
// It sits first so rule 13 never sees these.
// This rule reads request headers only, so page props must never carry a token.
const credentialedRequestRule = {
  urlPattern: ({ request }) =>
    Boolean(request?.headers?.has('token') || request?.headers?.has('authorization')),
  handler: 'NetworkOnly'
}

// The MCP status probe must reach the network: a cached answer would show Online
// while the server is down. Rule 13 would otherwise serve it NetworkFirst.
const mcpStatusProbeRule = {
  urlPattern: ({ url }) => url.pathname.endsWith('/.well-known/oauth-protected-resource'),
  handler: 'NetworkOnly'
}

// The pad card answers per reader, and a pasted pad link writes its anonymous title into
// shared text. A cached reply could replay a title after the pad turned Private.
const padHovercardRule = {
  urlPattern: ({ url }) =>
    url.pathname.includes('/api/documents/') && url.pathname.endsWith('/hovercard'),
  handler: 'NetworkOnly'
}

// Accept: text/markdown requests bypass Cache Storage so Markdown and HTML
// representations of the same pad URL never cross-populate `others` or `apis`.
const markdownNegotiationRule = {
  urlPattern: ({ request }) => {
    const accept = request?.headers?.get?.('accept')
    return typeof accept === 'string' && /(?:^|[,\s])text\/markdown(?=$|[\s;,])/i.test(accept)
  },
  handler: 'NetworkOnly'
}

// Unsubscribe links carry signed one-time/undo tokens and render per-token HTML from
// rest-api via Next rewrite. Never cache them in `others` or serve a stale confirm page.
const unsubscribeRule = {
  urlPattern: ({ url }) =>
    url.pathname === '/unsubscribe' ||
    url.pathname.startsWith('/unsubscribe/') ||
    url.pathname === '/api/email/unsubscribe',
  handler: 'NetworkOnly'
}

// Inbound share target (/receive) carries one-shot query flags and pulls transient files
// from SHARE_CACHE. Keep it out of Workbox Cache Storage so offline/stale pages never replay.
const receiveShareTargetRule = {
  urlPattern: ({ url }) => url.pathname === '/receive' || url.pathname.startsWith('/receive/'),
  handler: 'NetworkOnly'
}

module.exports = [
  credentialedRequestRule,
  mcpStatusProbeRule,
  padHovercardRule,
  markdownNegotiationRule,
  unsubscribeRule,
  receiveShareTargetRule,
  ...cache
]
