/**
 * Decides who may learn that a document changed, then writes the carrier rows.
 * Supabase cannot decide this: `isPrivate`, `ownerId` and `deletedAt` live in
 * Prisma, and `join_workspace` adds any signed-in visitor to `workspace_members`.
 */

import { config } from '../config/env'
import { readOccupantUserIds } from './documentOccupancy'
import { logger } from './logger'
import { contentChangeFanoutTotal } from './metrics/registry'
import {
  buildContentChangeRpcParams,
  readPadLinkRows,
  resolveContentChangeAudience
} from './padLink'
import { prisma } from './prisma'
import { getServiceRoleClient } from './supabase'

const fanoutLogger = logger.child({ service: 'content-change-fanout' })

export interface FanOutContentChangeParams {
  documentId: string
  contributors?: string[] | null
  actorId: string | null
}

/**
 * Never rejects. The caller runs it detached, so a failure cannot reach the
 * processor. It would surface as an unhandled rejection, or as an
 * `uncaughtException` counting toward the worker's error threshold.
 */
export async function fanOutContentChange(params: FanOutContentChangeParams): Promise<void> {
  const { documentId } = params

  try {
    const client = getServiceRoleClient()
    if (!client) {
      contentChangeFanoutTotal.inc({ outcome: 'no-client' })
      fanoutLogger.warn({ documentId }, 'No service-role client; skipped content-change fan-out')
      return
    }

    const [meta] = await readPadLinkRows(prisma, [documentId])
    // A `Documents` row cannot exist without this one, so a miss is a purge race.
    if (!meta) {
      contentChangeFanoutTotal.inc({ outcome: 'no-metadata' })
      fanoutLogger.warn({ documentId }, 'No document metadata; skipped content-change fan-out')
      return
    }

    const audience = resolveContentChangeAudience(meta)
    if (audience.kind === 'none') {
      contentChangeFanoutTotal.inc({ outcome: 'no-audience' })
      fanoutLogger.debug({ documentId, reason: audience.reason }, 'Content change reaches nobody')
      return
    }

    // Live occupants are muted via `p_occupant_ids` (never promoted to `'following'`).
    // Every degraded arm returns no ids, so the fan-out notifies anyway. That includes
    // an empty read after the key expired under OCCUPANCY_TTL_S, which no later reader
    // may "fix" into an error arm.
    const occupancy = await readOccupantUserIds(documentId, Date.now())

    const rpcParams = buildContentChangeRpcParams({
      documentId,
      slug: meta.slug,
      appUrl: config.email.appUrl,
      audience,
      contributors: params.contributors,
      actorId: params.actorId,
      occupantUserIds: occupancy.userIds
    })

    const { data, error } = await client.rpc('notify_document_content_change', {
      ...rpcParams,
      p_actor_id: rpcParams.p_actor_id ?? undefined,
      p_only_user: rpcParams.p_only_user ?? undefined
    })

    if (error) {
      contentChangeFanoutTotal.inc({ outcome: 'error' })
      fanoutLogger.warn({ error, documentId }, 'Failed to fan out content change')
      return
    }

    contentChangeFanoutTotal.inc({ outcome: data ? 'notified' : 'none-notified' })

    fanoutLogger.debug(
      {
        documentId,
        audience: audience.kind,
        inserted: data,
        occupancy: occupancy.outcome,
        occupants: occupancy.userIds.length
      },
      'Content change fanned out'
    )
  } catch (err) {
    contentChangeFanoutTotal.inc({ outcome: 'error' })
    fanoutLogger.warn({ err, documentId }, 'Error fanning out content change')
  }
}
