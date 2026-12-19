import { z } from 'zod'

import { parseBareHttpOrigin } from '../lib/httpOrigin'
import { MAX_WS_MESSAGE_BYTES } from '../modules/document-content/types'
import { CARD_KINDS } from '../modules/social-card/domain/cardRequest'

// Active sync byte budgets must sit at least 1 MiB above MAX_WS_MESSAGE_BYTES (#836).
export const MIN_WS_SYNC_BUDGET_BYTES = MAX_WS_MESSAGE_BYTES + 1024 * 1024

const booleanString = z
  .string()
  .optional()
  .default('false')
  .transform((val) => val === 'true')

const numericString = (defaultValue: string) =>
  z
    .string()
    .regex(/^\d+$/, 'Must be a number')
    .default(defaultValue)
    .transform((val) => parseInt(val, 10))

// Byte caps: 0, empty or non-numeric falls back to the default, so a zero cap never blocks everything.
// A suffix such as 16KiB still parses as 16.
const positiveByteString = (defaultValue: string) => {
  const fallback = parseInt(defaultValue, 10)
  return z
    .string()
    .optional()
    .default(defaultValue)
    .transform((val) => {
      const parsed = parseInt(val ?? '', 10)
      return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
    })
}

// Per-connection 60 s sync byte budget (#836). 0 keeps measure-only mode.
const wsSyncBudgetBytes = z
  .string()
  .optional()
  .transform((val) => (val === undefined || val.trim() === '' ? '0' : val.trim()))
  .refine((val) => /^\d+$/.test(val), 'WS_SYNC_BUDGET_BYTES must be a non-negative integer')
  .transform((val) => parseInt(val, 10))
  .refine(
    (val) => Number.isSafeInteger(val) && (val === 0 || val >= MIN_WS_SYNC_BUDGET_BYTES),
    `WS_SYNC_BUDGET_BYTES must be 0 (disabled) or at least ${MIN_WS_SYNC_BUDGET_BYTES}`
  )

const commaSeparatedList = z
  .string()
  .optional()
  .default('')
  .transform((val) =>
    val
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  )

const validateBareHttpOrigin = (
  val: string,
  ctx: z.RefinementCtx,
  name: string,
  example: string
): string | undefined => {
  const parsed = parseBareHttpOrigin(val)
  if (!parsed) {
    ctx.addIssue({
      code: 'custom',
      message: `${name} must be a bare http(s) origin with no path suffix, query, fragment, or credentials (e.g. ${example}, not .../api)`
    })
    return undefined
  }
  return parsed.origin
}

const optionalBareHttpOrigin = (name: string, example: string) =>
  z
    .string()
    .optional()
    .transform((val) => val?.trim() || undefined)
    .transform((val, ctx) =>
      val ? (validateBareHttpOrigin(val, ctx, name, example) ?? z.NEVER) : undefined
    )

