import { Counter, Histogram } from 'prom-client'

import { BOUNCE_TYPES } from '../../types/email.types'
import { UNSUBSCRIBE_ACTIONS } from '../unsubscribeToken'
import { emailBouncesTotal, httpRequestsTotal, rateLimitFailOpenTotal, register } from './registry'

// A DOCX export that loses every image still returns 200 with a readable file,
// so a misconfigured media origin is invisible without this. Alert on a drop
// rate near 1, not on any drop: refusing hostile bytes is the feature working.
export const documentExportImagesDroppedTotal = new Counter({
  name: 'document_export_images_dropped_total',
  help: 'Images removed from a document export rather than embedded, by reason',
  labelNames: ['reason'] as const,
  registers: [register]
})

// A failed card answers a 302 to the Fallback card, never a 5xx, so the HTTP error alerts
// cannot see it. `refused` is an ineligible pad; `fallback` is a kind switched off. `chat-shed`
// hit the read cap; `chat-unavailable` is a Chat or Message card whose chat read timed out or
// failed. `hit`, `render` and `not-modified` split the 200s and 304s, so the cache can be sized.
const SOCIAL_CARD_OUTCOMES = [
  'hit',
  'render',
  'not-modified',
  'fallback',
  'refused',
  'chat-shed',
  'chat-unavailable',
  'slot-shed',
  'error'
] as const
export type SocialCardOutcome = (typeof SOCIAL_CARD_OUTCOMES)[number]

export const socialCardRequestsTotal = new Counter({
  name: 'social_card_requests_total',
  help: 'Social card image requests, by outcome',
  labelNames: ['outcome'] as const,
  registers: [register]
})

// `timeout`, `error` and `shed` are indefinite. A Chat or Message link then gets the
// Fallback card; a Heading card draws without its chat chip.
// `joined` shared a read already in flight for the same key.
const CHAT_READ_OUTCOMES = [
  'ok',
  'missing',
  'rejected',
  'memo',
  'joined',
  'timeout',
  'error',
  'shed'
] as const
export type ChatReadOutcome = (typeof CHAT_READ_OUTCOMES)[number]

export const socialCardChatReadsTotal = new Counter({
  name: 'social_card_chat_reads_total',
  help: 'Anon chat reads behind a social card, by outcome',
  labelNames: ['outcome'] as const,
  registers: [register]
})

// Build plus PNG encode, inside the one render slot. Queue wait is not counted.
export const socialCardRenderSeconds = new Histogram({
  name: 'social_card_render_seconds',
  help: 'Social card render time in seconds, by kind',
  labelNames: ['kind'] as const,
  buckets: [0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
  registers: [register]
})

// Only reads that sent a query; a memo hit, a join or a shed costs no round trip.
export const socialCardChatReadSeconds = new Histogram({
  name: 'social_card_chat_read_seconds',
  help: 'Anon chat read round trip in seconds, for reads that sent a query',
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.2, 0.3, 0.5],
  registers: [register]
})

// The service-role member count behind the Document card. `timeout`, `error` and `shed` draw
// the card with no count; `joined` shared a read already in flight for the same pad.
const MEMBER_READ_OUTCOMES = ['ok', 'memo', 'joined', 'timeout', 'error', 'shed'] as const
export type MemberReadOutcome = (typeof MEMBER_READ_OUTCOMES)[number]

export const socialCardMemberReadsTotal = new Counter({
  name: 'social_card_member_reads_total',
  help: 'Service-role member count reads behind a social card, by outcome',
  labelNames: ['outcome'] as const,
  registers: [register]
})

// Only reads that sent a query; a memo hit, a join or a shed costs no round trip.
export const socialCardMemberReadSeconds = new Histogram({
  name: 'social_card_member_read_seconds',
  help: 'Member count read round trip in seconds, for reads that sent a query',
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.2, 0.3, 0.5],
  registers: [register]
})

// A shed answer is a 200 fallback card or a no-store 204, so no HTTP series can tell it
// from a real miss. One count per refused cold-work slot, on any link route.
export const linkMetadataShedTotal = new Counter({
  name: 'link_metadata_shed_total',
  help: 'Link-metadata cold work refused at once because the in-flight cap was full',
  registers: [register]
})

