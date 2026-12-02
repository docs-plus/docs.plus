import { describeEmailEnv, resolveEmailConfig, resolveWebhookSecret } from './email'
import { env } from './env.schema'

export { env }

// `||` because Compose can set APP_URL to ''.
const appUrl = (env.APP_URL || 'https://docs.plus').replace(/\/+$/, '')
const appHost = new URL(appUrl).hostname
const appHosts = env.APP_HOSTS.length > 0 ? env.APP_HOSTS : [appHost, `www.${appHost}`]
const webhookSecret = resolveWebhookSecret(env.RESEND_WEBHOOK_SECRET)
const emailFacts = describeEmailEnv(env)

export const config = {
  app: {
    port: env.APP_PORT,
    name: env.APP_NAME,
    env: env.NODE_ENV,
    // Compose interpolates an unset var to `''`, which is as absent as undefined.
    publicUrl: env.PUBLIC_RESTAPI_URL || null,
    // Every host that serves pads, so a link-metadata card of any of them is a pad card.
    hosts: new Set(appHosts.map((host) => host.toLowerCase()))
  },

  hocuspocus: {
    port: env.HOCUSPOCUS_PORT,
    internalHttpPort: env.HOCUSPOCUS_INTERNAL_HTTP_PORT,
    internalHttpHost: env.HOCUSPOCUS_INTERNAL_HTTP_HOST,
    internalUrl: env.HOCUSPOCUS_INTERNAL_URL,
    internalAdvertiseUrl: env.HOCUSPOCUS_INTERNAL_ADVERTISE_URL ?? null,
    internalPeers: env.HOCUSPOCUS_INTERNAL_PEERS,
    logger: {
      enabled: env.HOCUSPOCUS_LOGGER,
      onConnect: env.HOCUSPOCUS_LOGGER_ON_CONNECT,
      onDisconnect: env.HOCUSPOCUS_LOGGER_ON_DISCONNECT,
      onLoadDocument: env.HOCUSPOCUS_LOGGER_ON_LOAD_DOCUMENT,
      onChange: env.HOCUSPOCUS_LOGGER_ON_CHANGE,
      onUpgrade: env.HOCUSPOCUS_LOGGER_ON_UPGRADE,
      onRequest: env.HOCUSPOCUS_LOGGER_ON_REQUEST,
      onListen: env.HOCUSPOCUS_LOGGER_ON_LISTEN,
      onDestroy: env.HOCUSPOCUS_LOGGER_ON_DESTROY,
      onConfigure: env.HOCUSPOCUS_LOGGER_ON_CONFIGURE
    },
    throttle: {
      enabled: env.HOCUSPOCUS_THROTTLE,
      attempts: env.HOCUSPOCUS_THROTTLE_ATTEMPTS,
      banTime: env.HOCUSPOCUS_THROTTLE_BANTIME
    },
    sectionChangeLine: env.DOC_SECTION_CHANGE_LINE
  },

  database: {
    url: env.DATABASE_URL
  },

  redis: {
    enabled: env.REDIS,
    host: env.REDIS_HOST,
    port: env.REDIS_PORT,
    db: env.REDIS_DB,
    password: env.REDIS_PASSWORD,
    tls: env.REDIS_TLS,
    connectTimeout: env.REDIS_CONNECT_TIMEOUT,
    commandTimeout: env.REDIS_COMMAND_TIMEOUT,
    keepAlive: env.REDIS_KEEPALIVE,
    maxRetries: env.REDIS_MAX_RETRIES
  },

  storage: {
    local: {
      enabled: env.PERSIST_TO_LOCAL_STORAGE,
      path: env.LOCAL_STORAGE_PATH
    },
    s3: {
      endpoint: env.DO_STORAGE_ENDPOINT,
      region: env.DO_STORAGE_REGION,
      bucket: env.DO_STORAGE_BUCKET,
      accessKeyId: env.DO_STORAGE_ACCESS_KEY_ID,
      secretAccessKey: env.DO_STORAGE_SECRET_ACCESS_KEY,
      maxFileSize: env.DO_STORAGE_MAX_FILE_SIZE
    },
    mediaCookieSecret: env.MEDIA_COOKIE_SECRET
  },

  linkMetadata: {
    iconMaxBytes: env.LINK_ICON_MAX_BYTES,
    // Compose interpolates an unset var to `''`, which is as absent as undefined.
    apiKeys: {
      githubToken: env.GITHUB_TOKEN || null,
      stackExchangeKey: env.STACKEXCHANGE_KEY || null
    }
  },

  socialCard: {
    kinds: new Set(env.SOCIAL_CARD_KINDS),
    // The Fallback card the page head names when a pad has no card. `v` is the file's hash; the
    // same URL is in `apps/webapp/src/pages/_app.tsx`, so change both together.
    fallbackImageUrl: `${appUrl}/icons/og-card-1280x640.png?v=8164407d`
  },

  supabase: {
    url: env.SUPABASE_URL,
    anonKey: env.SUPABASE_ANON_KEY,
    serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY
  },

  mcp: {
    authIssuer: env.MCP_AUTH_ISSUER ?? `${env.SUPABASE_URL.replace(/\/+$/, '')}/auth/v1`
  },

  security: {
    // The production CORS list and the MCP Origin gate.
    originAllowlist: env.ALLOWED_ORIGINS.length > 0 ? env.ALLOWED_ORIGINS : [appUrl],
    // Admin routes only accept the dedicated admin host in production (never docs.plus).
    adminOriginAllowlist:
      env.ADMIN_ALLOWED_ORIGINS.length > 0
        ? env.ADMIN_ALLOWED_ORIGINS
        : ['https://admin.docs.plus'],
    rateLimitMax: env.RATE_LIMIT_MAX
  },

  email: {
    delivery: resolveEmailConfig(env),
    facts: emailFacts,
    replyTo: env.EMAIL_REPLY_TO,
    notificationEmails: env.NEW_DOCUMENT_NOTIFICATION_EMAILS.filter((email) => email.includes('@')),
    appUrl,
    unsubscribeSecret: env.EMAIL_UNSUBSCRIBE_SECRET,
    unsubscribeSecretPrevious: env.EMAIL_UNSUBSCRIBE_SECRET_PREVIOUS,
    webhookSecret,
    gateway: {
      workerConcurrency: env.EMAIL_WORKER_CONCURRENCY,
      rateLimitMax: env.EMAIL_RATE_LIMIT_MAX,
      rateLimitDuration: env.EMAIL_RATE_LIMIT_DURATION
    }
  },

  push: {
    vapid: {
      publicKey: env.VAPID_PUBLIC_KEY,
      privateKey: env.VAPID_PRIVATE_KEY,
      subject: env.VAPID_SUBJECT
    },
    gateway: {
      workerConcurrency: env.PUSH_WORKER_CONCURRENCY,
      rateLimitMax: env.PUSH_RATE_LIMIT_MAX,
      rateLimitDuration: env.PUSH_RATE_LIMIT_DURATION
    }
  },

  bullmq: {
    concurrency: env.BULLMQ_CONCURRENCY,
    rateLimitMax: env.BULLMQ_RATE_LIMIT_MAX,
    rateLimitDuration: env.BULLMQ_RATE_LIMIT_DURATION
  },

  dbPool: {
    size: env.DB_POOL_SIZE,
    idleTimeout: env.DB_IDLE_TIMEOUT,
    connectTimeout: env.DB_CONNECT_TIMEOUT,
    statementTimeout: env.DB_STATEMENT_TIMEOUT,
    queryTimeout: env.DB_QUERY_TIMEOUT
  },

  worker: {
    errorThreshold: env.WORKER_ERROR_THRESHOLD,
    errorWindowMs: env.WORKER_ERROR_WINDOW_MS,
    shutdownTimeoutMs: env.WORKER_SHUTDOWN_TIMEOUT_MS,
    idempotencyCleanupIntervalMs: env.IDEMPOTENCY_CLEANUP_INTERVAL_MS,
    autosaveRetentionDays: env.DOC_AUTOSAVE_RETENTION_DAYS,
    deleteRetentionDays: env.DOC_DELETE_RETENTION_DAYS,
    healthPort: env.WORKER_HEALTH_PORT
  },

  docStore: {
    skipUnchanged: env.DOC_STORE_SKIP_UNCHANGED
  },

  logging: {
    level: env.LOG_LEVEL
  }
} as const

export type Config = typeof config

export default config
