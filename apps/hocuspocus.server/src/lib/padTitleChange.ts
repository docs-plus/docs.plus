import type { SupabaseClient } from '@supabase/supabase-js'

import { logger } from './logger'
import { getServiceRoleClient } from './supabase'
import { isUuid } from './uuid'

const padTitleChangeLogger = logger.child({ service: 'pad-title-change' })

export interface PadTitleChangeParams {
  documentId: string
  actorId: string
  titleFrom: string
  titleTo: string
}

export interface PadTitleChangeRpcParams {
  p_document_id: string
  p_actor_id: string
  p_title_from: string
  p_title_to: string
}

export function isPadTitleChange(params: {
  existed: boolean
  storedTitle: string | null | undefined
  nextTitle: string | undefined
}): boolean {
  if (!params.existed) return false
  if (params.nextTitle === undefined) return false
  if (params.nextTitle === '') return false
  return params.nextTitle !== (params.storedTitle ?? '')
}

/** Pure builder for the `notify_document_title_change` RPC payload. */
export function buildPadTitleChangeRpcParams(
  params: PadTitleChangeParams
): PadTitleChangeRpcParams {
  return {
    p_document_id: params.documentId,
    p_actor_id: params.actorId,
    p_title_from: params.titleFrom,
    p_title_to: params.titleTo
  }
}

/**
 * Never rejects. The caller runs it detached, so a hung or missing RPC cannot
 * hang the rename or fail the PUT.
 */
export function notifyPadTitleChange(params: PadTitleChangeParams): void {
  void postPadTitleChangeNotice(params).catch((err: unknown) => {
    padTitleChangeLogger.warn(
      { err, documentId: params.documentId },
      'Error posting pad title change notice'
    )
  })
}

export async function postPadTitleChangeNotice(
  params: PadTitleChangeParams,
  client?: SupabaseClient | null
): Promise<boolean> {
  const { documentId, actorId } = params

  /** `p_actor_id` is uuid, and a malformed value raises 22P02 for the whole call. */
  if (!isUuid(actorId)) {
    padTitleChangeLogger.warn(
      { documentId },
      'Skipped pad title change notice: actor id is not a uuid'
    )
    return false
  }

  const supabase = client ?? getServiceRoleClient()
  if (!supabase) {
    padTitleChangeLogger.warn(
      { documentId },
      'No service-role client; skipped pad title change notice'
    )
    return false
  }

  const { data, error } = await supabase.rpc(
    'notify_document_title_change',
    buildPadTitleChangeRpcParams(params)
  )

  if (error) {
    padTitleChangeLogger.warn({ error, documentId }, 'Failed to post pad title change notice')
    return false
  }

  padTitleChangeLogger.debug({ documentId, inserted: data }, 'Pad title change notice posted')
  return true
}
