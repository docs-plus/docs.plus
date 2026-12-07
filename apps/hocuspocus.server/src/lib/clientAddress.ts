import type { Context } from 'hono'

// External traffic arrives via Traefik, which always sets forwarding headers.
// Missing headers mean internal or direct loopback traffic; never trust spoofable headers.
export const clientAddress = (c: Context): string | null => {
  const forwardedFor = c.req.header('x-forwarded-for')
  const realIp = c.req.header('x-real-ip')
  if (!forwardedFor && !realIp) return null
  return realIp?.trim() || forwardedFor?.split(',')[0]?.trim() || 'unknown'
}
