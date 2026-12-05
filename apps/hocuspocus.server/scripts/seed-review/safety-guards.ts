/**
 * Local-only safety gates and CLI argument parsing for `make seed-local`.
 * Imports only `node:*` and `./types` so every gate runs before any client initializes.
 */

import { createHash } from 'node:crypto'
import net from 'node:net'

import type { SeedCliOptions, VerifiedLocalTargets } from './types'

export const probeTcpPort = (host: string, port: number, timeoutMs = 350): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = net.createConnection({ host, port })
    let settled = false
    const done = (ok: boolean) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(ok)
    }
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => done(true))
    socket.once('timeout', () => done(false))
    socket.once('error', () => done(false))
  })

const DEFAULT_SLUG = 'local-review'
const DEFAULT_WEB_URL = 'http://localhost:3000'
const DEFAULT_REST_API_URL = 'http://localhost:4000/api'
const ALLOWED_SLUG_RE = /^(?:local|review|seed)(?:-[a-z0-9]+)*$/
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1'])
const FORBIDDEN_SSL_MODES = new Set(['require', 'verify-ca', 'verify-full'])
// SHA-256 of the deterministic secret key emitted by Supabase CLI local dev; never valid on hosted projects.
const SUPABASE_CLI_LOCAL_SECRET_KEY_SHA256 =
  'c85debb55f2f204d868cc1552c42faa143b4c675f61363ab040dd50b5b5304cd'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const normalizeHost = (hostname: string): string => {
  const lower = hostname.trim().toLowerCase()
  return lower.startsWith('[') && lower.endsWith(']') ? lower.slice(1, -1) : lower
}

const isLoopbackHost = (hostname: string): boolean => LOOPBACK_HOSTS.has(normalizeHost(hostname))

const parseUrlOrThrow = (raw: string | undefined, label: string): URL => {
  if (!raw || !raw.trim()) {
    throw new Error(`Safety gate failed: ${label} is not set.`)
  }
  try {
    return new URL(raw.trim())
  } catch {
    throw new Error(`Safety gate failed: ${label} is not a valid URL.`)
  }
}

const assertHttpLoopbackUrl = (raw: string | undefined, label: string, gate: number): URL => {
  const parsed = parseUrlOrThrow(raw, label)
  if (parsed.protocol !== 'http:' || !isLoopbackHost(parsed.hostname)) {
    throw new Error(
      `Safety gate ${gate} failed: ${label} must use http:// on a loopback host (got ${parsed.origin}).`
    )
  }
  return parsed
}

const decodeJwtPayload = (token: string): Record<string, unknown> => {
  const parts = token.split('.')
  if (parts.length !== 3 || !parts[1]) {
    throw new Error('Safety gate failed: SUPABASE_SERVICE_ROLE_KEY is not a valid JWT.')
  }
  const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/')
  const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=')
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(padded, 'base64').toString('utf8'))
  } catch {
    throw new Error('Safety gate failed: SUPABASE_SERVICE_ROLE_KEY payload could not be decoded.')
  }
  if (!isRecord(parsed)) {
    throw new Error('Safety gate failed: SUPABASE_SERVICE_ROLE_KEY payload is not a JSON object.')
  }
  return parsed
}

export const printHelp = (): void => {
  console.log(`Usage: make seed-local [SLUG=local-review] [REVIEWER=<email|username>] [CLEAN=1] [ARGS="..."]

Options (via ARGS or direct bun invocation):
  --slug <slug>          Slug to seed (default: ${DEFAULT_SLUG}; must start with local, review, or seed)
  --user <email|handle>  Adopt an existing local user as owner and reviewer
  --fresh-reviewer       Use synthetic seed-reviewer@docs.plus.local even if a local human account exists
  --clean                Purge the target seed document (and companion pad) and all related data, then exit
  --dry-run              Run all 7 local-only safety gates and print target plan without writing
  --web-url <url>        Local webapp base URL (default: ${DEFAULT_WEB_URL})
  --rest-api-url <url>   Local REST API base URL for pad media (default: ${DEFAULT_REST_API_URL})
  --json                 Print machine-readable JSON summary to stdout
  -h, --help             Show this help message
`)
}

