import { chunkIds, mapWithConcurrency } from '../../../lib/concurrency'
import type { DocumentRole } from '../../../lib/documentAccess'
import {
  type ActorEmailIdentity,
  type ProfileLite,
  toActorEmailIdentity
} from '../../../lib/profiles'
import { isUuid } from '../../../lib/uuid'
import type { EmailJobData } from '../../../types/email.types'
import type {
  DocumentSharingPorts,
  InviteRateLimitBucket,
  ManagerGateError,
  RateLimitFailureOutcome
} from '../types'
import { isUsableInviteSecret } from './inviteTokens'
import { toRateLimitFailure } from './sharingPolicy'

const PROFILE_CHUNK_SIZE = 100
const PROFILE_CHUNK_CONCURRENCY = 4

export const ROLE_DISPLAY_LABELS: Readonly<Record<DocumentRole, string>> = {
  full: 'Full access',
  edit: 'Can edit',
  comment: 'Can comment',
  view: 'Can view'
}

export const isManagerGateError = (outcome: { status: string }): outcome is ManagerGateError =>
  outcome.status === 'not-found' ||
  outcome.status === 'open-document' ||
  outcome.status === 'unavailable' ||
  outcome.status === 'forbidden'

export const createSharingContext = (ports: DocumentSharingPorts) => {
  const { store, directory, logger, appUrl } = ports
  const readNow = () => ports.now?.() ?? new Date()

  const withInviteSecret = async <T>(
    fn: (secret: string) => Promise<T>
  ): Promise<T | { status: 'unconfigured' }> => {
    const secret = ports.inviteLinkSecret
    if (!isUsableInviteSecret(secret)) return { status: 'unconfigured' }
    return fn(secret)
  }

  const checkRateLimit = async (
    bucket: InviteRateLimitBucket,
    key: string,
    points?: number
  ): Promise<RateLimitFailureOutcome | null> =>
    toRateLimitFailure(await ports.consumeRateLimit(bucket, key, points))

  const loadProfilesMap = async (userIds: readonly string[]): Promise<Map<string, ProfileLite>> => {
    const validIds = [...new Set(userIds.filter(isUuid))]
    const map = new Map<string, ProfileLite>()
    if (validIds.length === 0) return map
    const settled = await mapWithConcurrency(
      chunkIds(validIds, PROFILE_CHUNK_SIZE),
      PROFILE_CHUNK_CONCURRENCY,
      (chunk) => directory.getProfiles(chunk)
    )
    for (const entry of settled) {
      if (entry.status === 'rejected') throw entry.reason
      for (const row of entry.value) map.set(row.id, row)
    }
    return map
  }

  const loadActorProfile = async (userId: string): Promise<ActorEmailIdentity> => {
    const profile = (await directory.getProfiles([userId]))[0]
    return toActorEmailIdentity(profile, ports.supabaseUrl)
  }

  const insertNotificationSafe = async (
    args: Parameters<DocumentSharingPorts['directory']['insertNotification']>[0]
  ): Promise<void> => {
    try {
      await directory.insertNotification(args)
    } catch (err) {
      logger.warn(
        { err, workspaceId: args.workspaceId, type: args.type },
        'Failed to insert sharing bell notification'
      )
    }
  }

  const enqueueEmailSafe = async <T extends EmailJobData['type']>(args: {
    type: T
    payload: Extract<EmailJobData, { type: T }>['payload']
    jobId?: string
    context: Record<string, unknown>
    logMessage: string
  }): Promise<boolean> => {
    try {
      await directory.enqueueEmail(
        {
          type: args.type,
          payload: args.payload,
          created_at: readNow().toISOString()
        } as EmailJobData,
        args.jobId
      )
      return true
    } catch (err) {
      logger.warn({ err, ...args.context }, args.logMessage)
      return false
    }
  }

  const notifyTransferStatus = async (args: {
    transferId: string
    documentId: string
    slug: string
    title: string | null
    status: 'accepted' | 'declined' | 'cancelled'
    actorId: string
    actor?: ActorEmailIdentity
    recipientUserId?: string | null
    recipientEmail?: string | null
  }): Promise<void> => {
    try {
      let targetEmail = args.recipientEmail ?? null
      if (!targetEmail && args.recipientUserId) {
        const emailMap = await directory.getUserEmails([args.recipientUserId])
        targetEmail = emailMap.get(args.recipientUserId) ?? null
      }
      if (!targetEmail) return
      const actor = args.actor ?? (await loadActorProfile(args.actorId))
      await enqueueEmailSafe({
        type: 'ownership-transfer-status',
        payload: {
          transferId: args.transferId,
          recipientUserId: args.recipientUserId ?? undefined,
          recipientEmail: targetEmail,
          documentId: args.documentId,
          documentTitle: args.title || args.slug,
          documentSlug: args.slug,
          status: args.status,
          actorName: actor.name,
          actorAvatarUrl: actor.avatarUrl
        },
        jobId: `doc-owner-transfer-${args.status}-${args.transferId}`,
        context: {
          documentId: args.documentId,
          transferId: args.transferId,
          status: args.status
        },
        logMessage: 'Failed to enqueue ownership transfer status email'
      })
    } catch (err) {
      logger.warn(
        { err, documentId: args.documentId, transferId: args.transferId, status: args.status },
        'Failed to notify ownership transfer status'
      )
    }
  }

  return {
    ports,
    store,
    directory,
    logger,
    appUrl,
    readNow,
    withInviteSecret,
    checkRateLimit,
    loadProfilesMap,
    loadActorProfile,
    insertNotificationSafe,
    enqueueEmailSafe,
    notifyTransferStatus
  }
}

export type SharingContext = ReturnType<typeof createSharingContext>
