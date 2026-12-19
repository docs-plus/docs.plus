import { chunkIds } from '../../../lib/concurrency'
import { stampDocumentMembersLeft } from '../../../lib/documentAccessMirror'
import { queueEmail } from '../../../lib/email/queue'
import { validateEmailBatch } from '../../../lib/email/validateEmail'
import { AppError } from '../../../lib/errors'
import { getOwnerProfiles } from '../../../lib/profiles'
import { type AppSupabaseClient, getServiceRoleClient } from '../../../lib/supabase'
import { isUuid } from '../../../lib/uuid'
import type {
  DeleteChatBan,
  DocumentChatBanRow,
  GetUserEmails,
  GetWorkspaceMembers,
  InsertSharingNotification,
  ListChatBans,
  MatchedEmailUser,
  SharingDirectoryPort,
  UpsertChatBan,
  WorkspaceMemberVisitRow
} from '../types'

const SUPABASE_CHUNK_SIZE = 100
const MEMBERS_PAGE_SIZE = 1000
const DAY_MS = 86_400_000
const BOUNCE_SUPPRESSION_WINDOW_DAYS = 90

interface SupabaseActiveUserRow {
  id: string
  email: string
  deleted_at: string | null
  email_reenabled_at: string | null
}

const escapeIlike = (value: string): string => value.replace(/[\\%_]/g, (ch) => `\\${ch}`)

const serviceUnavailable = (message: string) => new AppError(message, 503, 'SERVICE_UNAVAILABLE')

const findActiveUserByEmail = async (
  supabase: AppSupabaseClient,
  target: string,
  errorMessage: string
): Promise<SupabaseActiveUserRow | null> => {
  const { data, error } = await supabase
    .from('users')
    .select('id, email, deleted_at, email_reenabled_at')
    .ilike('email', escapeIlike(target))
    .is('deleted_at', null)
    .limit(5)
  if (error) throw serviceUnavailable(errorMessage)
  return (
    (data ?? []).find(
      (row): row is SupabaseActiveUserRow =>
        typeof row.email === 'string' &&
        row.email.trim().toLowerCase() === target &&
        row.deleted_at == null
    ) ?? null
  )
}

/** Reads active workspace members by exact-case `workspace_id` through the service role. */
const defaultGetWorkspaceMembers: GetWorkspaceMembers = async (documentId) => {
  const client = getServiceRoleClient()
  if (!client) throw serviceUnavailable('Document people are unavailable')

  const rows: WorkspaceMemberVisitRow[] = []
  for (let from = 0; ; from += MEMBERS_PAGE_SIZE) {
    const { data, error } = await client
      .from('workspace_members')
      .select('member_id, created_at, updated_at')
      .eq('workspace_id', documentId)
      .is('left_at', null)
      .order('member_id')
      .range(from, from + MEMBERS_PAGE_SIZE - 1)
    if (error) throw serviceUnavailable('Document people are unavailable')

    const page = data ?? []
    rows.push(...page)
    if (page.length < MEMBERS_PAGE_SIZE) return rows
  }
}

/** Reads user emails from `public.users` via service role; fail-soft so outages drop emails only. */
const defaultGetUserEmails: GetUserEmails = async (userIds) => {
  const validIds = [...new Set(userIds.filter(isUuid))]
  const emails = new Map<string, string | null>()
  if (validIds.length === 0) return emails
  const supabase = getServiceRoleClient()
  if (!supabase) return emails

  const results = await Promise.all(
    chunkIds(validIds, SUPABASE_CHUNK_SIZE).map((chunk) =>
      supabase.from('users').select('id, email').in('id', chunk)
    )
  )
  for (const { data, error } of results) {
    if (error) continue
    for (const row of data ?? []) {
      emails.set(row.id, row.email ?? null)
    }
  }
  return emails
}

/**
 * Looks up non-deleted, confirmed, non-anonymous accounts by lowercase email (ADR-0005).
 * Fails closed with 503 on directory or Supabase Auth errors.
 */
