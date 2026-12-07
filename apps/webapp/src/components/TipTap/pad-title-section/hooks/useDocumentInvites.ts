import * as toast from '@components/toast'
import {
  documentPeopleKey,
  fetchDocumentPeople,
  refuseOfflineShareMutation,
  requestDocumentAccessApi
} from '@hooks/useDocumentPeople'
import { type QueryClient, useQueryClient } from '@tanstack/react-query'
import { copyToClipboard } from '@utils/clipboard'
import type { DocumentGeneralAccess, DocumentGrantRole } from '@utils/documentAccessPolicy'

import type {
  DocumentInviteLink,
  DocumentSharingData,
  EmailInviteSummary,
  InviteLinkExpiryDays,
  InviteLinkRole,
  SendEmailInvitesResponse
} from '../types'
import {
  DEFAULT_INVITE_LINK_EXPIRY_DAYS,
  findInviteLinkByRole,
  formatEmailInviteSummary,
  getAllowedInviteLinkRoles,
  pickPrimaryInviteLink
} from '../utils/shareConfig'
import { useShareMutation } from './useDocumentSharing'

function mergeInviteLink(
  links: readonly DocumentInviteLink[] | undefined,
  next: DocumentInviteLink
): DocumentInviteLink[] {
  const existing = links ?? []
  const filtered = existing.filter((link) => link.role !== next.role)
  return [...filtered, next]
}

function patchCachedInviteLinkInQuery(
  queryClient: QueryClient,
  documentId: string,
  link: DocumentInviteLink
): void {
  queryClient.setQueryData<DocumentSharingData | undefined>(
    documentPeopleKey(documentId),
    (prev) => (prev ? { ...prev, inviteLinks: mergeInviteLink(prev.inviteLinks, link) } : prev)
  )
}

async function createInviteLinkRequest(
  documentId: string,
  args: { role: InviteLinkRole; expiryDays?: InviteLinkExpiryDays }
): Promise<DocumentInviteLink> {
  const body: Record<string, unknown> = { role: args.role }
  if (args.expiryDays !== undefined) body.expiryDays = args.expiryDays
  return requestDocumentAccessApi<DocumentInviteLink>(
    `/documents/${encodeURIComponent(documentId)}/invite-links`,
    {
      method: 'POST',
      body,
      requireOnline: true,
      fallbackError: 'Couldn’t create invite link',
      invalidResponseError: 'Invalid invite link response'
    }
  )
}

/**
 * Copies an existing invite link, or creates one after confirming none exists on the server.
 * Fetches live `GET /people` when cache is cold so custom expiry and lower-role links stay intact.
 */
export async function copyOrCreateDocumentInviteLink(
  queryClient: QueryClient,
  args: {
    documentId: string | undefined
    generalAccess: DocumentGeneralAccess
    inviteLinks?: readonly DocumentInviteLink[]
    preferredRole?: InviteLinkRole
    expiryDays?: InviteLinkExpiryDays
    createLink?: (input: {
      role: InviteLinkRole
      expiryDays?: InviteLinkExpiryDays
    }) => Promise<DocumentInviteLink | null>
  }
): Promise<boolean> {
  const { documentId } = args
  if (!documentId) return false
  if (refuseOfflineShareMutation()) return false

  let effectiveGeneralAccess = args.generalAccess
  let links = args.inviteLinks

  if (links === undefined) {
    try {
      const fresh = await queryClient.fetchQuery({
        queryKey: documentPeopleKey(documentId),
        queryFn: ({ signal }) => fetchDocumentPeople(documentId, signal),
        staleTime: 0
      })
      if (!Array.isArray(fresh?.inviteLinks)) {
        toast.Error('Couldn’t load invite link')
        return false
      }
      links = fresh.inviteLinks
      effectiveGeneralAccess = fresh.generalAccess ?? args.generalAccess
    } catch (error) {
      toast.Error(error instanceof Error ? error.message : 'Couldn’t load invite link')
      return false
    }
  }

  const allowed = getAllowedInviteLinkRoles(effectiveGeneralAccess)
  if (allowed.length === 0) return false

  const existing = args.preferredRole
    ? findInviteLinkByRole(links, effectiveGeneralAccess, args.preferredRole)
    : pickPrimaryInviteLink(links, effectiveGeneralAccess)

  let targetUrl = existing?.url
  if (!targetUrl) {
    const targetRole =
      args.preferredRole && allowed.some((opt) => opt.value === args.preferredRole)
        ? args.preferredRole
        : allowed[0].value
    const expiryDays = args.expiryDays ?? DEFAULT_INVITE_LINK_EXPIRY_DAYS
    try {
      const created = args.createLink
        ? await args.createLink({ role: targetRole, expiryDays })
        : await createInviteLinkRequest(documentId, { role: targetRole, expiryDays })
      if (!created) return false
      if (!args.createLink) {
        patchCachedInviteLinkInQuery(queryClient, documentId, created)
        void queryClient.invalidateQueries({ queryKey: documentPeopleKey(documentId) })
      }
      targetUrl = created.url
    } catch (error) {
      if (!args.createLink) {
        toast.Error(error instanceof Error ? error.message : 'Couldn’t create invite link')
      }
      return false
    }
  }

  const copied = await copyToClipboard(targetUrl)
  if (copied) {
    toast.Success('Invite link copied')
  } else {
    toast.Error('Couldn’t copy invite link')
  }
  return copied
}

