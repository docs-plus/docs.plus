import type { SupabaseClient } from '@supabase/supabase-js'

import { chunkIds } from '../../../lib/concurrency'
import { queueDocumentInviteEmail } from '../../../lib/email/queue'
import { validateEmailBatch } from '../../../lib/email/validateEmail'
import { AppError } from '../../../lib/errors'
import { getOwnerProfiles } from '../../../lib/profiles'
import { getServiceRoleClient } from '../../../lib/supabase'
import { isUuid } from '../../../lib/uuid'
import type {
  GetUserEmails,
  GetWorkspaceMembers,
  MatchedEmailUser,
  SharingDirectoryPort,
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
  supabase: SupabaseClient,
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
  const rows = (data ?? []) as SupabaseActiveUserRow[]
  return (
    rows.find((row) => row.email.trim().toLowerCase() === target && row.deleted_at == null) ?? null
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

    const page = (data ?? []) as WorkspaceMemberVisitRow[]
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
    for (const row of (data ?? []) as Array<{ id: string; email: string | null }>) {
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
  client?: SupabaseClient | null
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
  client?: SupabaseClient | null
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

  const bounceRows = (data ?? []) as Array<{ email: string; created_at: string }>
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

export const resolveSharingDirectoryPort = (
  overrides?: Partial<SharingDirectoryPort>
): SharingDirectoryPort => ({
  getProfiles: overrides?.getProfiles ?? getOwnerProfiles,
  getWorkspaceMembers: overrides?.getWorkspaceMembers ?? defaultGetWorkspaceMembers,
  getUserEmails: overrides?.getUserEmails ?? defaultGetUserEmails,
  lookupUsersByEmail: overrides?.lookupUsersByEmail ?? defaultLookupUsersByEmail,
  getSuppressedEmails: overrides?.getSuppressedEmails ?? defaultGetSuppressedEmails,
  validateEmails: overrides?.validateEmails ?? validateEmailBatch,
  enqueueInviteEmail: overrides?.enqueueInviteEmail ?? queueDocumentInviteEmail
})
