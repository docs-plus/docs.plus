import type { MiddlewareHandler } from 'hono'
import { routePath } from 'hono/route'

export interface InFlightRoutes {
  middleware: MiddlewareHandler
  snapshot: () => Record<string, number>
}

// Tracks active Hono requests by method and matched route pattern only (never
// raw paths, query strings, or pad IDs). `routePath(c, -1)` reads the terminal
// pattern before `next()` so requests still running report their route.
export const createInFlightRoutes = (): InFlightRoutes => {
  const counts = new Map<string, number>()

  const middleware: MiddlewareHandler = async (c, next) => {
    const pattern = routePath(c, -1) || 'unmatched'
    const key = `${c.req.method} ${pattern}`
    counts.set(key, (counts.get(key) ?? 0) + 1)
    try {
      await next()
    } finally {
      const remaining = (counts.get(key) ?? 1) - 1
      if (remaining <= 0) {
        counts.delete(key)
      } else {
        counts.set(key, remaining)
      }
    }
  }

  return {
    middleware,
    snapshot: () => Object.fromEntries(counts)
  }
}
