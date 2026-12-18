import type { Hono } from 'hono'
import type { Logger } from 'pino'

import type {
  WebVitalsDevice,
  WebVitalsDropReason,
  WebVitalsRouteGroup,
  WebVitalsTimeName
} from '../../lib/metrics/rest'
import type { RedisClient } from '../../types/redis.types'

export type ParsedBeacon =
  | {
      kind: 'seconds'
      name: WebVitalsTimeName
      route_group: WebVitalsRouteGroup
      device: WebVitalsDevice
      valueSeconds: number
    }
  | {
      kind: 'cls'
      route_group: WebVitalsRouteGroup
      device: WebVitalsDevice
      value: number
    }

export type BeaconParseResult =
  | { ok: true; beacon: ParsedBeacon }
  | { ok: false; reason: Extract<WebVitalsDropReason, 'parse' | 'invalid' | 'range'> }

export interface InitDeps {
  allowedOrigins: readonly string[]
  redis: RedisClient | null
  logger?: Logger
}

export interface InitResult {
  router: Hono
}
