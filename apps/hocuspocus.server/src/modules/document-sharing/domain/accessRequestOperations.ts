import { padLink } from '../../../lib/padLink'
import { ACCESS_REQUEST_COOLDOWN_DAYS, type DocumentSharingOperations } from '../types'
import { ROLE_DISPLAY_LABELS, type SharingContext } from './sharingContext'

export const createAccessRequestOperations = (
  ctx: SharingContext
): Pick<
  DocumentSharingOperations,
  'createAccessRequest' | 'listAccessRequests' | 'approveAccessRequest' | 'declineAccessRequest'
> => {
  const {
    store,
    directory,
    appUrl,
    readNow,
    checkRateLimit,
    loadProfilesMap,
    loadActorProfile,
    insertNotificationSafe,
    enqueueEmailSafe
  } = ctx

  return {
    createAccessRequest: async ({ slug, requesterId, requesterEmail, requestedRole, message }) => {
      const limited = await checkRateLimit('accessRequest', requesterId)
      if (limited) return limited

      const now = readNow()
      const cleanMessage = message?.trim() || null
      const outcome = await store.createAccessRequestBySlug({
        slug,
        requesterId,
        requestedRole,
        message: cleanMessage,
        now
      })
      if (outcome.status === 'cooldown-active') {
        const retryAfter = Math.max(
          1,
          Math.ceil((outcome.cooldownUntil.getTime() - now.getTime()) / 1000)
        )
        return {
          status: 'cooldown-active',
          cooldownUntil: outcome.cooldownUntil.toISOString(),
          retryAfter
        }
      }
      if (outcome.status !== 'ok') return outcome

      if (outcome.created && outcome.managerIds.length > 0) {
        const [requester, managerEmails] = await Promise.all([
          loadActorProfile(requesterId),
          directory.getUserEmails(outcome.managerIds)
        ])
        const docTitle = outcome.doc.title || outcome.doc.slug
        const roleLabel = ROLE_DISPLAY_LABELS[requestedRole]
        const preview = cleanMessage
          ? `requested ${roleLabel} access: ${cleanMessage.slice(0, 140)}`
          : `requested ${roleLabel} access`
        const actionUrl = `${padLink(outcome.doc.slug, { kind: 'document' }, appUrl)}?share=requests`

        await Promise.all(
          outcome.managerIds.map((managerId) => {
            const managerEmail = managerEmails.get(managerId)
            return Promise.all([
              insertNotificationSafe({
                recipientUserId: managerId,
                senderUserId: requesterId,
                type: 'access_request',
                workspaceId: outcome.doc.documentId,
                messagePreview: preview,
                actionUrl
              }),
              managerEmail
                ? enqueueEmailSafe({
                    type: 'access-request',
                    payload: {
                      requestId: outcome.request.id,
                      recipientUserId: managerId,
                      recipientEmail: managerEmail,
                      documentId: outcome.doc.documentId,
                      documentTitle: docTitle,
                      documentSlug: outcome.doc.slug,
                      requesterName: requester.name,
                      requesterEmail: requesterEmail ?? undefined,
                      requesterAvatarUrl: requester.avatarUrl,
                      requestedRole,
                      note: cleanMessage ?? undefined
                    },
                    jobId: `doc-access-req-${outcome.request.id}-${managerId}`,
                    context: {
                      documentId: outcome.doc.documentId,
                      requestId: outcome.request.id
                    },
                    logMessage: 'Failed to enqueue access request email'
                  })
                : Promise.resolve(false)
            ])
          })
        )
      }

      return {
        status: 'ok',
        data: {
          id: outcome.request.id,
          status: 'pending',
          requestedRole: outcome.request.requestedRole,
          createdAt: outcome.request.createdAt.toISOString()
        }
      }
    },

    listAccessRequests: async ({ documentId, requesterId }) => {
      const outcome = await store.listPendingAccessRequests({
        documentId,
        requesterId,
        now: readNow()
      })
      if (outcome.status !== 'ok') return outcome

      const requesterIds = outcome.requests.map((r) => r.requesterUserId)
      const [profileById, emailById] = await Promise.all([
        loadProfilesMap(requesterIds),
        directory.getUserEmails(requesterIds)
      ])
      return {
        status: 'ok',
        data: {
          accessRequests: outcome.requests.map((row) => ({
            id: row.id,
            requesterUserId: row.requesterUserId,
            requestedRole: row.requestedRole,
            message: row.message,
            createdAt: row.createdAt.toISOString(),
            profile: profileById.get(row.requesterUserId) ?? null,
            email: emailById.get(row.requesterUserId) ?? null
          }))
        }
      }
    },

    approveAccessRequest: async ({ documentId, requestId, requesterId, role }) => {
      const outcome = await store.approveAccessRequest({
        documentId,
        requestId,
        requesterId,
        role,
        now: readNow()
      })
      if (outcome.status !== 'ok') return outcome

      const [responder, requesterEmails] = await Promise.all([
        loadActorProfile(requesterId),
        directory.getUserEmails([outcome.requesterUserId])
      ])
      const roleLabel = ROLE_DISPLAY_LABELS[outcome.role]
      const targetEmail = requesterEmails.get(outcome.requesterUserId)

      await Promise.all([
        insertNotificationSafe({
          recipientUserId: outcome.requesterUserId,
          senderUserId: requesterId,
          type: 'access_request',
          workspaceId: outcome.doc.documentId,
          messagePreview: `approved your ${roleLabel} access`,
          actionUrl: padLink(outcome.doc.slug, { kind: 'document' }, appUrl)
        }),
        targetEmail
          ? enqueueEmailSafe({
              type: 'access-request-outcome',
              payload: {
                requestId: outcome.requestId,
                recipientUserId: outcome.requesterUserId,
                recipientEmail: targetEmail,
                documentId: outcome.doc.documentId,
                documentTitle: outcome.doc.title || outcome.doc.slug,
                documentSlug: outcome.doc.slug,
                outcome: 'approved',
                grantedRole: outcome.role,
                responderName: responder.name,
                responderAvatarUrl: responder.avatarUrl
              },
              jobId: `doc-access-req-approved-${outcome.requestId}`,
              context: { documentId, requestId },
              logMessage: 'Failed to enqueue access request approval email'
            })
          : Promise.resolve(false)
      ])

      return {
        status: 'ok',
        data: {
          id: outcome.requestId,
          documentId: outcome.doc.documentId,
          requesterUserId: outcome.requesterUserId,
          role: outcome.role,
          status: 'approved'
        }
      }
    },

    declineAccessRequest: async ({ documentId, requestId, requesterId }) => {
      const outcome = await store.declineAccessRequest({
        documentId,
        requestId,
        requesterId,
        now: readNow()
      })
      if (outcome.status !== 'ok') return outcome

      const [responder, requesterEmails] = await Promise.all([
        loadActorProfile(requesterId),
        directory.getUserEmails([outcome.requesterUserId])
      ])
      const targetEmail = requesterEmails.get(outcome.requesterUserId)
      if (targetEmail) {
        await enqueueEmailSafe({
          type: 'access-request-outcome',
          payload: {
            requestId: outcome.requestId,
            recipientUserId: outcome.requesterUserId,
            recipientEmail: targetEmail,
            documentId: outcome.doc.documentId,
            documentTitle: outcome.doc.title || outcome.doc.slug,
            documentSlug: outcome.doc.slug,
            outcome: 'declined',
            cooldownDays: ACCESS_REQUEST_COOLDOWN_DAYS,
            responderName: responder.name,
            responderAvatarUrl: responder.avatarUrl
          },
          jobId: `doc-access-req-declined-${outcome.requestId}`,
          context: { documentId, requestId },
          logMessage: 'Failed to enqueue access request decline email'
        })
      }

      return {
        status: 'ok',
        data: {
          id: outcome.requestId,
          documentId: outcome.doc.documentId,
          status: 'declined',
          cooldownUntil: outcome.cooldownUntil.toISOString()
        }
      }
    }
  }
}