export const defaultLookupUsersByEmail = async (
  emails: readonly string[],
  client?: AppSupabaseClient | null
): Promise<Map<string, MatchedEmailUser>> => {
  const normalized = [...new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean))]
  const matched = new Map<string, MatchedEmailUser>()
  if (normalized.length === 0) return matched

  const supabase = client !== undefined ? client : getServiceRoleClient()
  if (!supabase) throw serviceUnavailable('User directory is unavailable')

  const lookups = await Promise.all(
    normalized.map(async (target) => {
      const exact = await findActiveUserByEmail(supabase, target, 'User lookup failed')
      if (!exact) return null

      // ADR-0005: only confirmed non-anonymous accounts get direct grants.
      // Unconfirmed accounts receive a pending email invite instead.
      let authResult: Awaited<ReturnType<typeof supabase.auth.admin.getUserById>>
      try {
        authResult = await supabase.auth.admin.getUserById(exact.id)
      } catch {
        throw serviceUnavailable('User verification failed')
      }
      if (authResult.error) {
        if (authResult.error.status === 404) return null
        throw serviceUnavailable('User verification failed')
      }

      const authUser = authResult.data?.user
      if (!authUser) return null
      const isAnon =
        authUser.is_anonymous === true || authUser.app_metadata?.provider === 'anonymous'
      if (isAnon || !authUser.email_confirmed_at) return null
      if (authUser.email?.trim().toLowerCase() !== target) return null

      return { target, user: exact }
    })
  )

  for (const hit of lookups) {
    if (!hit) continue
    matched.set(hit.target, {
      id: hit.user.id,
      email: hit.user.email,
      emailReenabledAt: hit.user.email_reenabled_at
    })
  }
  return matched
}

/**
 * Checks hard bounces and complaints in `public.email_bounces` (90-day window, honoring
 * `users.email_reenabled_at`, matching SQL `internal.is_email_suppressed`). Fails closed on error.
 */
const defaultGetSuppressedEmails = async (
  emails: readonly string[],
  matchedUsers: ReadonlyMap<string, MatchedEmailUser>,
  now: Date,
  client?: AppSupabaseClient | null
): Promise<Set<string>> => {
  const normalized = [...new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean))]
  const suppressed = new Set<string>()
  if (normalized.length === 0) return suppressed

  const supabase = client !== undefined ? client : getServiceRoleClient()
  if (!supabase) throw serviceUnavailable('Email suppression check is unavailable')

  const cutoffIso = new Date(now.getTime() - BOUNCE_SUPPRESSION_WINDOW_DAYS * DAY_MS).toISOString()
  const { data, error } = await supabase
    .from('email_bounces')
    .select('email, created_at')
    .in('email', normalized)
    .in('bounce_type', ['hard', 'complaint'])
    .gt('created_at', cutoffIso)

  if (error) throw serviceUnavailable('Email suppression lookup failed')

  const bounceRows = data ?? []
  if (bounceRows.length === 0) return suppressed

  const reenabledByEmail = new Map<string, string | null>()
  for (const [email, user] of matchedUsers) {
    reenabledByEmail.set(email.trim().toLowerCase(), user.emailReenabledAt)
  }

  // Look up `email_reenabled_at` for bounced addresses outside `matchedUsers`.
  // That keeps admin bounce re-enable honored for unconfirmed and resend flows.
  const unlookedUpBounced = [
    ...new Set(
      bounceRows
        .map((row) => row.email.trim().toLowerCase())
        .filter((key) => !reenabledByEmail.has(key))
    )
  ]
  if (unlookedUpBounced.length > 0) {
    const reenableRows = await Promise.all(
      unlookedUpBounced.map(async (target) => {
        const exact = await findActiveUserByEmail(
          supabase,
          target,
          'Email suppression lookup failed'
        )
        return { target, reenabledAt: exact?.email_reenabled_at ?? null }
      })
    )
    for (const entry of reenableRows) {
      reenabledByEmail.set(entry.target, entry.reenabledAt)
    }
  }

  for (const row of bounceRows) {
    const key = row.email.trim().toLowerCase()
    const reenabledAt = reenabledByEmail.get(key)
    if (reenabledAt && Date.parse(row.created_at) <= Date.parse(reenabledAt)) continue
    suppressed.add(key)
  }
  return suppressed
}

