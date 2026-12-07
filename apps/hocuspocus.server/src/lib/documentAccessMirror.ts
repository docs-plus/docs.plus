import type { SupabaseClient } from '@supabase/supabase-js'

import { chunkIds } from './concurrency'
import type { DocumentRole, GeneralAccess } from './documentAccess'
import { AppError } from './errors'
import { logger } from './logger'
import { getServiceRoleClient } from './supabase'

const mirrorLogger = logger.child({ service: 'document-access-mirror' })

const GRANT_SYNC_CHUNK_SIZE = 100

const unavailable = () =>
  new AppError('Document access could not be saved', 503, 'SERVICE_UNAVAILABLE')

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
 * Mirrors an owned public `edit` document after creation without failing creation.
 * Safe because missing `document_access` rows default to live public `edit` in RLS.
 */
export const mirrorOwnedDocumentAccessBestEffort = async (
  params: { documentId: string; ownerId: string | null },
  client?: SupabaseClient | null
): Promise<void> => {
  if (!params.ownerId) return
  try {
    await writeDocumentAccessMirror(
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

export interface DocumentAccessGrantMirrorParams {
  documentId: string
  userId: string
  role: DocumentRole
  expiresAt?: Date | null
}

/** Upserts one grant into `public.document_access_grants`, failing closed with 503. */
export const upsertDocumentAccessGrant = async (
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

/** Deletes one grant from `public.document_access_grants`, failing closed with 503. */
export const deleteDocumentAccessGrant = async (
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

/** Upserts a batch of active grants into `public.document_access_grants`, failing closed. */
export const syncDocumentAccessGrants = async (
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
