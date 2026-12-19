/**
 * Ghost account detection (SQL RPCs over auth.users — zero GoTrue paging loops, zero in-memory
 * caches) and safe erasure gate (#412, #427).
 */

import type { PrismaClient } from '../../generated/prisma/client'
import { mapWithConcurrency } from '../../lib/concurrency'
import { adminLogger } from '../../lib/logger'
import { maskEmail } from '../../lib/maskEmail'
import type { AppSupabaseClient } from '../../lib/supabase'

// Must match the bucket that packages/supabase/scripts/12-buckets.sql creates.
const AVATAR_BUCKET = 'user_avatars'
const ERASED_RECIPIENT = '<erased>'
const ANONYMOUS_CLEANUP_CONCURRENCY = 5

export type GhostType =
  | 'unconfirmed_magic_link'
  | 'abandoned_sso'
  | 'stale_unconfirmed'
  | 'never_signed_in'
  | 'stale_anonymous'
  | 'anonymous_session'
  | 'orphaned_auth'

export interface GhostAccount {
  id: string
  email: string | null
  username: string | null
  full_name: string | null
  provider: string
  created_at: string
  email_confirmed_at: string | null
  last_sign_in_at: string | null
  is_anonymous: boolean
  age_days: number
  has_public_profile: boolean
  ghost_type: GhostType
}

export type AuthUser = {
  id: string
  email?: string
  created_at: string
  email_confirmed_at?: string | null
  last_sign_in_at?: string | null
  is_anonymous?: boolean
  app_metadata?: Record<string, unknown>
}

export function isAnonymousAuthUser(user: AuthUser): boolean {
  return Boolean(user.is_anonymous) || user.app_metadata?.provider === 'anonymous'
}

export function classifyGhost(user: AuthUser, minAgeDays: number): GhostType | null {
  const isAnon = isAnonymousAuthUser(user)
  const ageDays = Math.floor((Date.now() - new Date(user.created_at).getTime()) / 86400000)

  if (isAnon) {
    if (ageDays >= 90) return 'stale_anonymous'
    if (ageDays >= minAgeDays) return 'anonymous_session'
    return null
  }

  if (ageDays < minAgeDays) return null

  const provider = (user.app_metadata?.provider as string) || 'email'
  // Check stale_unconfirmed (> 30d) BEFORE unconfirmed_magic_link so >30d accounts are not shadowed.
  if (!user.email_confirmed_at && ageDays > 30) return 'stale_unconfirmed'
  if (!user.email_confirmed_at && provider === 'email') return 'unconfirmed_magic_link'
  if (!user.email_confirmed_at && provider === 'google' && !user.last_sign_in_at)
    return 'abandoned_sso'
  if (!user.email_confirmed_at) return 'unconfirmed_magic_link'
  if (!user.last_sign_in_at) return 'never_signed_in'
  return null
}

/**
 * The one gate before any erasure. Re-reads the live auth user, who may have signed in since.
 * An owner request skips only the ghost check. Refuses unknown ids and admins.
 */
async function ghostDeleteRefusal(
  store: AccountStore,
  userId: string,
  policy: ErasurePolicy
): Promise<{ user: AuthUser } | { reason: string }> {
  const user = await store.readAuthUser(userId)
  if (!user) return { reason: 'User not found' }
  if (policy === 'ghost' && !classifyGhost(user, 0)) {
    return { reason: 'User is no longer a ghost account' }
  }
  return (await store.isAdmin(userId)) ? { reason: 'User is an admin' } : { user }
}

export interface GhostListParams {
  minAgeDays: number
  ghostType: string | null
  includeAnonymous: boolean
  page: number
  perPage: number
}

export interface GhostListResult {
  ghosts: GhostAccount[]
  total: number
  page: number
  perPage: number
  totalPages: number
}

export async function listGhostAccounts(
  client: AppSupabaseClient,
  params: GhostListParams
): Promise<GhostListResult> {
  const { minAgeDays, ghostType, includeAnonymous, page, perPage } = params
  const offset = (page - 1) * perPage

  const { data, error } = await client.rpc('list_ghost_accounts', {
    p_min_age_days: minAgeDays,
    p_ghost_type: ghostType || undefined,
    p_include_anonymous: includeAnonymous,
    p_limit: perPage,
    p_offset: offset
  })
  if (error) throw new Error(error.message)

  const rows = data ?? []
  const total = rows.length > 0 ? Number(rows[0].total_count) : 0

  return {
    ghosts: rows.map((r) => ({
      id: r.user_id,
      email: r.email,
      username: r.username,
      full_name: r.full_name,
      provider: r.provider,
      created_at: r.created_at,
      email_confirmed_at: r.email_confirmed_at,
      last_sign_in_at: r.last_sign_in_at,
      is_anonymous: r.is_anonymous,
      age_days: r.age_days,
      has_public_profile: r.has_public_profile,
      ghost_type: r.ghost_type as GhostType
    })),
    total,
    page,
    perPage,
    totalPages: Math.ceil(total / perPage)
  }
}

