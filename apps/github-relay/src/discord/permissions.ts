import type {
  ChannelHealthSnapshot,
  ChannelKey,
  ChannelPermissionCheckResult,
  ChannelPermissionStatus,
  DiscordPermissionOverwrite,
  DiscordRolePermissions
} from '../types.ts'
import { DISCORD_API_BASE, discordRequestWithRetry } from './client.ts'

const ADMINISTRATOR_BIT = 1n << 3n
const VIEW_CHANNEL_BIT = 1n << 10n
const SEND_MESSAGES_BIT = 1n << 11n
const EMBED_LINKS_BIT = 1n << 14n
const READ_MESSAGE_HISTORY_BIT = 1n << 16n

const SUPPORTED_CHANNEL_TYPES = new Set([0, 5])
const ROLE_OVERWRITE_TYPE = 0
const MEMBER_OVERWRITE_TYPE = 1

export const REQUIRED_CHANNEL_PERMISSIONS = [
  ['VIEW_CHANNEL', VIEW_CHANNEL_BIT],
  ['SEND_MESSAGES', SEND_MESSAGES_BIT],
  ['EMBED_LINKS', EMBED_LINKS_BIT],
  ['READ_MESSAGE_HISTORY', READ_MESSAGE_HISTORY_BIT]
] as const

function parseBits(value: string | undefined | null): bigint {
  if (!value || !/^\d+$/.test(value)) return 0n
  return BigInt(value)
}

function isTransientStatus(status: number): boolean {
  return status === 0 || status === 429 || status >= 500
}

/** Evaluates effective Discord permissions for one channel, matching Discord overwrite precedence. */
export function computeEffectiveChannelPermissions(params: {
  guildId: string
  userId: string
  memberRoleIds: readonly string[]
  guildRoles: readonly DiscordRolePermissions[]
  overwrites: readonly DiscordPermissionOverwrite[]
}): bigint {
  const rolePermissions = new Map<string, bigint>()
  for (const role of params.guildRoles) {
    rolePermissions.set(role.id, parseBits(role.permissions))
  }

  let perms = rolePermissions.get(params.guildId) ?? 0n
  for (const roleId of params.memberRoleIds) {
    perms |= rolePermissions.get(roleId) ?? 0n
  }

  if ((perms & ADMINISTRATOR_BIT) === ADMINISTRATOR_BIT) {
    return ~0n
  }

  const everyoneOverwrite = params.overwrites.find(
    (ow) => ow.type === ROLE_OVERWRITE_TYPE && ow.id === params.guildId
  )
  if (everyoneOverwrite) {
    perms &= ~parseBits(everyoneOverwrite.deny)
    perms |= parseBits(everyoneOverwrite.allow)
  }

  let roleAllow = 0n
  let roleDeny = 0n
  for (const roleId of params.memberRoleIds) {
    const ow = params.overwrites.find(
      (item) => item.type === ROLE_OVERWRITE_TYPE && item.id === roleId
    )
    if (ow) {
      roleAllow |= parseBits(ow.allow)
      roleDeny |= parseBits(ow.deny)
    }
  }
  perms &= ~roleDeny
  perms |= roleAllow

  const memberOverwrite = params.overwrites.find(
    (ow) => ow.type === MEMBER_OVERWRITE_TYPE && ow.id === params.userId
  )
  if (memberOverwrite) {
    perms &= ~parseBits(memberOverwrite.deny)
    perms |= parseBits(memberOverwrite.allow)
  }

  if ((perms & VIEW_CHANNEL_BIT) === 0n) {
    return 0n
  }

  return perms
}

export function findMissingChannelPermissions(effectiveBits: bigint): string[] {
  const missing: string[] = []
  for (const [name, bit] of REQUIRED_CHANNEL_PERMISSIONS) {
    if ((effectiveBits & bit) === 0n) {
      missing.push(name)
    }
  }
  return missing
}