/** Offline-guarded mutations for role-scoped invite links and direct email invitations. */
export function useDocumentInvites(documentId: string | undefined) {
  const queryClient = useQueryClient()

  const invalidatePeople = () => {
    if (!documentId) return
    void queryClient.invalidateQueries({ queryKey: documentPeopleKey(documentId) })
  }

  const requireDocumentId = () => {
    if (!documentId) throw new Error('Missing document ID')
    return documentId
  }

  const createLink = useShareMutation({
    mutationKey: ['documentInvites', 'createLink', documentId],
    fallbackError: 'Couldn’t create invite link',
    mutationFn: async (args: { role: InviteLinkRole; expiryDays?: InviteLinkExpiryDays }) =>
      createInviteLinkRequest(requireDocumentId(), args),
    onSuccess: (link) => {
      if (documentId) patchCachedInviteLinkInQuery(queryClient, documentId, link)
      invalidatePeople()
    }
  })

  const updateLinkExpiry = useShareMutation({
    mutationKey: ['documentInvites', 'updateLinkExpiry', documentId],
    fallbackError: 'Couldn’t update link expiry',
    mutationFn: async ({
      role,
      expiryDays
    }: {
      role: InviteLinkRole
      expiryDays: InviteLinkExpiryDays
    }) => {
      const id = encodeURIComponent(requireDocumentId())
      return requestDocumentAccessApi<DocumentInviteLink>(
        `/documents/${id}/invite-links/${encodeURIComponent(role)}`,
        {
          method: 'PATCH',
          body: { expiryDays },
          requireOnline: true,
          fallbackError: 'Couldn’t update link expiry',
          invalidResponseError: 'Invalid invite link response'
        }
      )
    },
    onSuccess: (link) => {
      if (documentId) patchCachedInviteLinkInQuery(queryClient, documentId, link)
      invalidatePeople()
      toast.Success('Invite link expiry updated')
    }
  })

  const resetLink = useShareMutation({
    mutationKey: ['documentInvites', 'resetLink', documentId],
    fallbackError: 'Couldn’t reset invite link',
    mutationFn: async ({
      role,
      expiryDays
    }: {
      role: InviteLinkRole
      expiryDays?: InviteLinkExpiryDays
    }) => {
      const id = encodeURIComponent(requireDocumentId())
      return requestDocumentAccessApi<DocumentInviteLink>(
        `/documents/${id}/invite-links/${encodeURIComponent(role)}/reset`,
        {
          method: 'POST',
          body: expiryDays !== undefined ? { expiryDays } : undefined,
          requireOnline: true,
          fallbackError: 'Couldn’t reset invite link',
          invalidResponseError: 'Invalid invite link response'
        }
      )
    },
    onSuccess: (link) => {
      if (documentId) patchCachedInviteLinkInQuery(queryClient, documentId, link)
      invalidatePeople()
      toast.Success('Invite link reset. The old link no longer works.')
    }
  })

  const sendEmail = useShareMutation({
    mutationKey: ['documentInvites', 'sendEmail', documentId],
    fallbackError: 'Couldn’t send invites',
    mutationFn: async ({
      emails,
      role,
      note,
      notify
    }: {
      emails: string[]
      role: DocumentGrantRole
      note?: string
      notify: boolean
    }) => {
      const id = encodeURIComponent(requireDocumentId())
      const trimmedNote = note?.trim()
      const body: Record<string, unknown> = { emails, role, notify }
      if (trimmedNote) body.note = trimmedNote
      return requestDocumentAccessApi<SendEmailInvitesResponse>(`/documents/${id}/invites/email`, {
        method: 'POST',
        body,
        requireOnline: true,
        fallbackError: 'Couldn’t send invites',
        invalidResponseError: 'Invalid invite response'
      })
    },
    onSuccess: (data) => {
      invalidatePeople()
      const summary = formatEmailInviteSummary(data.results)
      if (summary.tone === 'success') toast.Success(summary.message)
      else toast.Warning(summary.message)
    }
  })

  const resendEmail = useShareMutation({
    mutationKey: ['documentInvites', 'resendEmail', documentId],
    fallbackError: 'Couldn’t resend invite',
    mutationFn: async (inviteId: string) => {
      const id = encodeURIComponent(requireDocumentId())
      return requestDocumentAccessApi<EmailInviteSummary>(
        `/documents/${id}/invites/email/${encodeURIComponent(inviteId)}/resend`,
        {
          method: 'POST',
          requireOnline: true,
          fallbackError: 'Couldn’t resend invite',
          invalidResponseError: 'Invalid resend response'
        }
      )
    },
    onSuccess: () => {
      invalidatePeople()
      toast.Success('Invite resent')
    }
  })

  const updatePendingRole = useShareMutation({
    mutationKey: ['documentInvites', 'updatePendingRole', documentId],
    fallbackError: 'Couldn’t update invite access',
    mutationFn: async ({ inviteId, role }: { inviteId: string; role: DocumentGrantRole }) => {
      const id = encodeURIComponent(requireDocumentId())
      return requestDocumentAccessApi<EmailInviteSummary>(
        `/documents/${id}/invites/email/${encodeURIComponent(inviteId)}`,
        {
          method: 'PATCH',
          body: { role },
          requireOnline: true,
          fallbackError: 'Couldn’t update invite access',
          invalidResponseError: 'Invalid invite update response'
        }
      )
    },
    onSuccess: () => {
      invalidatePeople()
      toast.Success('Invite access updated')
    }
  })

  const cancelEmail = useShareMutation({
    mutationKey: ['documentInvites', 'cancelEmail', documentId],
    fallbackError: 'Couldn’t cancel invite',
    mutationFn: async (inviteId: string) => {
      const id = encodeURIComponent(requireDocumentId())
      return requestDocumentAccessApi<{ revoked: boolean }>(
        `/documents/${id}/invites/email/${encodeURIComponent(inviteId)}`,
        {
          method: 'DELETE',
          requireOnline: true,
          fallbackError: 'Couldn’t cancel invite',
          invalidResponseError: 'Invalid cancel response'
        }
      )
    },
    onSuccess: () => {
      invalidatePeople()
      toast.Success('Invite cancelled')
    }
  })

  const copyOrCreateInviteLink = (args: {
    generalAccess: DocumentGeneralAccess
    inviteLinks?: readonly DocumentInviteLink[]
    preferredRole?: InviteLinkRole
    expiryDays?: InviteLinkExpiryDays
  }) =>
    copyOrCreateDocumentInviteLink(queryClient, {
      documentId,
      ...args,
      createLink: createLink.run
    })

  return {
    createInviteLink: createLink.run,
    updateInviteLinkExpiry: (role: InviteLinkRole, expiryDays: InviteLinkExpiryDays) =>
      updateLinkExpiry.run({ role, expiryDays }),
    resetInviteLink: (role: InviteLinkRole, expiryDays?: InviteLinkExpiryDays) =>
      resetLink.run({ role, expiryDays }),
    sendEmailInvites: sendEmail.run,
    resendEmailInvite: resendEmail.run,
    updatePendingEmailInviteRole: (inviteId: string, role: DocumentGrantRole) =>
      updatePendingRole.run({ inviteId, role }),
    cancelEmailInvite: cancelEmail.run,
    copyOrCreateInviteLink,
    isCreatingInviteLink: createLink.isPending,
    isUpdatingInviteLinkExpiry: updateLinkExpiry.isPending,
    isResettingInviteLink: resetLink.isPending,
    isSendingEmailInvites: sendEmail.isPending,
    isResendingEmailInvite: resendEmail.isPending,
    isUpdatingPendingInviteRole: updatePendingRole.isPending,
    isCancellingEmailInvite: cancelEmail.isPending
  }
}