export interface GhostSummaryResult {
  total_auth_users: number
  total_public_users: number
  total_ghosts: number
  unconfirmed_magic_link: number
  stale_unconfirmed: number
  never_signed_in: number
  orphaned_auth: number
  total_anonymous: number
  stale_anonymous_90d: number
  never_active_public: number
  soft_deleted_public: number
}

const GHOST_SUMMARY_KEYS = [
  'total_auth_users',
  'total_public_users',
  'total_ghosts',
  'unconfirmed_magic_link',
  'stale_unconfirmed',
  'never_signed_in',
  'orphaned_auth',
  'total_anonymous',
  'stale_anonymous_90d',
  'never_active_public',
  'soft_deleted_public'
] as const satisfies readonly (keyof GhostSummaryResult)[]

function isGhostSummaryResult(
  value: Record<string, unknown>
): value is Record<string, unknown> & GhostSummaryResult {
  return GHOST_SUMMARY_KEYS.every((key) => typeof value[key] === 'number')
}

export async function getGhostSummary(
  client: AppSupabaseClient,
  minAgeDays = 7
): Promise<GhostSummaryResult> {
  const { data, error } = await client.rpc('get_ghost_accounts_summary', {
    p_min_age_days: minAgeDays
  })
  if (error) throw new Error(error.message)
  if (!data || typeof data !== 'object' || Array.isArray(data) || !isGhostSummaryResult(data)) {
    throw new Error('Unexpected ghost accounts summary payload')
  }

  return data
}

export async function fetchStaleAnonymousIds(
  client: AppSupabaseClient,
  minAgeDays: number,
  limit = 50
): Promise<{ ids: string[]; totalMatching: number }> {
  const { data, error } = await client.rpc('list_stale_anonymous_user_ids', {
    p_min_age_days: minAgeDays,
    p_limit: limit
  })
  if (error) throw new Error(error.message)

  const rows = data ?? []
  return {
    ids: rows.map((r) => r.user_id),
    totalMatching: rows.length > 0 ? Number(rows[0].total_matching) : 0
  }
}

export interface GhostDeletionImpact {
  message_count?: number
  channel_memberships?: number
  push_subscriptions?: number
  email_queue_items?: number
  notifications_received?: number
  has_blocking_messages?: boolean
}

const EMPTY_GHOST_IMPACT: Required<GhostDeletionImpact> = {
  message_count: 0,
  channel_memberships: 0,
  push_subscriptions: 0,
  email_queue_items: 0,
  notifications_received: 0,
  has_blocking_messages: false
}

export async function getGhostDeletionImpact(
  client: AppSupabaseClient,
  userId: string | undefined
): Promise<{ error: string } | { impact: GhostDeletionImpact }> {
  if (!userId) return { error: 'User ID is required' }
  const { data, error } = await client.rpc('get_user_deletion_impact', { p_user_id: userId })
  if (error) return { error: error.message }
  const impact = Array.isArray(data) ? data[0] : data
  return { impact: impact || EMPTY_GHOST_IMPACT }
}

const deletedUsername = (id: string): string => `deleted_${id.replace(/-/g, '').slice(0, 12)}`

async function removeAvatarObjects(client: AppSupabaseClient, userId: string): Promise<void> {
  const bucket = client.storage.from(AVATAR_BUCKET)
  const { data, error } = await bucket.list(userId)
  if (error) throw error
  if (!data || data.length === 0) return
  const removed = await bucket.remove(data.map((file) => `${userId}/${file.name}`))
  if (removed.error) throw removed.error
}

export interface ErasureTarget {
  id: string
  email: string | null
}

const deleteFavoritesForUser = (prisma: PrismaClient, userId: string) =>
  prisma.documentFavorite.deleteMany({ where: { userId } })

const deleteGrantsForUser = (prisma: PrismaClient, userId: string) =>
  prisma.documentGrant.deleteMany({ where: { userId } })