async function discordGet(
  botToken: string,
  path: string,
  opts?: { maxAttempts?: number; backoffBaseMs?: number }
): Promise<{ ok: boolean; status: number; data: unknown; networkError?: string }> {
  try {
    const res = await discordRequestWithRetry({
      botToken,
      method: 'GET',
      url: `${DISCORD_API_BASE}${path}`,
      maxAttempts: opts?.maxAttempts ?? 2,
      backoffBaseMs: opts?.backoffBaseMs ?? 300
    })
    let data: unknown = null
    try {
      data = JSON.parse(res.body)
    } catch {
      data = res.body
    }
    return { ok: res.ok, status: res.status, data }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { ok: false, status: 0, data: null, networkError: message }
  }
}

function formatDiscordError(status: number, data: unknown, networkError?: string): string {
  if (networkError) return `network error (${networkError})`
  if (data && typeof data === 'object' && 'message' in data) {
    const msg = String((data as { message?: unknown }).message ?? '')
    const code = 'code' in data ? (data as { code?: unknown }).code : undefined
    return code !== undefined
      ? `HTTP ${status} (${String(code)}: ${msg})`
      : `HTTP ${status} (${msg})`
  }
  return `HTTP ${status}`
}

function classifyFailureStatus(status: number): ChannelPermissionStatus {
  return isTransientStatus(status) ? 'error' : 'denied'
}

