import type { PrismaClient } from '../../../generated/prisma/client'
import { publishDocumentAccessEvent } from '../../../lib/accessRealtime'
import {
  activeGrantRole,
  type AllowedEffectiveRole,
  type DocumentGrantRecord,
  type DocumentRole,
  hasRoleAtLeast,
  isInviteLinkRoleAboveFloor,
  resolveGeneralAccess,
  ROLE_RANK
} from '../../../lib/documentAccess'
import {
  ACCESS_TX_OPTIONS,
  lockDocumentAccess,
  lockDocumentGrant,
  resolveMirrorDeps,
  upsertDocumentGrantInTx
} from '../../../lib/documentAccessMirror'
import { isUsableInviteSecret, verifyInviteToken } from '../domain/inviteTokens'
import { isInviteLinkUsableAfterRevoke } from '../domain/sharingPolicy'
import type {
  InitDeps,
  InviteRedeemResult,
  PreviewInviteOutcome,
  RedeemInviteOutcome
} from '../types'
import { loadInviterProfile, resolveSharingDirectory } from './sharingStore'

const REDEEM_DOC_SELECT = {
  documentId: true,
  slug: true,
  ownerId: true,
  generalAccess: true,
  isPrivate: true,
  readOnly: true,
  deletedAt: true
} as const

const isDocumentPurged = async (
  db: Pick<PrismaClient, 'documentPurgeTombstone'>,
  documentId: string
): Promise<boolean> => {
  const tombstone = await db.documentPurgeTombstone.findUnique({
    where: { documentId },
    select: { documentId: true }
  })
  return tombstone !== null
}

const checkAlreadyGranted = (args: {
  ownerId: string | null
  callerId: string
  targetRole: DocumentRole
  existingGrant: DocumentGrantRecord | null
  now: Date
}): { alreadyGranted: false } | { alreadyGranted: true; role: AllowedEffectiveRole } => {
  if (args.ownerId === args.callerId) {
    return { alreadyGranted: true, role: 'owner' }
  }
  const existingActiveRole = activeGrantRole(args.existingGrant, args.now)
  if (existingActiveRole !== null && ROLE_RANK[existingActiveRole] >= ROLE_RANK[args.targetRole]) {
    return { alreadyGranted: true, role: existingActiveRole }
  }
  return { alreadyGranted: false }
}

const alreadyGrantedTxOk = (
  doc: { documentId: string; slug: string; ownerId: string | null },
  role: AllowedEffectiveRole
) => ({
  status: 'ok' as const,
  granted: false as const,
  ownerId: doc.ownerId,
  effectiveRole: role,
  data: {
    status: 'already-granted' as const,
    documentId: doc.documentId,
    slug: doc.slug,
    role
  } satisfies InviteRedeemResult
})

const publishGrantedSeal = (
  deps: InitDeps,
  args: {
    documentId: string
    ownerId: string | null
    callerId: string
    effectiveRole: AllowedEffectiveRole
    now: Date
  }
): void => {
  const publish = deps.publishAccessEvent ?? publishDocumentAccessEvent
  void publish({
    documentId: args.documentId,
    action: 'access-changed',
    ownerId: args.ownerId,
    userIds: [args.callerId],
    readOnly: !hasRoleAtLeast(args.effectiveRole, 'edit'),
    timestamp: args.now.toISOString()
  })
}