const deleteMirrorGrantsForUser = (client: AppSupabaseClient, userId: string) =>
  client.from('document_access_grants').delete().eq('user_id', userId)

const scrubSentEmailLogs = (prisma: PrismaClient, email: string | null) =>
  email
    ? prisma.emailSentLog.updateMany({
        where: { recipient: { equals: email, mode: 'insensitive' } },
        data: { recipient: ERASED_RECIPIENT }
      })
    : Promise.resolve({ count: 0 })

export type SoftDeleteOutcome =
  | { id: string; status: 'ok' }
  | { id: string; status: 'failed'; error: string }
  | { id: string; status: 'incomplete'; steps: string[] }

async function softDeleteUsers(
  client: AppSupabaseClient,
  prisma: PrismaClient,
  targets: ErasureTarget[]
): Promise<SoftDeleteOutcome[]> {
  const now = new Date().toISOString()
  return Promise.all(
    targets.map(async ({ id, email }) => {
      const stamp = await client
        .from('users')
        .update({ deleted_at: now })
        .eq('id', id)
        .is('deleted_at', null)
      if (stamp.error) return { id, status: 'failed', error: stamp.error.message }

      const { error } = await client
        .from('users')
        .update({
          full_name: null,
          avatar_url: null,
          avatar_updated_at: null,
          profile_data: {},
          notification_preferences: { email_enabled: false, push_enabled: false },
          username: deletedUsername(id)
        })
        .eq('id', id)
      if (error) return { id, status: 'failed', error: error.message }

      // Fail-closed mirror-first grant erasure: never delete Prisma grants if the Supabase mirror fails.
      const removeGrantsFailClosed = async (): Promise<
        { stage: 'ok' } | { stage: 'mirror' | 'prisma'; error: unknown }
      > => {
        try {
          const mirrorRes = await deleteMirrorGrantsForUser(client, id)
          if (mirrorRes.error) return { stage: 'mirror', error: mirrorRes.error }
        } catch (error) {
          return { stage: 'mirror', error }
        }
        try {
          await deleteGrantsForUser(prisma, id)
          return { stage: 'ok' }
        } catch (error) {
          return { stage: 'prisma', error }
        }
      }

      const [
        avatars,
        ban,
        pushRows,
        queuedEmail,
        memberships,
        channelMemberships,
        grantsOutcome,
        favorites,
        sentEmailLogs
      ] = await Promise.allSettled([
        removeAvatarObjects(client, id),
        client.auth.admin.updateUserById(id, { ban_duration: '876600h' }),
        client.from('push_subscriptions').delete().eq('user_id', id),
        client.from('email_queue').delete().eq('user_id', id).eq('status', 'pending'),
        client
          .from('workspace_members')
          .update({ left_at: now })
          .eq('member_id', id)
          .is('left_at', null),
        client
          .from('channel_members')
          .update({ left_at: now })
          .eq('member_id', id)
          .is('left_at', null),
        removeGrantsFailClosed(),
        deleteFavoritesForUser(prisma, id),
        scrubSentEmailLogs(prisma, email)
      ])
      const steps: string[] = []
      if (avatars.status === 'rejected') {
        adminLogger.error({ err: avatars.reason, userId: id }, 'Failed to remove avatar objects')
        steps.push('avatar removal')
      }
      const banError = ban.status === 'rejected' ? ban.reason : ban.value.error
      if (banError) {
        adminLogger.error({ err: banError, userId: id }, 'Failed to ban soft-deleted user')
        steps.push('ban')
      }
      const pushError = pushRows.status === 'rejected' ? pushRows.reason : pushRows.value.error
      if (pushError) {
        adminLogger.error({ err: pushError, userId: id }, 'Failed to remove push subscriptions')
        steps.push('push subscription removal')
      }
      const emailError =
        queuedEmail.status === 'rejected' ? queuedEmail.reason : queuedEmail.value.error
      if (emailError) {
        adminLogger.error({ err: emailError, userId: id }, 'Failed to remove queued email')
        steps.push('queued email removal')
      }
      const membershipError =
        memberships.status === 'rejected' ? memberships.reason : memberships.value.error
      if (membershipError) {
        adminLogger.error(
          { err: membershipError, userId: id },
          'Failed to mark workspace memberships left'
        )
        steps.push('workspace membership cleanup')
      }
      const channelMembershipError =
        channelMemberships.status === 'rejected'
          ? channelMemberships.reason
          : channelMemberships.value.error
      if (channelMembershipError) {
        adminLogger.error(
          { err: channelMembershipError, userId: id },
          'Failed to mark channel memberships left'
        )
        steps.push('channel membership cleanup')
      }
      if (grantsOutcome.status === 'rejected') {
        adminLogger.error(
          { err: grantsOutcome.reason, userId: id },
          'Failed to remove document access grants'
        )
        steps.push('mirrored grant removal')
      } else if (grantsOutcome.value.stage === 'mirror') {
        adminLogger.error(
          { err: grantsOutcome.value.error, userId: id },
          'Failed to remove mirrored document access grants'
        )
        steps.push('mirrored grant removal')
      } else if (grantsOutcome.value.stage === 'prisma') {
        adminLogger.error(
          { err: grantsOutcome.value.error, userId: id },
          'Failed to remove document grants'
        )
        steps.push('document grant removal')
      }
      if (favorites.status === 'rejected') {
        adminLogger.error(
          { err: favorites.reason, userId: id },
          'Failed to remove document favorites'
        )
        steps.push('favorite removal')
      }
      if (sentEmailLogs.status === 'rejected') {
        adminLogger.error(
          { err: sentEmailLogs.reason, userId: id },
          'Failed to scrub sent email logs'
        )
        steps.push('sent email log scrub')
      }
      return steps.length > 0 ? { id, status: 'incomplete', steps } : { id, status: 'ok' }
    })
  )
}