export const parseCliArgs = (
  argv: string[],
  env: NodeJS.ProcessEnv = process.env
): SeedCliOptions => {
  const options: SeedCliOptions = {
    slug: DEFAULT_SLUG,
    clean: false,
    dryRun: false,
    freshReviewer: false,
    webUrl: env.WEB_URL?.trim() || DEFAULT_WEB_URL,
    restApiUrl:
      env.NEXT_PUBLIC_RESTAPI_URL?.trim() || env.SERVER_RESTAPI_URL?.trim() || DEFAULT_REST_API_URL,
    json: false,
    help: false
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    switch (arg) {
      case '-h':
      case '--help':
        options.help = true
        break
      case '--clean':
        options.clean = true
        break
      case '--dry-run':
        options.dryRun = true
        break
      case '--fresh-reviewer':
        options.freshReviewer = true
        break
      case '--json':
        options.json = true
        break
      case '--slug': {
        const next = argv[++i]
        if (!next) throw new Error('--slug requires a value')
        options.slug = next.trim().toLowerCase()
        break
      }
      case '--user': {
        const next = argv[++i]
        if (!next) throw new Error('--user requires an email or username')
        options.user = next.trim()
        break
      }
      case '--web-url': {
        const next = argv[++i]
        if (!next) throw new Error('--web-url requires a URL')
        options.webUrl = next.trim().replace(/\/+$/, '')
        break
      }
      case '--rest-api-url': {
        const next = argv[++i]
        if (!next) throw new Error('--rest-api-url requires a URL')
        options.restApiUrl = next.trim().replace(/\/+$/, '')
        break
      }
      default:
        throw new Error(`Unknown option: ${arg}. Run with --help for usage.`)
    }
  }

  return options
}

/**
 * Seven fail-closed local-only safety gates. Throws immediately if any signal
 * suggests production, staging, hosted Supabase, remote Postgres, or S3 storage.
 */