const bareHttpOriginList = (name: string, example: string) =>
  commaSeparatedList.pipe(
    z.array(
      z.string().transform((val, ctx) => validateBareHttpOrigin(val, ctx, name, example) ?? z.NEVER)
    )
  )

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  APP_NAME: z.string().default('hocuspocus'),
  APP_PORT: numericString('4000'),
  HOCUSPOCUS_PORT: numericString('4001'),
  WORKER_HEALTH_PORT: numericString('4002'),
  // The WS process's internal HTTP listener (Prometheus scrape + service-role
  // content apply). Never Traefik-routed. The bind stays 0.0.0.0 by default:
  // Prometheus scrapes it cross-container and nothing alerts on a dead target.
  HOCUSPOCUS_INTERNAL_HTTP_PORT: numericString('4003'),
  HOCUSPOCUS_INTERNAL_HTTP_HOST: z.string().default('0.0.0.0'),
  // Where REST forwards content applies; compose sets http://hocuspocus-server:4003.
  HOCUSPOCUS_INTERNAL_URL: optionalBareHttpOrigin(
    'HOCUSPOCUS_INTERNAL_URL',
    'http://hocuspocus-server:4003'
  ).transform((val) => val ?? 'http://localhost:4003'),
  // Optional bare http(s) origin this collab replica advertises in the Redis room-owner registry.
  // When unset, derived from HOCUSPOCUS_INTERNAL_HTTP_HOST/PORT (or the container's non-loopback IPv4 on 0.0.0.0).
  HOCUSPOCUS_INTERNAL_ADVERTISE_URL: optionalBareHttpOrigin(
    'HOCUSPOCUS_INTERNAL_ADVERTISE_URL',
    'http://172.18.0.5:4003'
  ),
  // Optional explicit allowlist of collab peer origins for non-DNS multi-replica topologies
  // (e.g. local multi-port probes or static peer lists). Empty uses DNS multi-A on HOCUSPOCUS_INTERNAL_URL.
  HOCUSPOCUS_INTERNAL_PEERS: bareHttpOriginList(
    'HOCUSPOCUS_INTERNAL_PEERS',
    'http://127.0.0.1:4003'
  ),
  // This server's own public origin, e.g. https://prodback.docs.plus — ORIGIN ONLY,
  // no `/api` (unlike NEXT_PUBLIC_RESTAPI_URL), because route paths are appended and
  // the result is persisted into document content. No default: an unset value must
  // drop imported images, never guess an origin nobody can resolve.
  PUBLIC_RESTAPI_URL: optionalBareHttpOrigin('PUBLIC_RESTAPI_URL', 'https://api.example.com'),
  // The hosts that serve pads. Empty means the APP_URL host and its `www.` form. A scheme or a
  // port would never equal `URL.hostname`, so a Private pad's cached card would never go.
  APP_HOSTS: commaSeparatedList.pipe(
    z.array(
      z.string().refine((h) => {
        try {
          return new URL(`https://${h}`).hostname === h.toLowerCase()
        } catch {
          return false
        }
      }, 'must be a bare host name, with no scheme, port or path')
    )
  ),

  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),

  REDIS: booleanString,
  REDIS_HOST: z.string().optional().default('localhost'),
  REDIS_PORT: numericString('6379'),
  REDIS_DB: numericString('0'),
  // Optional, so a Redis with no password still works. Every client sends it.
  REDIS_PASSWORD: z
    .string()
    .optional()
    .transform((v) => v || undefined),
  REDIS_TLS: booleanString,
  REDIS_CONNECT_TIMEOUT: numericString('30000'),
  REDIS_COMMAND_TIMEOUT: numericString('60000'),
  REDIS_KEEPALIVE: numericString('30000'),
  REDIS_MAX_RETRIES: numericString('10'),

  SUPABASE_URL: z.string().min(1, 'SUPABASE_URL is required'),
  SUPABASE_ANON_KEY: z.string().min(1, 'SUPABASE_ANON_KEY is required'),
  SUPABASE_SERVICE_ROLE_KEY: z.string().optional(),
  // The OAuth issuer the MCP metadata names, exactly as Supabase's
  // openid-configuration reports it. Unset means `${SUPABASE_URL}/auth/v1`, which
  // is wrong wherever SUPABASE_URL is a container-internal address.
  MCP_AUTH_ISSUER: z
    .string()
    .optional()
    .transform((val) => val?.trim().replace(/\/+$/, '') || undefined),

  ALLOWED_ORIGINS: commaSeparatedList,
  ADMIN_ALLOWED_ORIGINS: commaSeparatedList,
  RATE_LIMIT_MAX: numericString('100'),

  HOCUSPOCUS_LOGGER: booleanString,
  HOCUSPOCUS_LOGGER_ON_CONNECT: booleanString,
  HOCUSPOCUS_LOGGER_ON_DISCONNECT: booleanString,
  HOCUSPOCUS_LOGGER_ON_LOAD_DOCUMENT: booleanString,
  HOCUSPOCUS_LOGGER_ON_CHANGE: booleanString,
  HOCUSPOCUS_LOGGER_ON_UPGRADE: booleanString,
  HOCUSPOCUS_LOGGER_ON_REQUEST: booleanString,
  HOCUSPOCUS_LOGGER_ON_LISTEN: booleanString,
  HOCUSPOCUS_LOGGER_ON_DESTROY: booleanString,
  HOCUSPOCUS_LOGGER_ON_CONFIGURE: booleanString,

  HOCUSPOCUS_THROTTLE: booleanString,
  HOCUSPOCUS_THROTTLE_ATTEMPTS: numericString('10'),
  // @hocuspocus/extension-throttle treats banTime as MINUTES (banTime * 60 * 1000),
  // so keep this small — 60000 here would ban an IP for ~41.7 days.
  HOCUSPOCUS_THROTTLE_BANTIME: numericString('1'),
  // Per-connection 60 s sync payload byte budget (#836). Default 0 (measure-only).
  WS_SYNC_BUDGET_BYTES: wsSyncBudgetBytes,

  PERSIST_TO_LOCAL_STORAGE: booleanString,
  LOCAL_STORAGE_PATH: z.string().default('./temp'),
  DO_STORAGE_ENDPOINT: z.string().optional().default(''),
  DO_STORAGE_REGION: z.string().default('us-east-1'),
  DO_STORAGE_BUCKET: z.string().optional().default(''),
  DO_STORAGE_ACCESS_KEY_ID: z.string().optional().default(''),
  DO_STORAGE_SECRET_ACCESS_KEY: z.string().optional().default(''),
  DO_STORAGE_MAX_FILE_SIZE: positiveByteString('10485760'),
  LINK_ICON_MAX_BYTES: positiveByteString('32768'),
  // Optional link-preview API credentials. Empty means unauthenticated, with a lower quota.
  GITHUB_TOKEN: z.string().optional(),
  STACKEXCHANGE_KEY: z.string().optional(),
  // Card kinds that are switched on, for example `document`. Empty keeps every pad on the static
  // image. An unknown name fails the boot, so a typo cannot quietly turn every card off.
  SOCIAL_CARD_KINDS: commaSeparatedList.pipe(z.array(z.enum(CARD_KINDS))),
  // Signs the Private media cookie. Empty boots, and Private media then loads
  // for nobody. A short secret is refused, as for EMAIL_UNSUBSCRIBE_SECRET.
  MEDIA_COOKIE_SECRET: z
    .string()
    .refine((v) => v === '' || v.length >= 32, 'must be empty or at least 32 characters')
    .optional()
    .default(''),

  // Signs role-scoped invite links (dpi_) and direct email invites (dpe_).
  // Empty boots, and invite routes/worker fail closed until a 32+ char secret is set.
  INVITE_LINK_SECRET: z
    .string()
    .refine((v) => v === '' || v.length >= 32, 'must be empty or at least 32 characters')
    .optional()
    .default(''),

  // Parsed only. Email decisions live in config/email.ts; providers read
  // config.email.delivery. Plain strings, so an odd value holds mail instead of
  // stopping every service. SENDGRID_API_KEY stays only to flag a leftover key.
  EMAIL_PROVIDER: z.string().optional(),
  RESEND_API_KEY: z.string().optional(),
  // No refine: a bad webhook secret must never stop the boot or hold mail.
  RESEND_WEBHOOK_SECRET: z.string().optional(),
  SENDGRID_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().optional(),
  EMAIL_REPLY_TO: z
    .string()
    .optional()
    .transform((v) => v?.trim() || undefined),
  SMTP_HOST: z.string().optional().default(''),
  SMTP_PORT: numericString('587'),
  SMTP_USER: z.string().optional().default(''),
  SMTP_PASS: z.string().optional().default(''),
  SMTP_SECURE: z.string().optional(),
  NEW_DOCUMENT_NOTIFICATION_EMAILS: commaSeparatedList,
  APP_URL: z.string().default('https://docs.plus'),

  // Signs one-click unsubscribe links. Empty is allowed so local and CI boot, and
  // the sender fails closed at first use. A short secret is worse than none: it is
  // recovered offline from one link, and then mints a token for any user.
  EMAIL_UNSUBSCRIBE_SECRET: z
    .string()
    .refine((v) => v === '' || v.length >= 32, 'must be empty or at least 32 characters')
    .optional()
    .default(''),

  // Previous secret kept during rotation so in-flight 90-day unsubscribe links still verify.
  EMAIL_UNSUBSCRIBE_SECRET_PREVIOUS: z
    .string()
    .refine((v) => v === '' || v.length >= 32, 'must be empty or at least 32 characters')
    .optional()
    .default(''),

  EMAIL_WORKER_CONCURRENCY: numericString('3'),
  EMAIL_RATE_LIMIT_MAX: numericString('50'),
  EMAIL_RATE_LIMIT_DURATION: numericString('60000'),

  VAPID_PUBLIC_KEY: z.string().optional().default(''),
  VAPID_PRIVATE_KEY: z.string().optional().default(''),
  VAPID_SUBJECT: z.string().default('mailto:support@docs.plus'),

  BULLMQ_CONCURRENCY: numericString('5'),
  BULLMQ_RATE_LIMIT_MAX: numericString('300'),
  BULLMQ_RATE_LIMIT_DURATION: numericString('1000'),

  DB_POOL_SIZE: numericString('10'),
  DB_IDLE_TIMEOUT: numericString('300000'),
  DB_CONNECT_TIMEOUT: numericString('10000'),
  DB_STATEMENT_TIMEOUT: numericString('60000'),
  DB_QUERY_TIMEOUT: numericString('60000'),

  WORKER_ERROR_THRESHOLD: numericString('10'),
  WORKER_ERROR_WINDOW_MS: numericString('60000'),
  WORKER_SHUTDOWN_TIMEOUT_MS: numericString('120000'),
  IDEMPOTENCY_CLEANUP_INTERVAL_MS: numericString('3600000'),
  // Autosave versions older than this get thinned to one per doc per day. A
  // name a person typed is exempt forever, a machine trigger is not (see
  // CLAUDE.md). 0 disables pruning entirely.
  DOC_AUTOSAVE_RETENTION_DAYS: numericString('30'),
  // Soft-deleted documents older than this get their footprint reaped. 0
  // disables the reaper entirely.
  DOC_DELETE_RETENTION_DAYS: numericString('30'),
  // On unless `0` or `false`. Off, a save equal to the head mints a row again, as
  // before #704. That is the rollback, and it loses no content.
  DOC_STORE_SKIP_UNCHANGED: z
    .string()
    .optional()
    .default('true')
    .transform((val) => val !== '0' && val.toLowerCase() !== 'false'),
  // On unless `0` or `false`. Off, `history.section` WS reads answer unknown/degraded
  // with zero DB queries (kill switch for TOC change bar and Heading chat Section change line).
  DOC_SECTION_CHANGE_LINE: z
    .string()
    .optional()
    .default('true')
    .transform((val) => val !== '0' && val.toLowerCase() !== 'false'),

  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info')
})

export type Env = z.infer<typeof envSchema>

function validateEnv(): Env {
  const result = envSchema.safeParse(process.env)

  if (!result.success) {
    console.error('❌ Invalid environment configuration:')
    console.error(result.error.format())
    process.exit(1)
  }

  return result.data
}

export const env = validateEnv()