export type ErasurePolicy = 'ghost' | 'owner_request'

export type ErasureOutcome =
  | { id: string; status: 'refused'; reason: string }
  | { id: string; status: 'failed'; error: unknown }
  | { id: string; status: 'incomplete'; steps: string[] }
  | { id: string; status: 'soft_deleted'; reason?: string }
  | { id: string; status: 'hard_deleted' }

export type UnfinishedErasure = Extract<
  ErasureOutcome,
  { status: 'refused' | 'failed' | 'incomplete' }
>

export interface AccountStore {
  readAuthUser(id: string): Promise<AuthUser | null>
  isAdmin(id: string): Promise<boolean>
  readImpact(id: string): Promise<GhostDeletionImpact>
  ownedDocumentCounts(ids: string[]): Promise<Map<string, number>>
  softDelete(targets: ErasureTarget[]): Promise<SoftDeleteOutcome[]>
  hardDelete(target: ErasureTarget): Promise<void>
}

export function supabaseAccountStore(
  client: AppSupabaseClient,
  prisma: PrismaClient
): AccountStore {
  return {
    async readAuthUser(id) {
      const { data, error } = await client.auth.admin.getUserById(id)
      if (error && error.status !== 404) throw error
      return error || !data.user ? null : (data.user as AuthUser)
    },
    async isAdmin(id) {
      const admin = await client
        .from('admin_users')
        .select('user_id')
        .eq('user_id', id)
        .maybeSingle()
      if (admin.error) throw admin.error
      return !!admin.data
    },
    async readImpact(id) {
      const read = await getGhostDeletionImpact(client, id)
      if ('error' in read) throw new Error(read.error)
      return read.impact
    },
    async ownedDocumentCounts(ids) {
      const rows = await prisma.documentMetadata.groupBy({
        by: ['ownerId'],
        where: { ownerId: { in: ids } },
        _count: { _all: true }
      })
      return new Map(rows.flatMap((row) => (row.ownerId ? [[row.ownerId, row._count._all]] : [])))
    },
    softDelete: (targets) => softDeleteUsers(client, prisma, targets),
    async hardDelete({ id, email }) {
      const mirrorResult = await deleteMirrorGrantsForUser(client, id)
      if (mirrorResult.error) throw new Error(mirrorResult.error.message)
      await deleteGrantsForUser(prisma, id)
      await deleteFavoritesForUser(prisma, id)
      await scrubSentEmailLogs(prisma, email)
      const { error } = await client.auth.admin.deleteUser(id)
      if (error) throw new Error(error.message)
    }
  }
}

export const isUnfinishedErasure = (o: ErasureOutcome): o is UnfinishedErasure =>
  o.status === 'refused' || o.status === 'failed' || o.status === 'incomplete'

export function erasureFailureText(o: UnfinishedErasure): string {
  if (o.status === 'refused') return o.reason
  if (o.status === 'incomplete') return `${o.steps.join(' and ')} failed`
  return o.error instanceof Error ? o.error.message : 'Unknown error'
}