// A timed-out read is served as a miss. Without this, a Redis stall looks like a cold cache.
// `read` covers the card and pad generation reads; `write` is the card write.
const LINK_CACHE_OPS = ['read', 'write'] as const

export const linkMetadataCacheTimeoutsTotal = new Counter({
  name: 'link_metadata_cache_timeouts_total',
  help: 'Link-metadata Redis calls that passed their time bound, by operation',
  labelNames: ['op'] as const,
  registers: [register]
})

// A joined request runs no stage, so the stage histogram cannot count it. It may have
// joined a leader's cache read, not only a scrape.
export const linkMetadataJoinsTotal = new Counter({
  name: 'link_metadata_joins_total',
  help: 'Link-metadata requests that joined a flight already running for the same cache key',
  registers: [register]
})

// The busy answer is a no-store 204, the same status as a clean miss. This counts the
// chunked-body buffer cap only; a refused cold-work slot counts as shed.
export const linkMetadataImageBusyTotal = new Counter({
  name: 'link_metadata_image_busy_total',
  help: 'Image relays refused because the chunked-body buffer cap was full',
  registers: [register]
})

// The `stages` log field mixes DNS, fetch, read and parse in one duration. `timeout` is the
// stage's own timer; every other non-hit reason is `miss`, and the log keeps the reason.
const LINK_STAGE_SERIES = [
  { stage: 'oembed', outcome: 'hit' },
  { stage: 'oembed', outcome: 'miss' },
  { stage: 'special', outcome: 'hit' },
  { stage: 'special', outcome: 'miss' },
  { stage: 'special', outcome: 'timeout' },
  { stage: 'html', outcome: 'hit' },
  { stage: 'html', outcome: 'miss' },
  { stage: 'html', outcome: 'timeout' }
] as const

export const linkMetadataStageSeconds = new Histogram({
  name: 'link_metadata_stage_seconds',
  help: 'Link-metadata pipeline stage time in seconds, by stage and outcome',
  labelNames: ['stage', 'outcome'] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [register]
})

// Two Rust reopen triggers read parse time, and the 0.05 edge is the 50 ms lag trigger. The
// slowest crafted 1 MiB page took 29 to 33 ms, and the page cap is 1 MiB.
const LINK_PARSE_PASSES = ['head', 'job-tail'] as const

export const linkMetadataParseSeconds = new Histogram({
  name: 'link_metadata_parse_seconds',
  help: 'HTMLRewriter parse time of one page in seconds, by pass',
  labelNames: ['pass'] as const,
  buckets: [0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1],
  registers: [register]
})

// #866 retention telemetry. Aggregate counts only: no user, document, title or
// content label, and nothing leaves this server. `unfollow_doc` against the
// global categories shows whether the per-document unfollow spares the global
// opt-out. A labelled series does not exist until its first inc, so rest-api
// seeds every pair in `seedRestAlertSeries`.
export const emailUnsubscribeActionsTotal = new Counter({
  name: 'email_unsubscribe_actions_total',
  help: 'Confirmed email unsubscribe applications, by action',
  labelNames: ['action'] as const,
  registers: [register]
})

// The webapp reports the browser permission prompt through POST /api/metrics/push-outcome.
export const PUSH_PROMPT_OUTCOMES = ['enabled', 'denied', 'dismissed'] as const
export const PUSH_PROMPT_PLATFORMS = ['desktop', 'android', 'ios-pwa'] as const
export type PushPromptOutcome = (typeof PUSH_PROMPT_OUTCOMES)[number]
export type PushPromptPlatform = (typeof PUSH_PROMPT_PLATFORMS)[number]

export const pushPromptOutcomesTotal = new Counter({
  name: 'push_prompt_outcomes_total',
  help: 'Push permission prompt results reported by the webapp, by outcome and platform',
  labelNames: ['outcome', 'platform'] as const,
  registers: [register]
})