export const assertLocalOnlyEnvironment = (
  options: SeedCliOptions,
  env: NodeJS.ProcessEnv = process.env
): VerifiedLocalTargets => {
  // Gate 1: Never run in production environment modes.
  for (const key of ['NODE_ENV', 'APP_ENV', 'ENVIRONMENT'] as const) {
    const value = env[key]?.trim().toLowerCase()
    if (value === 'production' || value === 'prod') {
      throw new Error(`Safety gate 1 failed: ${key}=${env[key]} is not allowed.`)
    }
  }

  // Gate 2: DATABASE_URL must target local loopback Postgres with a local database name.
  const dbUrl = parseUrlOrThrow(env.DATABASE_URL, 'DATABASE_URL')
  if (dbUrl.protocol !== 'postgres:' && dbUrl.protocol !== 'postgresql:') {
    throw new Error(
      `Safety gate 2 failed: DATABASE_URL must use postgres/postgresql protocol (got ${dbUrl.protocol}).`
    )
  }
  if (!isLoopbackHost(dbUrl.hostname)) {
    throw new Error(
      `Safety gate 2 failed: DATABASE_URL host "${dbUrl.hostname}" is not loopback (localhost/127.0.0.1/::1).`
    )
  }
  const dbName = dbUrl.pathname.replace(/^\/+/, '').trim()
  const allowedDbName =
    dbName === 'docsplus' ||
    dbName.endsWith('_local') ||
    dbName.endsWith('_dev') ||
    dbName.endsWith('_test')
  if (!allowedDbName) {
    throw new Error(
      `Safety gate 2 failed: DATABASE_URL database "${dbName}" is not a recognized local database (docsplus, *_local, *_dev, *_test).`
    )
  }
  const sslMode = dbUrl.searchParams.get('sslmode')?.trim().toLowerCase()
  if (sslMode && FORBIDDEN_SSL_MODES.has(sslMode)) {
    throw new Error(`Safety gate 2 failed: DATABASE_URL sslmode=${sslMode} is forbidden locally.`)
  }

  // Gate 3: SUPABASE_URL (and NEXT_PUBLIC_SUPABASE_URL if present) must be http:// loopback.
  const supabaseUrl = assertHttpLoopbackUrl(env.SUPABASE_URL, 'SUPABASE_URL', 3)
  const publicSupabaseRaw = env.NEXT_PUBLIC_SUPABASE_URL?.trim()
  if (publicSupabaseRaw) {
    assertHttpLoopbackUrl(publicSupabaseRaw, 'NEXT_PUBLIC_SUPABASE_URL', 3)
  }

  // Gate 4: SUPABASE_SERVICE_ROLE_KEY must be the deterministic Supabase CLI local dev key.
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  if (!serviceKey) {
    throw new Error('Safety gate 4 failed: SUPABASE_SERVICE_ROLE_KEY is not set.')
  }
  const serviceKeyHash = createHash('sha256').update(serviceKey).digest('hex')
  if (serviceKeyHash !== SUPABASE_CLI_LOCAL_SECRET_KEY_SHA256) {
    if (serviceKey.startsWith('sb_secret_')) {
      throw new Error(
        'Safety gate 4 failed: SUPABASE_SERVICE_ROLE_KEY is a non-local sb_secret key. Refusing to run against hosted Supabase.'
      )
    }
    const claims = decodeJwtPayload(serviceKey)
    if (claims.iss !== 'supabase-demo') {
      throw new Error(
        `Safety gate 4 failed: SUPABASE_SERVICE_ROLE_KEY issuer must be "supabase-demo" (got "${String(claims.iss ?? '')}"). Refusing to run against hosted Supabase.`
      )
    }
    if (claims.ref) {
      throw new Error(
        'Safety gate 4 failed: SUPABASE_SERVICE_ROLE_KEY carries a hosted project "ref" claim.'
      )
    }
  }

  // Gate 5: REDIS_HOST (if set) must be loopback and non-TLS.
  const redisHostRaw = env.REDIS_HOST?.trim() || null
  const redisPortRaw = env.REDIS_PORT?.trim() || null
  if (redisHostRaw && !isLoopbackHost(redisHostRaw)) {
    throw new Error(
      `Safety gate 5 failed: REDIS_HOST "${redisHostRaw}" is not loopback (localhost/127.0.0.1/::1).`
    )
  }
  if (env.REDIS_TLS?.trim().toLowerCase() === 'true') {
    throw new Error('Safety gate 5 failed: REDIS_TLS=true is not allowed for local seeding.')
  }

  // Gate 6: Slug allowlist and local loopback WEB_URL + REST API URL.
  const slug = options.slug.trim().toLowerCase()
  if (!ALLOWED_SLUG_RE.test(slug)) {
    throw new Error(
      `Safety gate 6 failed: slug "${slug}" must match ${ALLOWED_SLUG_RE.source} (e.g. local-review, review-chat, seed-v241).`
    )
  }
  const webUrl = assertHttpLoopbackUrl(options.webUrl, 'WEB_URL', 6)
  const restApiUrl = assertHttpLoopbackUrl(options.restApiUrl, 'REST API URL', 6)

  // Gate 7: Local media persistence must be enabled so purgeDocumentFootprint never touches S3/Spaces.
  if (env.PERSIST_TO_LOCAL_STORAGE?.trim().toLowerCase() !== 'true') {
    throw new Error(
      'Safety gate 7 failed: PERSIST_TO_LOCAL_STORAGE must equal "true" so document media cleanup stays strictly local (use `make seed-local`).'
    )
  }

  return {
    slug,
    companionSlug: `${slug}-notes`,
    webUrl: webUrl.origin,
    restApiUrl: restApiUrl.toString().replace(/\/+$/, ''),
    supabaseUrl: supabaseUrl.origin,
    dbHost: normalizeHost(dbUrl.hostname),
    dbPort: dbUrl.port ? Number(dbUrl.port) : 5432,
    dbName,
    supabaseHost: normalizeHost(supabaseUrl.hostname),
    supabasePort: supabaseUrl.port ? Number(supabaseUrl.port) : 80,
    redisHost: redisHostRaw ? normalizeHost(redisHostRaw) : null,
    redisPort: redisHostRaw ? (redisPortRaw ? Number(redisPortRaw) : 6379) : null
  }
}
