import { isRecord } from '../../../lib/isRecord'
import {
  WEB_VITALS_DEVICES,
  WEB_VITALS_NAMES,
  WEB_VITALS_ROUTE_GROUPS,
  type WebVitalsDevice,
  type WebVitalsName,
  type WebVitalsRouteGroup
} from '../../../lib/metrics/rest'
import type { BeaconParseResult } from '../types'

export const MAX_BEACON_BODY_BYTES = 2048

const ALLOWED_NAMES = new Set<string>(WEB_VITALS_NAMES)
const ALLOWED_ROUTE_GROUPS = new Set<string>(WEB_VITALS_ROUTE_GROUPS)
const ALLOWED_DEVICES = new Set<string>(WEB_VITALS_DEVICES)

// Browser sendBeacon sends ms for time metrics and a unitless score for CLS.
const MAX_TIME_MS = 60_000
const MAX_INP_MS = 30_000
const MAX_CLS = 5

export const parseBeacon = (rawText: string): BeaconParseResult => {
  if (Buffer.byteLength(rawText, 'utf8') > MAX_BEACON_BODY_BYTES) {
    return { ok: false, reason: 'parse' }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    return { ok: false, reason: 'parse' }
  }

  if (!isRecord(parsed)) {
    return { ok: false, reason: 'invalid' }
  }

  const { name, route_group, device, value } = parsed
  if (
    typeof name !== 'string' ||
    !ALLOWED_NAMES.has(name) ||
    typeof route_group !== 'string' ||
    !ALLOWED_ROUTE_GROUPS.has(route_group) ||
    typeof device !== 'string' ||
    !ALLOWED_DEVICES.has(device) ||
    typeof value !== 'number' ||
    !Number.isFinite(value)
  ) {
    return { ok: false, reason: 'invalid' }
  }

  const validName = name as WebVitalsName
  const validRouteGroup = route_group as WebVitalsRouteGroup
  const validDevice = device as WebVitalsDevice

  if (validName === 'CLS') {
    if (value < 0 || value > MAX_CLS) {
      return { ok: false, reason: 'range' }
    }
    return {
      ok: true,
      beacon: { kind: 'cls', route_group: validRouteGroup, device: validDevice, value }
    }
  }

  const maxMs = validName === 'INP' ? MAX_INP_MS : MAX_TIME_MS
  if (value < 0 || value > maxMs) {
    return { ok: false, reason: 'range' }
  }

  return {
    ok: true,
    beacon: {
      kind: 'seconds',
      name: validName,
      route_group: validRouteGroup,
      device: validDevice,
      valueSeconds: value / 1_000
    }
  }
}
