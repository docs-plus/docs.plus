import { resolveUserAvatarUrl } from '@docs.plus/pad-url'
import type { Logger } from 'pino'

import { chunkIds, mapWithConcurrency } from './concurrency'
import { documentsServiceLogger } from './logger'
import { getServiceRoleClient } from './supabase'

/**
 * The `public.users` columns every attribution surface renders, snake_case
 * preserved to mirror the table. Produced by `api/services/documents.service`
 * and injected, so no module selects these columns itself.
 */
export interface ProfileLite {
  id: string
  username?: string | null
  avatar_url: string | null
  avatar_updated_at: string | null
  full_name: string | null
  display_name: string | null
}

export type GetOwnerProfiles = (userIds: string[]) => Promise<ProfileLite[]>

/** The exact column list every attribution surface reads. Never add status or online_at (#434). */
const OWNER_PROFILE_COLUMNS = 'id, username, avatar_url, avatar_updated_at, full_name, display_name'
const PROFILE_CHUNK_SIZE = 100
const PROFILE_CHUNK_CONCURRENCY = 4

/**
 * Contractually fail-soft: `[]` rather than a throw. Attribution decorates a
 * payload, and an outage must drop the names, never the request.
 * Chunks `.in('id', ...)` to stay well below PostgREST URI-length limits (414).
 */
export const getOwnerProfiles: GetOwnerProfiles = async (userIds) => {
  if (userIds.length === 0) return []
  const supabase = getServiceRoleClient()
  if (!supabase) return []

  const chunks = chunkIds([...new Set(userIds)], PROFILE_CHUNK_SIZE)
  const settled = await mapWithConcurrency(chunks, PROFILE_CHUNK_CONCURRENCY, async (chunk) => {
    const { data, error } = await supabase
      .from('users')
      .select(OWNER_PROFILE_COLUMNS)
      .in('id', chunk)
    if (error) {
      documentsServiceLogger.warn(
        { err: error, count: chunk.length },
        'Owner profiles lookup failed'
      )
      return []
    }
    return (data ?? []) as ProfileLite[]
  })

  const rows: ProfileLite[] = []
  for (const entry of settled) {
    if (entry.status === 'fulfilled') rows.push(...entry.value)
  }
  return rows
}

// The pad render waits on this read, and the webapp aborts that render at 10 s
// (fetchDocument.ts). The shared 10 s Supabase bound would land after that abort,
// so a stalled read sent the pad to /500. A late name is worth less than the page (#596).
export const OWNER_PROFILE_DEADLINE_MS = 2000

/** The singular twin, same table and same columns, so the two cannot drift apart. */
export const getOwnerProfile = async (
  userId: string,
  supabase = getServiceRoleClient()
): Promise<ProfileLite | null> => {
  if (!supabase) return null
  // controller.abort(), as in timedFetch, so the error is an AbortError
  // and keeps the postgrest-js abort hint.
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), OWNER_PROFILE_DEADLINE_MS)
  try {
    const { data, error } = await supabase
      .from('users')
      .select(OWNER_PROFILE_COLUMNS)
      .eq('id', userId)
      .abortSignal(controller.signal)
      .maybeSingle()
    if (error) {
      documentsServiceLogger.warn({ err: error, userId }, 'Owner profile lookup failed')
      return null
    }
    return (data ?? null) as ProfileLite | null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Fail-soft profile map lookup shared across history and version read surfaces.
 * Returns `{}` on empty input or lookup failure so attribution outages never
 * abort the primary payload.
 */
export async function resolveProfileRecordSafe(
  userIds: readonly string[],
  getProfiles: GetOwnerProfiles = getOwnerProfiles,
  logger?: Pick<Logger, 'warn'>,
  logMessage = 'Attribution profile lookup failed'
): Promise<Record<string, ProfileLite>> {
  if (userIds.length === 0) return {}
  try {
    const profiles = await getProfiles([...userIds])
    return Object.fromEntries(profiles.map((profile) => [profile.id, profile]))
  } catch (err) {
    logger?.warn({ err, count: userIds.length }, logMessage)
    return {}
  }
}

export interface ActorEmailIdentity {
  name: string
  avatarUrl?: string
}

/** Projects a nullable `ProfileLite` into the sender display name & trusted avatar URL used in transactional emails. */
export const toActorEmailIdentity = (
  profile:
    | Pick<ProfileLite, 'id' | 'display_name' | 'full_name' | 'avatar_url' | 'avatar_updated_at'>
    | null
    | undefined,
  supabaseUrl?: string | null
): ActorEmailIdentity => ({
  name: profile?.display_name || profile?.full_name || 'Someone',
  avatarUrl:
    resolveUserAvatarUrl(
      {
        id: profile?.id,
        avatarUrl: profile?.avatar_url,
        avatarUpdatedAt: profile?.avatar_updated_at
      },
      supabaseUrl ?? null
    ) ?? undefined
})

export { distinctUserIds } from '../types/document.types'