const defaultListChatBans: ListChatBans = async (documentId) => {
  const supabase = getServiceRoleClient()
  if (!supabase) throw serviceUnavailable('Chat moderation is unavailable')

  const { data, error } = await supabase
    .from('document_chat_bans')
    .select('user_id, banned_by, created_at')
    .eq('document_id', documentId)
    .order('created_at', { ascending: false })

  if (error) throw serviceUnavailable('Chat moderation list could not be loaded')
  return (data ?? []).map((row): DocumentChatBanRow => ({
    userId: row.user_id,
    bannedBy: row.banned_by,
    createdAt: row.created_at
  }))
}

const defaultUpsertChatBan: UpsertChatBan = async ({ documentId, userId, bannedBy }) => {
  const supabase = getServiceRoleClient()
  if (!supabase) throw serviceUnavailable('Chat moderation is unavailable')

  const { data, error } = await supabase
    .from('document_chat_bans')
    .upsert(
      { document_id: documentId, user_id: userId, banned_by: bannedBy },
      { onConflict: 'document_id,user_id' }
    )
    .select('user_id, banned_by, created_at')
    .single()

  if (error || !data) throw serviceUnavailable('Could not update chat ban')
  return { userId: data.user_id, bannedBy: data.banned_by, createdAt: data.created_at }
}

const defaultDeleteChatBan: DeleteChatBan = async ({ documentId, userId }) => {
  const supabase = getServiceRoleClient()
  if (!supabase) throw serviceUnavailable('Chat moderation is unavailable')

  const { error } = await supabase
    .from('document_chat_bans')
    .delete()
    .eq('document_id', documentId)
    .eq('user_id', userId)

  if (error) throw serviceUnavailable('Could not remove chat ban')
}

export const defaultInsertNotification = async (
  {
    recipientUserId,
    senderUserId,
    type,
    messagePreview,
    actionUrl
  }: Parameters<InsertSharingNotification>[0],
  client?: AppSupabaseClient | null
): Promise<void> => {
  if (!isUuid(recipientUserId) || !isUuid(senderUserId)) return
  const supabase = client !== undefined ? client : getServiceRoleClient()
  if (!supabase) return

  // `channel_id` and `message_id` stay NULL because a document may have no chat channels yet.
  // Never pass raw `dpt_` tokens in `actionUrl` (bell rows carry `allowCopyLink: true`).
  const { error } = await supabase.from('notifications').insert({
    receiver_user_id: recipientUserId,
    sender_user_id: senderUserId,
    type,
    channel_id: null,
    message_id: null,
    message_preview: messagePreview,
    action_url: actionUrl
  })
  if (error) {
    throw new Error(`Failed to insert sharing notification: ${error.message}`)
  }
}

export const resolveSharingDirectoryPort = (
  overrides?: Partial<SharingDirectoryPort>
): SharingDirectoryPort => ({
  getProfiles: overrides?.getProfiles ?? getOwnerProfiles,
  getWorkspaceMembers: overrides?.getWorkspaceMembers ?? defaultGetWorkspaceMembers,
  getUserEmails: overrides?.getUserEmails ?? defaultGetUserEmails,
  lookupUsersByEmail: overrides?.lookupUsersByEmail ?? defaultLookupUsersByEmail,
  getSuppressedEmails: overrides?.getSuppressedEmails ?? defaultGetSuppressedEmails,
  validateEmails: overrides?.validateEmails ?? validateEmailBatch,
  enqueueEmail: overrides?.enqueueEmail ?? queueEmail,
  insertNotification: overrides?.insertNotification ?? defaultInsertNotification,
  listChatBans: overrides?.listChatBans ?? defaultListChatBans,
  upsertChatBan: overrides?.upsertChatBan ?? defaultUpsertChatBan,
  deleteChatBan: overrides?.deleteChatBan ?? defaultDeleteChatBan,
  stampChatBanMembersLeft: overrides?.stampChatBanMembersLeft ?? stampDocumentMembersLeft
})
