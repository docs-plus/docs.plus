/**
 * Decides who may learn that a document changed, then writes the carrier rows.
 * Supabase cannot decide this: `isPrivate`, `ownerId` and `deletedAt` live in
 * Prisma, and `join_workspace` adds any signed-in visitor to `workspace_members`.
 */

import { config } from '../config/env'
import { type ContentChangeAudience, resolveContentChangeAudience } from './contentChangeAudience'
import { readOccupantUserIds } from './documentOccupancy'
import { logger } from './logger'
import { contentChangeFanoutTotal } from './metrics'
import { padLink, readPadLinkRows } from './padLink'
import { prisma } from './prisma'
import { getServiceRoleClient } from './supabase'
import { isUuid } from './uuid'

const fanoutLogger = logger.child({ service: 'content-change-fanout' })

/** `p_editor_ids` and `p_occupant_ids` are uuid[], and one malformed entry raises 22P02 for the whole call. */
const uniqueValidUuids = (values: Iterable<string | null | undefined>): string[] => {
  const valid = new Set<string>()
  for (const id of values) {
    if (isUuid(id)) valid.add(id)
  }
  return [...valid]
}

export interface FanOutContentChangeParams {
  documentId: string
  contributors?: string[] | null
  actorId: string | null
}

export interface ContentChangeRpcParams {
  p_document_id: string
  p_editor_ids: string[]
  p_only_user: string | null
  p_actor_id: string | null
  p_action_url: string
  p_occupant_ids: string[]
}

/**
 * Pure builder for the 6-arg `notify_document_content_change` RPC payload.
 * Keeps confirmed editors (`p_editor_ids`, eligible for `follow_state = 'none' -> 'following'`
 * promotion + self-suppression) strictly separate from passive reading occupants
 * (`p_occupant_ids`, suppressed only, never promoted).
 */
export function buildContentChangeRpcParams(input: {
  documentId: string
  slug: string
  appUrl: string
  audience: Exclude<ContentChangeAudience, { kind: 'none' }>
  contributors?: string[] | null
  actorId: string | null
  occupantUserIds: string[]
}): ContentChangeRpcParams {
  const actorId = isUuid(input.actorId) ? input.actorId : null
  const editorIds = uniqueValidUuids([...(input.contributors ?? []), actorId])
  const occupantIds = uniqueValidUuids(input.occupantUserIds)

  return {
    p_document_id: input.documentId,
    p_editor_ids: editorIds,
    p_only_user: input.audience.kind === 'owner' ? input.audience.onlyUser : null,
    p_actor_id: actorId,
    // Dormant in the digest: `compile_digest_emails` never selects it. The
    // push trigger does copy it into the push payload, and content_change
    // push is opt-in and off by default.
    p_action_url: `${padLink(input.slug, { kind: 'document' }, input.appUrl)}#history?compare=since`,
    p_occupant_ids: occupantIds
  }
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

    const { data, error } = await client.rpc('notify_document_content_change', rpcParams)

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