export async function eraseAccounts(
  store: AccountStore,
  policy: ErasurePolicy,
  rawIds: string[],
  { batch = false }: { batch?: boolean } = {}
): Promise<ErasureOutcome[]> {
  const ids = rawIds.map((id) => id.toLowerCase())
  const outcomes: ErasureOutcome[] = []
  const admitted: { id: string; email: string | null; impact?: GhostDeletionImpact }[] = []

  const checks = await Promise.all(
    ids.map(async (id): Promise<ErasureOutcome | (typeof admitted)[number]> => {
      try {
        const gate = await ghostDeleteRefusal(store, id, policy)
        if ('reason' in gate) return { id, status: 'refused', reason: gate.reason }
        const email = gate.user.email?.trim() || null
        return policy === 'ghost'
          ? { id, email, impact: await store.readImpact(id) }
          : { id, email }
      } catch (error) {
        return { id, status: 'failed', error }
      }
    })
  )
  for (const check of checks) {
    if ('status' in check) outcomes.push(check)
    else admitted.push(check)
  }

  const owned =
    policy === 'ghost' && (batch || admitted.length > 0)
      ? await store.ownedDocumentCounts(ids)
      : new Map<string, number>()

  const soft: { target: ErasureTarget; reason?: string }[] = []
  const hard: ErasureTarget[] = []
  for (const { id, email, impact } of admitted) {
    const target: ErasureTarget = { id, email }
    const documents = owned.get(id) ?? 0
    if (policy === 'owner_request') soft.push({ target })
    else if (documents > 0)
      soft.push({
        target,
        reason: `User owns ${documents} document(s) — soft-deleted + banned so they keep an owner`
      })
    else if (impact?.has_blocking_messages)
      soft.push({
        target,
        reason: `User has ${impact.message_count} messages — soft-deleted + banned to preserve history`
      })
    else hard.push(target)
  }

  if (soft.length > 0) {
    const results = await store.softDelete(soft.map((s) => s.target))
    results.forEach((r, i) => {
      if (r.status === 'ok')
        outcomes.push({ id: r.id, status: 'soft_deleted', reason: soft[i].reason })
      else if (r.status === 'failed')
        outcomes.push({ id: r.id, status: 'failed', error: new Error(r.error) })
      else outcomes.push(r)
    })
  }

  for (const target of hard) {
    try {
      await store.hardDelete(target)
      outcomes.push({ id: target.id, status: 'hard_deleted' })
    } catch (error) {
      outcomes.push({ id: target.id, status: 'failed', error })
    }
  }
  return outcomes
}

export type ResendGhostConfirmationResult =
  | { status: 'sent'; maskedEmail: string; ghostType: GhostType }
  | { status: 'not_found' }
  | { status: 'not_pending' }

export async function resendGhostConfirmation(
  client: AppSupabaseClient,
  userId: string
): Promise<ResendGhostConfirmationResult> {
  const { data, error: lookupError } = await client.auth.admin.getUserById(userId)
  if (lookupError && lookupError.status !== 404) throw lookupError
  if (lookupError || !data.user) return { status: 'not_found' }

  const authUser = data.user as AuthUser
  const ghostType = classifyGhost(authUser, 0)
  if (
    !authUser.email ||
    (ghostType !== 'unconfirmed_magic_link' && ghostType !== 'stale_unconfirmed')
  ) {
    return { status: 'not_pending' }
  }

  const { error } = await client.auth.resend({ type: 'signup', email: authUser.email })
  if (error) throw error

  return { status: 'sent', maskedEmail: maskEmail(authUser.email), ghostType }
}

/**
 * Intentionally bypasses `ghostDeleteRefusal` (maintainer ruling 2026-10-19):
 * deletes only stale anonymous auth sessions selected by `list_stale_anonymous_user_ids`.
 */
export async function cleanupAnonymousSessions(
  client: AppSupabaseClient,
  minAgeDays: number,
  batchLimit = 50
): Promise<{ deleted: number; failed: number; remaining: number }> {
  const { ids, totalMatching } = await fetchStaleAnonymousIds(client, minAgeDays, batchLimit)

  const settled = await mapWithConcurrency(ids, ANONYMOUS_CLEANUP_CONCURRENCY, (userId) =>
    client.auth.admin.deleteUser(userId)
  )
  let deleted = 0
  let failed = 0
  for (const outcome of settled) {
    if (outcome.status === 'fulfilled' && !outcome.value.error) deleted++
    else failed++
  }

  return { deleted, failed, remaining: Math.max(0, totalMatching - ids.length) }
}