export async function checkDiscordChannelPermissions(
  botToken: string,
  channels: Record<ChannelKey, string>,
  opts?: { maxAttempts?: number; backoffBaseMs?: number }
): Promise<ChannelPermissionCheckResult[]> {
  const orderedKeys: ChannelKey[] = ['github', 'releases', 'triage']
  const targets: Array<{ channelKey: ChannelKey; channelId: string }> = []
  const seenIds = new Set<string>()
  for (const key of orderedKeys) {
    const id = channels[key]
    if (!id || seenIds.has(id)) continue
    seenIds.add(id)
    targets.push({ channelKey: key, channelId: id })
  }

  const meRes = await discordGet(botToken, '/users/@me', opts)
  if (!meRes.ok || !meRes.data || typeof meRes.data !== 'object' || !('id' in meRes.data)) {
    const status = classifyFailureStatus(meRes.status)
    const err = formatDiscordError(meRes.status, meRes.data, meRes.networkError)
    return targets.map((t) => ({
      channelKey: t.channelKey,
      channelId: t.channelId,
      channelName: null,
      status,
      ok: false,
      missing: [],
      error: `Failed to fetch bot identity: ${err}`
    }))
  }
  const botUserId = String((meRes.data as { id: string }).id)

  const guildCache = new Map<
    string,
    | { ok: true; memberRoleIds: string[]; guildRoles: DiscordRolePermissions[] }
    | { ok: false; status: ChannelPermissionStatus; error: string }
  >()

  async function loadGuildContext(
    guildId: string
  ): Promise<
    | { ok: true; memberRoleIds: string[]; guildRoles: DiscordRolePermissions[] }
    | { ok: false; status: ChannelPermissionStatus; error: string }
  > {
    const cached = guildCache.get(guildId)
    if (cached) return cached

    const [memberRes, rolesRes] = await Promise.all([
      discordGet(botToken, `/guilds/${guildId}/members/${botUserId}`, opts),
      discordGet(botToken, `/guilds/${guildId}/roles`, opts)
    ])
    if (!memberRes.ok || !memberRes.data || typeof memberRes.data !== 'object') {
      const result = {
        ok: false as const,
        status: classifyFailureStatus(memberRes.status),
        error: `Failed to fetch bot member in guild ${guildId}: ${formatDiscordError(memberRes.status, memberRes.data, memberRes.networkError)}`
      }
      guildCache.set(guildId, result)
      return result
    }
    if (!rolesRes.ok || !Array.isArray(rolesRes.data)) {
      const result = {
        ok: false as const,
        status: classifyFailureStatus(rolesRes.status),
        error: `Failed to fetch roles in guild ${guildId}: ${formatDiscordError(rolesRes.status, rolesRes.data, rolesRes.networkError)}`
      }
      guildCache.set(guildId, result)
      return result
    }

    const memberRoleIds = Array.isArray((memberRes.data as { roles?: unknown }).roles)
      ? (memberRes.data as { roles: unknown[] }).roles.map(String)
      : []
    const guildRoles = rolesRes.data
      .filter((r): r is DiscordRolePermissions => Boolean(r && typeof r === 'object' && 'id' in r))
      .map((r) => ({ id: String(r.id), permissions: String(r.permissions ?? '0') }))

    const result = { ok: true as const, memberRoleIds, guildRoles }
    guildCache.set(guildId, result)
    return result
  }

  const results: ChannelPermissionCheckResult[] = []
  for (const target of targets) {
    const chRes = await discordGet(botToken, `/channels/${target.channelId}`, opts)
    if (!chRes.ok || !chRes.data || typeof chRes.data !== 'object') {
      results.push({
        channelKey: target.channelKey,
        channelId: target.channelId,
        channelName: null,
        status: classifyFailureStatus(chRes.status),
        ok: false,
        missing: [],
        error: `Cannot read channel: ${formatDiscordError(chRes.status, chRes.data, chRes.networkError)}`
      })
      continue
    }

    const ch = chRes.data as {
      name?: string
      type?: number
      guild_id?: string
      permission_overwrites?: DiscordPermissionOverwrite[]
    }
    const channelName = ch.name ? `#${ch.name}` : null

    if (typeof ch.type === 'number' && !SUPPORTED_CHANNEL_TYPES.has(ch.type)) {
      results.push({
        channelKey: target.channelKey,
        channelId: target.channelId,
        channelName,
        status: 'denied',
        ok: false,
        missing: [],
        error: `Unsupported channel type ${ch.type} (expected guild text or announcement)`
      })
      continue
    }

    if (!ch.guild_id) {
      results.push({
        channelKey: target.channelKey,
        channelId: target.channelId,
        channelName,
        status: 'denied',
        ok: false,
        missing: [],
        error: 'Channel has no guild_id'
      })
      continue
    }

    const guildCtx = await loadGuildContext(ch.guild_id)
    if (!guildCtx.ok) {
      results.push({
        channelKey: target.channelKey,
        channelId: target.channelId,
        channelName,
        status: guildCtx.status,
        ok: false,
        missing: [],
        error: guildCtx.error
      })
      continue
    }

    const effective = computeEffectiveChannelPermissions({
      guildId: ch.guild_id,
      userId: botUserId,
      memberRoleIds: guildCtx.memberRoleIds,
      guildRoles: guildCtx.guildRoles,
      overwrites: ch.permission_overwrites ?? []
    })
    const missing = findMissingChannelPermissions(effective)
    results.push({
      channelKey: target.channelKey,
      channelId: target.channelId,
      channelName,
      status: missing.length === 0 ? 'ok' : 'denied',
      ok: missing.length === 0,
      missing
    })
  }

  return results
}

export function buildChannelHealthSnapshot(
  results: ChannelPermissionCheckResult[],
  checkedAt = new Date().toISOString()
): ChannelHealthSnapshot {
  const hasDenied = results.some((r) => r.status === 'denied')
  const hasTransientError = results.some((r) => r.status === 'error')
  return {
    checkedAt,
    ok: !hasDenied && !hasTransientError && results.length > 0,
    hasDenied,
    hasTransientError,
    results
  }
}

export function formatPermissionCheckLine(result: ChannelPermissionCheckResult): string {
  const label = result.channelName
    ? `${result.channelKey} (${result.channelName}, ${result.channelId})`
    : `${result.channelKey} (${result.channelId})`
  if (result.ok) {
    return `${label}: OK`
  }
  if (result.error) {
    return `${label}: ${result.error}`
  }
  return `${label}: missing ${result.missing.join(', ')}`
}
