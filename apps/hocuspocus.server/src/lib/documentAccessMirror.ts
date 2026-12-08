import type { SupabaseClient } from '@supabase/supabase-js'

import { chunkIds } from './concurrency'
import type { DocumentRole, GeneralAccess } from './documentAccess'
import { AppError } from './errors'
import { logger } from './logger'
import { getServiceRoleClient } from './supabase'
import { isUuid } from './uuid'

const mirrorLogger = logger.child({ service: 'document-access-mirror' })

const GRANT_SYNC_CHUNK_SIZE = 100
const SUPABASE_CHUNK_SIZE = 100
const SUPABASE_PAGE_SIZE = 1000

const unavailable = () =>
  new AppError('Document access could not be saved', 503, 'SERVICE_UNAVAILABLE')

export const isMirrorUnavailableError = (err: unknown): err is AppError =>
  err instanceof AppError && err.statusCode === 503

const requireClient = (documentId: string, client?: SupabaseClient | null): SupabaseClient => {
  const supabase = client ?? getServiceRoleClient()
  if (!supabase) {
    mirrorLogger.error({ documentId }, 'No service-role client')
    throw unavailable()
  }
  return supabase
}

export interface DocumentAccessMirrorParams {
  documentId: string
  generalAccess?: GeneralAccess
  isPrivate?: boolean
  ownerId: string | null
  isDeleted: boolean
}

/**
 * Mirrors document access, owner, and Trash state into Supabase `public.document_access`.
 * Fails closed with 503 when the client is missing or the upsert errors.
 */
export const writeDocumentAccessMirror = async (
  params: DocumentAccessMirrorParams,
  client?: SupabaseClient | null
): Promise<void> => {
  const supabase = requireClient(params.documentId, client)
  const generalAccess: GeneralAccess =
    params.generalAccess ?? (params.isPrivate ? 'invite' : 'edit')
  const isPrivate = generalAccess === 'invite'

  const { error } = await supabase.from('document_access').upsert(
    {
      document_id: params.documentId,
      is_private: isPrivate,
      general_access: generalAccess,
      owner_id: params.ownerId,
      is_deleted: params.isDeleted,
      updated_at: new Date().toISOString()
    },
    { onConflict: 'document_id' }
  )
  if (error) {
    mirrorLogger.error({ err: error, documentId: params.documentId }, 'Mirror write failed')
    throw unavailable()
  }
}

/**
 * Mirrors an owned public `edit` doc after creation without failing creation.
 * Logs at `warn` because owner-gated RPCs need the row until repaired.
 */
export const mirrorOwnedDocumentAccessBestEffort = async (
  params: {
    documentId: string
    ownerId: string | null
    writeMirror?: typeof writeDocumentAccessMirror
  },
  client?: SupabaseClient | null
): Promise<void> => {
  if (!params.ownerId) return
  const writer = params.writeMirror ?? writeDocumentAccessMirror
  try {
    await writer(
      {
        documentId: params.documentId,
        generalAccess: 'edit',
        isPrivate: false,
        ownerId: params.ownerId,
        isDeleted: false
      },
      client
    )
  } catch (err) {
    mirrorLogger.warn(
      { err, documentId: params.documentId },
      'Best-effort owned document mirror write skipped'
    )
  }
}

interface DocumentAccessGrantMirrorParams {
  documentId: string
  userId: string
  role: DocumentRole
  expiresAt?: Date | null
}

const upsertDocumentAccessGrant = async (
  params: DocumentAccessGrantMirrorParams,
  client?: SupabaseClient | null
): Promise<void> => {
  const supabase = requireClient(params.documentId, client)
  const { error } = await supabase.from('document_access_grants').upsert(
    {
      document_id: params.documentId,
      user_id: params.userId,
      role: params.role,
      expires_at: params.expiresAt ? params.expiresAt.toISOString() : null
    },
    { onConflict: 'document_id,user_id' }
  )
  if (error) {
    mirrorLogger.error(
      { err: error, documentId: params.documentId, userId: params.userId },
      'Grant mirror upsert failed'
    )
    throw unavailable()
  }
}

const deleteDocumentAccessGrant = async (
  params: { documentId: string; userId: string },
  client?: SupabaseClient | null
): Promise<void> => {
  const supabase = requireClient(params.documentId, client)
  const { error } = await supabase
    .from('document_access_grants')
    .delete()
    .eq('document_id', params.documentId)
    .eq('user_id', params.userId)
  if (error) {
    mirrorLogger.error(
      { err: error, documentId: params.documentId, userId: params.userId },
      'Grant mirror delete failed'
    )
    throw unavailable()
  }
}

const syncDocumentAccessGrants = async (
  params: {
    documentId: string
    grants: ReadonlyArray<{ userId: string; role: DocumentRole; expiresAt?: Date | null }>
  },
  client?: SupabaseClient | null
): Promise<void> => {
  const supabase = requireClient(params.documentId, client)
  if (params.grants.length === 0) return

  for (const batch of chunkIds(params.grants, GRANT_SYNC_CHUNK_SIZE)) {
    const rows = batch.map((grant) => ({
      document_id: params.documentId,
      user_id: grant.userId,
      role: grant.role,
      expires_at: grant.expiresAt ? grant.expiresAt.toISOString() : null
    }))
    const { error } = await supabase
      .from('document_access_grants')
      .upsert(rows, { onConflict: 'document_id,user_id' })
    if (error) {
      mirrorLogger.error(
        { err: error, documentId: params.documentId, count: batch.length },
        'Grant mirror batch sync failed'
      )
      throw unavailable()
    }
  }
}