export async function previewInvite(
  deps: InitDeps,
  args: { token: string; callerEmail?: string | null; isAnonymous?: boolean }
): Promise<PreviewInviteOutcome> {
  const secret = deps.inviteLinkSecret
  if (!isUsableInviteSecret(secret)) return { status: 'unconfigured' }
  const verified = verifyInviteToken(args.token, secret)
  if (!verified) return { status: 'invalid' }

  const directory = resolveSharingDirectory(deps.directory)
  const now = (deps.now ?? (() => new Date()))()

  if (verified.kind === 'link') {
    const link = await deps.prisma.documentInviteLink.findUnique({
      where: { id: verified.id },
      select: {
        id: true,
        documentId: true,
        role: true,
        createdBy: true,
        expiresAt: true,
        revokedAt: true,
        metadata: {
          select: {
            documentId: true,
            slug: true,
            title: true,
            generalAccess: true,
            isPrivate: true,
            readOnly: true,
            deletedAt: true
          }
        }
      }
    })
    if (
      !link ||
      !link.metadata ||
      link.metadata.deletedAt != null ||
      link.revokedAt != null ||
      link.expiresAt.getTime() <= now.getTime() ||
      link.role === 'full' ||
      !isInviteLinkRoleAboveFloor(link.role, resolveGeneralAccess(link.metadata))
    ) {
      return { status: 'invalid' }
    }

    if (await isDocumentPurged(deps.prisma, link.documentId)) return { status: 'invalid' }

    const inviter = await loadInviterProfile(directory, link.createdBy)
    return {
      status: 'ok',
      data: {
        kind: 'link',
        documentId: link.metadata.documentId,
        slug: link.metadata.slug,
        title: link.metadata.title || link.metadata.slug,
        role: link.role,
        inviterName: inviter.name,
        expiresAt: link.expiresAt.toISOString()
      }
    }
  }

  const invite = await deps.prisma.documentEmailInvite.findUnique({
    where: { id: verified.id },
    select: {
      id: true,
      documentId: true,
      email: true,
      role: true,
      invitedBy: true,
      note: true,
      expiresAt: true,
      acceptedAt: true,
      revokedAt: true,
      metadata: {
        select: { documentId: true, slug: true, title: true, deletedAt: true }
      }
    }
  })
  if (
    !invite ||
    !invite.metadata ||
    invite.metadata.deletedAt != null ||
    invite.revokedAt != null ||
    invite.acceptedAt != null ||
    invite.expiresAt.getTime() <= now.getTime()
  ) {
    return { status: 'invalid' }
  }

  if (await isDocumentPurged(deps.prisma, invite.documentId)) return { status: 'invalid' }

  const inviter = await loadInviterProfile(directory, invite.invitedBy)
  const callerEmail =
    !args.isAnonymous && args.callerEmail ? args.callerEmail.trim().toLowerCase() : null
  const emailMismatch =
    callerEmail !== null ? callerEmail !== invite.email.trim().toLowerCase() : false

  return {
    status: 'ok',
    data: {
      kind: 'email',
      documentId: invite.metadata.documentId,
      slug: invite.metadata.slug,
      title: invite.metadata.title || invite.metadata.slug,
      role: invite.role,
      inviterName: inviter.name,
      expiresAt: invite.expiresAt.toISOString(),
      email: invite.email,
      note: invite.note,
      emailMismatch,
      allowMismatchClaim: invite.role !== 'full'
    }
  }
}