// POST /api/web-vitals records real-user timings. Nineteen buckets cover every web.dev
// threshold from 0.1 s to 30 s while capping Prometheus series count.
export const WEB_VITALS_NAMES = ['LCP', 'INP', 'CLS', 'FCP', 'TTFB'] as const
export const WEB_VITALS_ROUTE_GROUPS = ['home', 'pad', 'other'] as const
export const WEB_VITALS_DEVICES = ['mobile', 'desktop'] as const
export const WEB_VITALS_DROP_REASONS = ['origin', 'rate', 'parse', 'invalid', 'range'] as const
export type WebVitalsName = (typeof WEB_VITALS_NAMES)[number]
export type WebVitalsTimeName = Exclude<WebVitalsName, 'CLS'>
export type WebVitalsRouteGroup = (typeof WEB_VITALS_ROUTE_GROUPS)[number]
export type WebVitalsDevice = (typeof WEB_VITALS_DEVICES)[number]
export type WebVitalsDropReason = (typeof WEB_VITALS_DROP_REASONS)[number]

export const webVitalsSeconds = new Histogram({
  name: 'web_vitals_seconds',
  help: 'Real-user Web Vitals timings in seconds, by metric, route group, and device',
  labelNames: ['name', 'route_group', 'device'] as const,
  buckets: [0.1, 0.2, 0.25, 0.5, 0.8, 1, 1.5, 1.8, 2, 2.5, 3, 4, 5, 6, 7.5, 10, 15, 20, 30],
  registers: [register]
})

export const webVitalsCls = new Histogram({
  name: 'web_vitals_cls',
  help: 'Real-user Cumulative Layout Shift score, by route group and device',
  labelNames: ['route_group', 'device'] as const,
  buckets: [0.01, 0.025, 0.05, 0.1, 0.15, 0.25, 0.5, 1],
  registers: [register]
})

export const webVitalsDroppedTotal = new Counter({
  name: 'web_vitals_dropped_total',
  help: 'Web Vitals beacons dropped before observation, by reason',
  labelNames: ['reason'] as const,
  registers: [register]
})

export const seedRestAlertSeries = (): void => {
  for (const outcome of SOCIAL_CARD_OUTCOMES) {
    socialCardRequestsTotal.inc({ outcome }, 0)
  }
  for (const outcome of CHAT_READ_OUTCOMES) {
    socialCardChatReadsTotal.inc({ outcome }, 0)
  }
  for (const outcome of MEMBER_READ_OUTCOMES) {
    socialCardMemberReadsTotal.inc({ outcome }, 0)
  }
  // Only this 5xx series: the database-health alert reads it (#710).
  httpRequestsTotal.inc({ method: 'GET', route: '/health/database', status: '503' }, 0)
  // No alert reads these. At production traffic a first event may be the only one in the
  // 7-day read (#792), and increase() never counts a first event.
  for (const op of LINK_CACHE_OPS) {
    linkMetadataCacheTimeoutsTotal.inc({ op }, 0)
  }
  for (const labels of LINK_STAGE_SERIES) {
    linkMetadataStageSeconds.zero(labels)
  }
  for (const pass of LINK_PARSE_PASSES) {
    linkMetadataParseSeconds.zero({ pass })
  }
  // #243: slo-rate-limit-fail-open reads every fail-open REST limiter bucket.
  for (const bucket of [
    'mcp-sub',
    'mcp-req',
    'mcp-auth-503',
    'admin-auth-fail',
    'rl-admin-read',
    'global',
    'media-read',
    'metadata-icon',
    'link-metadata',
    'social-card',
    'doc-markdown',
    'email-webhook',
    'email-unsubscribe',
    'doc-duplicate',
    'email-validate',
    'push-outcome',
    'mcp-grant-redirects',
    'mcp-client-redirects',
    'rl',
    'rl-user'
  ] as const) {
    for (const reason of ['timeout', 'store-error'] as const) {
      rateLimitFailOpenTotal.inc({ reason, bucket }, 0)
    }
  }
  // #866: the complaint alert and the Admin Delivery card read these.
  for (const type of BOUNCE_TYPES) {
    emailBouncesTotal.inc({ type }, 0)
  }
  for (const action of UNSUBSCRIBE_ACTIONS) {
    emailUnsubscribeActionsTotal.inc({ action }, 0)
  }
  for (const outcome of PUSH_PROMPT_OUTCOMES) {
    for (const platform of PUSH_PROMPT_PLATFORMS) {
      pushPromptOutcomesTotal.inc({ outcome, platform }, 0)
    }
  }
  for (const reason of WEB_VITALS_DROP_REASONS) {
    webVitalsDroppedTotal.inc({ reason }, 0)
  }
}
