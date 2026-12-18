import type { PrismaClient } from '../../generated/prisma/client'
import type { ListUsersQuery } from '../../schemas/admin.schema'
import type { AdminSupabaseClient } from '../utils/supabase'
import { getUserDocumentCountsForIds } from './adminStats.service'

interface ListAdminUsersRow {
  id: string
  username: string | null
  email: string | null
  full_name: string | null
  avatar_url: string | null
  avatar_updated_at: string | null
  status: string
  created_at: string
  online_at: string | null
  deleted_at: string | null
  is_admin: boolean
  web: boolean
  ios: boolean
  android: boolean
  email_enabled: boolean
  total_count: number
}

export async function listUsers(
  prisma: PrismaClient,
  supabase: AdminSupabaseClient,
  query: ListUsersQuery
) {
  const offset = (query.page - 1) * query.limit
  const { data, error } = await supabase.rpc('list_admin_users', {
    p_search: query.search || null,
    p_role: query.role,
    p_status: query.status,
    p_delivery: query.delivery,
    p_sort_by: query.sortBy,
    p_sort_dir: query.sortDir,
    p_limit: query.limit,
    p_offset: offset
  })
  if (error) throw new Error(error.message)

  const rows = (data ?? []) as ListAdminUsersRow[]
  const total = rows.length > 0 ? Number(rows[0].total_count) : 0
  const docCountMap = await getUserDocumentCountsForIds(
    prisma,
    rows.map((r) => r.id)
  )

  return {
    data: rows.map((u) => ({
      id: u.id,
      username: u.username,
      email: u.email,
      full_name: u.full_name,
      avatar_url: u.avatar_url,
      avatar_updated_at: u.avatar_updated_at,
      status: u.status,
      created_at: u.created_at,
      online_at: u.online_at,
      deleted_at: u.deleted_at,
      is_admin: Boolean(u.is_admin),
      document_count: docCountMap.get(u.id) ?? 0,
      notifications: {
        web: Boolean(u.web),
        ios: Boolean(u.ios),
        android: Boolean(u.android),
        email: Boolean(u.email_enabled)
      }
    })),
    total,
    page: query.page,
    limit: query.limit,
    totalPages: Math.ceil(total / query.limit)
  }
}

interface OwnedDocCountsRow {
  live_count: bigint
  trashed_count: bigint
}

export async function getUserDetail(
  prisma: PrismaClient,
  supabase: AdminSupabaseClient,
  userId: string
) {
  const [userRes, adminRes, authRes, pushRes, ownedDocs, ownedDocCounts, workspaceMembersRes] =
    await Promise.allSettled([
      supabase
        .from('users')
        .select(
          'id, username, email, full_name, avatar_url, avatar_updated_at, status, created_at, online_at, deleted_at, notification_preferences'
        )
        .eq('id', userId)
        .maybeSingle(),
      supabase
        .from('admin_users')
        .select('user_id, created_at')
        .eq('user_id', userId)
        .maybeSingle(),
      supabase.auth.admin.getUserById(userId),
      supabase
        .from('push_subscriptions')
        .select(
          'id, device_name, platform, is_active, failed_count, last_error, last_used_at, created_at'
        )
        .eq('user_id', userId)
        .order('updated_at', { ascending: false })
        .limit(20),
      prisma.documentMetadata.findMany({
        where: { ownerId: userId },
        orderBy: { updatedAt: 'desc' },
        take: 25,
        select: {
          id: true,
          slug: true,
          documentId: true,
          title: true,
          isPrivate: true,
          readOnly: true,
          versionCount: true,
          headBytes: true,
          updatedAt: true,
          deletedAt: true
        }
      }),
      prisma.$queryRaw<OwnedDocCountsRow[]>`
        SELECT
          COUNT(*) FILTER (WHERE "deletedAt" IS NULL)::bigint AS live_count,
          COUNT(*) FILTER (WHERE "deletedAt" IS NOT NULL)::bigint AS trashed_count
        FROM "DocumentMetadata"
        WHERE "ownerId" = ${userId}
      `,
      supabase
        .from('workspace_members')
        .select('workspace_id, created_at', { count: 'exact' })
        .eq('member_id', userId)
        .limit(10)
    ])

  const profile = userRes.status === 'fulfilled' && !userRes.value.error ? userRes.value.data : null
  const authUser =
    authRes.status === 'fulfilled' && !authRes.value.error ? authRes.value.data.user : null

  if (!profile && !authUser) return null

  const email = profile?.email ?? authUser?.email ?? null
  let bounces: Array<{
    id: string
    bounce_type: string
    provider: string | null
    reason: string | null
    created_at: string
  }> = []
  if (email) {
    const { data: bounceRows } = await supabase
      .from('email_bounces')
      .select('id, bounce_type, provider, reason, created_at')
      .eq('email', email.toLowerCase())
      .order('created_at', { ascending: false })
      .limit(10)
    bounces = (bounceRows ?? []) as typeof bounces
  }

  const docs = ownedDocs.status === 'fulfilled' ? ownedDocs.value : []
  const countRow = ownedDocCounts.status === 'fulfilled' ? ownedDocCounts.value[0] : undefined
  const liveCount = countRow
    ? Number(countRow.live_count)
    : docs.filter((d) => d.deletedAt === null).length
  const trashedCount = countRow
    ? Number(countRow.trashed_count)
    : docs.filter((d) => d.deletedAt !== null).length
  const prefs = (profile?.notification_preferences ?? {}) as Record<string, unknown>

  return {
    id: userId,
    username: profile?.username ?? null,
    email,
    fullName: profile?.full_name ?? null,
    avatarUrl: profile?.avatar_url ?? null,
    avatarUpdatedAt: profile?.avatar_updated_at ?? null,
    status: profile?.status ?? 'OFFLINE',
    createdAt: profile?.created_at ?? authUser?.created_at ?? null,
    onlineAt: profile?.online_at ?? null,
    deletedAt: profile?.deleted_at ?? null,
    isAdmin: adminRes.status === 'fulfilled' && Boolean(adminRes.value.data),
    auth: authUser
      ? {
          provider: (authUser.app_metadata?.provider as string) || 'email',
          isAnonymous:
            Boolean(authUser.is_anonymous) || authUser.app_metadata?.provider === 'anonymous',
          emailConfirmedAt: authUser.email_confirmed_at ?? null,
          lastSignInAt: authUser.last_sign_in_at ?? null,
          bannedUntil: (authUser as { banned_until?: string | null }).banned_until ?? null
        }
      : null,
    delivery: {
      emailEnabled: prefs.email_enabled === true,
      emailFrequency: (prefs.email_frequency as string | undefined) ?? null,
      pushDevices:
        pushRes.status === 'fulfilled' && !pushRes.value.error ? (pushRes.value.data ?? []) : [],
      bounces
    },
    documents: {
      liveCount,
      trashedCount,
      items: docs.map((d) => ({
        id: d.id,
        slug: d.slug,
        title: d.title,
        isPrivate: d.isPrivate,
        readOnly: d.readOnly,
        versionCount: d.versionCount,
        headBytes: d.headBytes,
        updatedAt: d.updatedAt,
        deletedAt: d.deletedAt
      }))
    },
    joinedWorkspacesCount:
      workspaceMembersRes.status === 'fulfilled' && !workspaceMembersRes.value.error
        ? (workspaceMembersRes.value.count ?? 0)
        : 0
  }
}