export async function redeemInvite(
  deps: InitDeps,
  args: {
    token: string
    callerId: string
    callerEmail?: string | null
    confirmMismatch?: boolean
  }
): Promise<RedeemInviteOutcome> {
  const secret = deps.inviteLinkSecret
  if (!isUsableInviteSecret(secret)) return { status: 'unconfigured' }
  const verified = verifyInviteToken(args.token, secret)
  if (!verified) return { status: 'invalid' }

  const mirror = resolveMirrorDeps(deps.mirror)
  const now = (deps.now ?? (() => new Date()))()

  if (verified.kind === 'link') {
    const initial = await deps.prisma.documentInviteLink.findUnique({
      where: { id: verified.id },
      select: { documentId: true }
    })
    if (!initial) return { status: 'invalid' }

    const txResult = await deps.prisma.$transaction(async (tx) => {
      await lockDocumentAccess(tx, initial.documentId)
      await lockDocumentGrant(tx, initial.documentId, args.callerId)

      const link = await tx.documentInviteLink.findUnique({
        where: { id: verified.id },
        select: {
          id: true,
          documentId: true,
          role: true,
          createdBy: true,
          createdAt: true,
          expiresAt: true,
          revokedAt: true,
          metadata: { select: REDEEM_DOC_SELECT }
        }
      })
      if (!link) return { status: 'invalid' as const }
      if (
        !link.metadata ||
        link.metadata.deletedAt != null ||
        (await isDocumentPurged(tx, link.documentId))
      ) {
        return { status: 'document-unavailable' as const }
      }
      if (
        link.revokedAt != null ||
        link.expiresAt.getTime() <= now.getTime() ||
        link.role === 'full' ||
        !isInviteLinkRoleAboveFloor(link.role, resolveGeneralAccess(link.metadata))
      ) {
        return { status: 'invalid' as const }
      }

      const doc = link.metadata
      const existingGrant =
        doc.ownerId === args.callerId
          ? null
          : await tx.documentGrant.findUnique({
              where: { documentId_userId: { documentId: doc.documentId, userId: args.callerId } },
              select: { role: true, revokedAt: true, expiresAt: true }
            })
      if (
        doc.ownerId !== args.callerId &&
        !isInviteLinkUsableAfterRevoke(link.createdAt, existingGrant?.revokedAt)
      ) {
        return { status: 'invalid' as const }
      }

      const prior = checkAlreadyGranted({
        ownerId: doc.ownerId,
        callerId: args.callerId,
        targetRole: link.role,
        existingGrant,
        now
      })
      if (prior.alreadyGranted) return alreadyGrantedTxOk(doc, prior.role)

      const upserted = await upsertDocumentGrantInTx(
        tx,
        {
          doc,
          targetUserId: args.callerId,
          role: link.role,
          grantedBy: link.createdBy,
          inviteLinkId: link.id,
          now
        },
        mirror
      )
      if (upserted.status !== 'ok') return upserted

      await tx.documentInviteLink.update({
        where: { id: link.id },
        data: { useCount: { increment: 1 } }
      })

      return {
        status: 'ok' as const,
        granted: true as const,
        ownerId: doc.ownerId,
        effectiveRole: upserted.effectiveRole,
        data: {
          status: 'granted' as const,
          documentId: doc.documentId,
          slug: doc.slug,
          role: link.role
        }
      }
    }, ACCESS_TX_OPTIONS)

    if (txResult.status !== 'ok') return txResult
    if (txResult.granted) {
      publishGrantedSeal(deps, {
        documentId: txResult.data.documentId,
        ownerId: txResult.ownerId,
        callerId: args.callerId,
        effectiveRole: txResult.effectiveRole,
        now
      })
    }
    return { status: 'ok', data: txResult.data }
  }

  const initial = await deps.prisma.documentEmailInvite.findUnique({
    where: { id: verified.id },
    select: { documentId: true }
  })
  if (!initial) return { status: 'invalid' }

  const txResult = await deps.prisma.$transaction(async (tx) => {
    await lockDocumentAccess(tx, initial.documentId)
    await lockDocumentGrant(tx, initial.documentId, args.callerId)

    const invite = await tx.documentEmailInvite.findUnique({
      where: { id: verified.id },
      select: {
        id: true,
        documentId: true,
        email: true,
        role: true,
        invitedBy: true,
        expiresAt: true,
        acceptedAt: true,
        revokedAt: true,
        metadata: { select: REDEEM_DOC_SELECT }
      }
    })
    if (!invite) return { status: 'invalid' as const }
    if (
      !invite.metadata ||
      invite.metadata.deletedAt != null ||
      (await isDocumentPurged(tx, invite.documentId))
    ) {
      return { status: 'document-unavailable' as const }
    }
    if (
      invite.revokedAt != null ||
      invite.acceptedAt != null ||
      invite.expiresAt.getTime() <= now.getTime()
    ) {
      return { status: 'invalid' as const }
    }

    const doc = invite.metadata
    const invitedEmail = invite.email.trim().toLowerCase()
    const currentEmail = args.callerEmail?.trim().toLowerCase() ?? ''
    const isMismatch = !currentEmail || currentEmail !== invitedEmail
    const allowMismatchClaim = invite.role !== 'full'

    if (isMismatch) {
      // Security ruling: Full access requires an exact verified email match; confirmMismatch forbidden.
      if (!allowMismatchClaim) return { status: 'email-mismatch-forbidden' as const }
      if (!args.confirmMismatch) {
        return {
          status: 'ok' as const,
          granted: false as const,
          ownerId: doc.ownerId,
          effectiveRole: invite.role,
          data: {
            status: 'email-mismatch' as const,
            documentId: doc.documentId,
            slug: doc.slug,
            role: invite.role,
            invitedEmail: invite.email,
            currentEmail: args.callerEmail ?? '',
            allowMismatchClaim: true
          }
        }
      }
    }

    const existingGrant =
      doc.ownerId === args.callerId
        ? null
        : await tx.documentGrant.findUnique({
            where: { documentId_userId: { documentId: doc.documentId, userId: args.callerId } },
            select: { role: true, revokedAt: true, expiresAt: true }
          })

    const prior = checkAlreadyGranted({
      ownerId: doc.ownerId,
      callerId: args.callerId,
      targetRole: invite.role,
      existingGrant,
      now
    })
    if (prior.alreadyGranted) {
      await tx.documentEmailInvite.update({
        where: { id: invite.id },
        data: { acceptedAt: now, acceptedByUserId: args.callerId }
      })
      return alreadyGrantedTxOk(doc, prior.role)
    }

    const upserted = await upsertDocumentGrantInTx(
      tx,
      {
        doc,
        targetUserId: args.callerId,
        role: invite.role,
        grantedBy: invite.invitedBy,
        emailInviteId: invite.id,
        now
      },
      mirror
    )
    if (upserted.status !== 'ok') return upserted

    await tx.documentEmailInvite.update({
      where: { id: invite.id },
      data: { acceptedAt: now, acceptedByUserId: args.callerId }
    })

    return {
      status: 'ok' as const,
      granted: true as const,
      ownerId: doc.ownerId,
      effectiveRole: upserted.effectiveRole,
      data: {
        status: 'granted' as const,
        documentId: doc.documentId,
        slug: doc.slug,
        role: invite.role
      }
    }
  }, ACCESS_TX_OPTIONS)

  if (txResult.status !== 'ok') return txResult
  if (txResult.granted) {
    publishGrantedSeal(deps, {
      documentId: txResult.data.documentId,
      ownerId: txResult.ownerId,
      callerId: args.callerId,
      effectiveRole: txResult.effectiveRole,
      now
    })
  }
  return { status: 'ok', data: txResult.data }
}