const listDocumentChannelIds = async (
  supabase: SupabaseClient,
  documentId: string
): Promise<string[]> => {
  const channelIds: string[] = []
  for (let from = 0; ; from += SUPABASE_PAGE_SIZE) {
    const { data, error } = await supabase
      .from('channels')
      .select('id')
      .eq('workspace_id', documentId)
      .order('id')
      .range(from, from + SUPABASE_PAGE_SIZE - 1)
    if (error) throw error
    const page = (data ?? []) as Array<{ id: string }>
    for (const row of page) channelIds.push(row.id)
    if (page.length < SUPABASE_PAGE_SIZE) return channelIds
  }
}

const listActiveMemberIds = async (
  supabase: SupabaseClient,
  documentId: string,
  channelIds: readonly string[]
): Promise<string[]> => {
  const active = new Set<string>()
  for (let from = 0; ; from += SUPABASE_PAGE_SIZE) {
    const { data, error } = await supabase
      .from('workspace_members')
      .select('member_id')
      .eq('workspace_id', documentId)
      .is('left_at', null)
      .order('member_id')
      .range(from, from + SUPABASE_PAGE_SIZE - 1)
    if (error) throw error
    const page = (data ?? []) as Array<{ member_id: string }>
    for (const row of page) {
      if (row.member_id) active.add(row.member_id)
    }
    if (page.length < SUPABASE_PAGE_SIZE) break
  }

  for (const channelChunk of chunkIds(channelIds, SUPABASE_CHUNK_SIZE)) {
    for (let from = 0; ; from += SUPABASE_PAGE_SIZE) {
      const { data, error } = await supabase
        .from('channel_members')
        .select('member_id')
        .in('channel_id', channelChunk)
        .is('left_at', null)
        .order('id')
        .range(from, from + SUPABASE_PAGE_SIZE - 1)
      if (error) throw error
      const page = (data ?? []) as Array<{ member_id: string }>
      for (const row of page) {
        if (row.member_id) active.add(row.member_id)
      }
      if (page.length < SUPABASE_PAGE_SIZE) break
    }
  }

  return [...active]
}

export type StampMembersLeft = (args: {
  documentId: string
  userIds?: readonly string[]
  keepUserIds?: readonly string[]
  now: Date
}) => Promise<void>

/** Stamps `left_at` on `workspace_members` and `channel_members` for removed users. */
export const stampDocumentMembersLeft = async (
  args: Parameters<StampMembersLeft>[0],
  client?: SupabaseClient | null
): Promise<void> => {
  const supabase = client ?? getServiceRoleClient()
  if (!supabase) return

  let targetIds: string[]
  let channelIds: string[]
  if (args.userIds) {
    targetIds = [...new Set(args.userIds.filter(isUuid))]
    if (targetIds.length === 0) return
    channelIds = await listDocumentChannelIds(supabase, args.documentId)
  } else {
    channelIds = await listDocumentChannelIds(supabase, args.documentId)
    const keepSet = new Set(args.keepUserIds ?? [])
    const activeIds = await listActiveMemberIds(supabase, args.documentId, channelIds)
    targetIds = activeIds.filter((id) => !keepSet.has(id) && isUuid(id))
    if (targetIds.length === 0) return
  }

  const nowIso = args.now.toISOString()
  const channelChunks = chunkIds(channelIds, SUPABASE_CHUNK_SIZE)

  for (const userChunk of chunkIds(targetIds, SUPABASE_CHUNK_SIZE)) {
    const results = await Promise.all([
      supabase
        .from('workspace_members')
        .update({ left_at: nowIso })
        .eq('workspace_id', args.documentId)
        .in('member_id', userChunk)
        .is('left_at', null),
      ...channelChunks.map((channelChunk) =>
        supabase
          .from('channel_members')
          .update({ left_at: nowIso })
          .in('channel_id', channelChunk)
          .in('member_id', userChunk)
          .is('left_at', null)
      )
    ])
    for (const { error } of results) {
      if (error) throw error
    }
  }
}

export interface AccessMirrorDeps {
  writeDocumentAccess: typeof writeDocumentAccessMirror
  upsertGrant: typeof upsertDocumentAccessGrant
  deleteGrant: typeof deleteDocumentAccessGrant
  syncGrants: typeof syncDocumentAccessGrants
}

export const resolveMirrorDeps = (overrides?: Partial<AccessMirrorDeps>): AccessMirrorDeps => ({
  writeDocumentAccess: overrides?.writeDocumentAccess ?? writeDocumentAccessMirror,
  upsertGrant: overrides?.upsertGrant ?? upsertDocumentAccessGrant,
  deleteGrant: overrides?.deleteGrant ?? deleteDocumentAccessGrant,
  syncGrants: overrides?.syncGrants ?? syncDocumentAccessGrants
})