export type SetAdminRoleResult =
  | { status: 'ok'; is_admin: boolean; changed: boolean }
  | { status: 'last_admin' }
  | { status: 'conflict'; message: string }
  | { status: 'error'; message: string }

export async function setAdminRole(
  supabase: AdminSupabaseClient,
  userId: string,
  grant: boolean,
  currentAdminId: string | undefined
): Promise<SetAdminRoleResult> {
  if (!grant) {
    const { data: revoked, error } = await supabase.rpc('admin_revoke_admin', { p_user_id: userId })
    if (error?.message === 'last_admin') return { status: 'last_admin' }
    if (error) return { status: 'error', message: error.message }
    return { status: 'ok', is_admin: false, changed: Boolean(revoked) }
  }

  const [profileRes, authRes] = await Promise.all([
    supabase.from('users').select('id, deleted_at').eq('id', userId).maybeSingle(),
    supabase.auth.admin.getUserById(userId)
  ])
  if (profileRes.error) return { status: 'error', message: profileRes.error.message }
  if (!profileRes.data) return { status: 'conflict', message: 'User profile not found' }
  if (profileRes.data.deleted_at) {
    return { status: 'conflict', message: 'Cannot grant admin role to an erased account' }
  }
  if (authRes.error || !authRes.data.user) {
    return { status: 'conflict', message: 'Auth account not found' }
  }
  const authUser = authRes.data.user as {
    is_anonymous?: boolean
    app_metadata?: Record<string, unknown>
    banned_until?: string | null
  }
  if (authUser.is_anonymous || authUser.app_metadata?.provider === 'anonymous') {
    return { status: 'conflict', message: 'Cannot grant admin role to an anonymous account' }
  }
  if (authUser.banned_until && new Date(authUser.banned_until).getTime() > Date.now()) {
    return { status: 'conflict', message: 'Cannot grant admin role to a banned account' }
  }

  const { data: existing } = await supabase
    .from('admin_users')
    .select('user_id')
    .eq('user_id', userId)
    .maybeSingle()

  if (existing) return { status: 'ok', is_admin: true, changed: false }

  const { error } = await supabase
    .from('admin_users')
    .insert({ user_id: userId, created_by: currentAdminId || null })
  if (error) return { status: 'error', message: error.message }
  return { status: 'ok', is_admin: true, changed: true }
}
