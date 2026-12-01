import { adminLogger } from '../../lib/logger'
import { getRedisClient } from '../../lib/redis'
import { MCP_USAGE_MAX_DAYS, readMcpUsage } from '../../modules/mcp/infra/usageStore'
import type { McpUsage } from '../../modules/mcp/types'
import { getSupabaseClient } from '../utils/supabase'

const UNKNOWN_APP = 'Unknown app'
const OAUTH_CLIENTS_PER_PAGE = 1000
const OAUTH_CLIENTS_TTL_MS = 5 * 60 * 1000
const MCP_USAGE_TTL_MS = 60 * 1000

type OAuthClientRecord = {
  client_id: string
  client_name?: string | null
  created_at: string
  redirect_uris: string[]
}

let oauthClientsCache: { expiresAt: number; value: OAuthClientRecord[] | null } | null = null
let oauthClientsInFlight: Promise<OAuthClientRecord[] | null> | null = null

const mcpUsageCache = new Map<number, { expiresAt: number; value: McpUsage | null }>()
const mcpUsageInFlight = new Map<number, Promise<McpUsage | null>>()

const originOf = (uri: string): string | null => {
  try {
    return new URL(uri).origin
  } catch {
    return null
  }
}

// A count of 1 to 4 people could point at one person, so it never leaves the server.
const maskSmallCount = (count: number): number | '<5' => (count > 0 && count < 5 ? '<5' : count)

/**
 * GoTrue v2.196 ignores page/per_page here and returns every client, so one large call
 * cached for 5 minutes with single-flight deduplication avoids repeated scans.
 */
async function listOAuthClients(): Promise<OAuthClientRecord[] | null> {
  const now = Date.now()
  if (oauthClientsCache && oauthClientsCache.expiresAt > now) {
    return oauthClientsCache.value
  }
  if (oauthClientsInFlight) return oauthClientsInFlight

  oauthClientsInFlight = (async () => {
    const supabase = getSupabaseClient()
    if (!supabase) return null
    const { data, error } = await supabase.auth.admin.oauth.listClients({
      perPage: OAUTH_CLIENTS_PER_PAGE
    })
    if (error) {
      adminLogger.warn({ err: error }, 'Failed to list OAuth clients')
      return null
    }
    const clients = (data.clients ?? []) as OAuthClientRecord[]
    if (data.total > clients.length) {
      adminLogger.warn(
        { total: data.total, returned: clients.length },
        'OAuth client list is paged; the rest count as Unknown app'
      )
    }
    oauthClientsCache = { expiresAt: Date.now() + OAUTH_CLIENTS_TTL_MS, value: clients }
    return clients
  })().finally(() => {
    oauthClientsInFlight = null
  })

  return oauthClientsInFlight
}

async function readMcpUsageCached(days: number): Promise<McpUsage | null> {
  const now = Date.now()
  const hit = mcpUsageCache.get(days)
  if (hit && hit.expiresAt > now) return hit.value

  const existing = mcpUsageInFlight.get(days)
  if (existing) return existing

  const promise = readMcpUsage(getRedisClient(), days)
    .then((value) => {
      if (value !== null) {
        mcpUsageCache.set(days, { expiresAt: Date.now() + MCP_USAGE_TTL_MS, value })
      }
      return value
    })
    .finally(() => {
      mcpUsageInFlight.delete(days)
    })

  mcpUsageInFlight.set(days, promise)
  return promise
}

function summarizeMcpErrors(usage: McpUsage | null) {
  const tools = usage?.tools ?? []
  const totalCalls = tools.reduce((sum, t) => sum + t.calls, 0)
  const failedCalls = tools.filter((t) => t.outcome !== 'ok').reduce((sum, t) => sum + t.calls, 0)
  const errorRate = totalCalls > 0 ? Math.round((failedCalls / totalCalls) * 1000) / 10 : null
  return { totalCalls, failedCalls, errorRate }
}

/** Counts are grouped by app name, never by client id or caller. */
export async function getMcpUsageView(days: number) {
  const [usage, clients] = await Promise.all([readMcpUsageCached(days), listOAuthClients()])
  const nameOf = new Map(clients?.map((client) => [client.client_id, client.client_name ?? '']))
  const appCalls = new Map<string, number>()
  for (const [clientId, calls] of Object.entries(usage?.clientCalls ?? {})) {
    const name = nameOf.get(clientId) || UNKNOWN_APP
    appCalls.set(name, (appCalls.get(name) ?? 0) + calls)
  }
  const { totalCalls, failedCalls, errorRate } = summarizeMcpErrors(usage)
  return {
    available: usage !== null,
    totalCalls,
    failedCalls,
    errorRate,
    days: usage?.days.map((day) => ({ ...day, callers: maskSmallCount(day.callers) })) ?? [],
    callers: maskSmallCount(usage?.callers ?? 0),
    tools: usage?.tools ?? [],
    apps: [...appCalls].map(([name, calls]) => ({ name, calls })).sort((a, b) => b.calls - a.calls),
    registeredApps:
      clients
        ?.map((client) => ({
          name: client.client_name || UNKNOWN_APP,
          createdAt: client.created_at,
          redirectOrigins: [
            ...new Set(client.redirect_uris.map(originOf).filter((o) => o !== null))
          ]
        }))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)) ?? null
  }
}

export async function getMcpOverviewSummary(days: number) {
  const windowDays = Math.min(days, MCP_USAGE_MAX_DAYS)
  const [usage, clients] = await Promise.all([readMcpUsageCached(windowDays), listOAuthClients()])
  const { totalCalls, failedCalls, errorRate } = summarizeMcpErrors(usage)
  return {
    available: usage !== null,
    windowDays,
    totalCalls,
    failedCalls,
    errorRate,
    callers: maskSmallCount(usage?.callers ?? 0),
    registeredAppsCount: clients ? clients.length : null
  }
}
