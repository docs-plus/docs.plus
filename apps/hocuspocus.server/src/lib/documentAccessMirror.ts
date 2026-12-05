import type { SupabaseClient } from '@supabase/supabase-js'

import { AppError } from './errors'
import { logger } from './logger'
import { getServiceRoleClient } from './supabase'

const mirrorLogger = logger.child({ service: 'document-access-mirror' })

const unavailable = () =>
  new AppError('Document access could not be saved', 503, 'SERVICE_UNAVAILABLE')

export interface DocumentAccessMirrorParams {
  documentId: string
  isPrivate: boolean
  ownerId: string | null
  isDeleted: boolean
}

/**
 * Copies a document's Private flag, owner, and Trash state into Supabase
 * `public.document_access`, which gates chat (#396, #856). Throws 503 on a missing
 * client or a failed write. A lost write leaves a Private or trashed document's chat
 * open, so the caller must see it and retry.
 */
export const writeDocumentAccessMirror = async (
  params: DocumentAccessMirrorParams,
  client?: SupabaseClient | null
): Promise<void> => {
  const supabase = client ?? getServiceRoleClient()
  if (!supabase) {
    mirrorLogger.error({ documentId: params.documentId }, 'No service-role client')
    throw unavailable()
  }

  const { error } = await supabase.from('document_access').upsert(
    {
      document_id: params.documentId,
      is_private: params.isPrivate,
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
