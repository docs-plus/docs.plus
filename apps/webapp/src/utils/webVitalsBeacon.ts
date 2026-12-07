import { getDevicePlatform } from './platform'

export type WebVitalName = 'LCP' | 'INP' | 'CLS' | 'FCP' | 'TTFB'
export type WebVitalRouteGroup = 'home' | 'pad' | 'other'
export type WebVitalDevice = 'mobile' | 'desktop'

export interface WebVitalMetricInput {
  name: string
  value: number
}

const ALLOWED_METRICS = new Set<string>(['LCP', 'INP', 'CLS', 'FCP', 'TTFB'])

let landingRouteGroup: WebVitalRouteGroup | null = null
const sentMetrics = new Set<WebVitalName>()

export function classifyRouteGroup(pathname: string): WebVitalRouteGroup {
  if (pathname === '/') return 'home'
  if (pathname === '/[...slugs]') return 'pad'
  return 'other'
}

/** Locks route_group once per load so late CLS and INP credit the landing route. */
export function lockWebVitalsRouteGroup(pathname: string): WebVitalRouteGroup | null {
  if (typeof window === 'undefined') return null
  if (landingRouteGroup === null) {
    landingRouteGroup = classifyRouteGroup(pathname)
  }
  return landingRouteGroup
}

/** Resets per-load beacon state for unit tests. */
export function resetWebVitalsBeacon(): void {
  landingRouteGroup = null
  sentMetrics.clear()
}

function isAllowedMetric(name: string): name is WebVitalName {
  return ALLOWED_METRICS.has(name)
}

/** Sends one anonymous first-party beacon per Web Vital metric on each hard load. */
export function reportWebVital(metric: WebVitalMetricInput): void {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return
  if (navigator.webdriver === true) return
  if (typeof navigator.sendBeacon !== 'function') return
  if (!isAllowedMetric(metric.name)) return
  if (!Number.isFinite(metric.value) || metric.value < 0) return

  const apiBase = process.env.NEXT_PUBLIC_RESTAPI_URL?.replace(/\/+$/, '')
  if (!apiBase) return

  if (sentMetrics.has(metric.name)) return
  sentMetrics.add(metric.name)

  const device: WebVitalDevice = getDevicePlatform() !== 'web' ? 'mobile' : 'desktop'
  // Plain string sends text/plain, which stays CORS-safelisted across origins.
  const payload = JSON.stringify({
    name: metric.name,
    value: metric.value,
    route_group: landingRouteGroup ?? 'other',
    device
  })

  try {
    navigator.sendBeacon(`${apiBase}/web-vitals`, payload)
  } catch {
    // Best-effort timing beacon; never affect page behavior.
  }
}
