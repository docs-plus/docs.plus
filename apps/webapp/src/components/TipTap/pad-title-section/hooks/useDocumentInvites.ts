import * as toast from '@components/toast'
import {
  documentPeopleKey,
  fetchDocumentPeople,
  refuseOfflineShareMutation,
  requestDocumentAccessApi
} from '@hooks/useDocumentPeople'
import { type QueryClient, useMutation, useQueryClient } from '@tanstack/react-query'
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
 * Copies an existing invite link or creates one only after confirming none exists on the server.
 * Standalone so `PadTitle` can run it on demand without mounting 7 idle mutations.
 * Fail-closed on cold cache (`inviteLinks === undefined`): fetches live `GET /people` first so
 * an existing 1d/30d expiry is never overwritten and a lower-role link never mints an `edit` link.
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

  const createInviteLinkMutation = useMutation({
    mutationKey: ['documentInvites', 'createLink', documentId],
    networkMode: 'always',
    mutationFn: async (args: { role: InviteLinkRole; expiryDays?: InviteLinkExpiryDays }) =>
      createInviteLinkRequest(requireDocumentId(), args),
    onSuccess: (link) => {
      if (documentId) patchCachedInviteLinkInQuery(queryClient, documentId, link)
      invalidatePeople()
    },
    onError: (error) => {
      toast.Error(error instanceof Error ? error.message : 'Couldn’t create invite link')
    }
  })

  const updateInviteLinkExpiryMutation = useMutation({
    mutationKey: ['documentInvites', 'updateLinkExpiry', documentId],
    networkMode: 'always',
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
    },
    onError: (error) => {
      toast.Error(error instanceof Error ? error.message : 'Couldn’t update link expiry')
    }
  })

  const resetInviteLinkMutation = useMutation({
    mutationKey: ['documentInvites', 'resetLink', documentId],
    networkMode: 'always',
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
    },
    onError: (error) => {
      toast.Error(error instanceof Error ? error.message : 'Couldn’t reset invite link')
    }
  })

  const sendEmailInvitesMutation = useMutation({
    mutationKey: ['documentInvites', 'sendEmail', documentId],
    networkMode: 'always',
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
    },
    onError: (error) => {
      toast.Error(error instanceof Error ? error.message : 'Couldn’t send invites')
    }
  })

  const resendEmailInviteMutation = useMutation({
    mutationKey: ['documentInvites', 'resendEmail', documentId],
    networkMode: 'always',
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
    },
    onError: (error) => {
      toast.Error(error instanceof Error ? error.message : 'Couldn’t resend invite')
    }
  })

  const updatePendingEmailInviteRoleMutation = useMutation({
    mutationKey: ['documentInvites', 'updatePendingRole', documentId],
    networkMode: 'always',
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
    },
    onError: (error) => {
      toast.Error(error instanceof Error ? error.message : 'Couldn’t update invite access')
    }
  })

  const cancelEmailInviteMutation = useMutation({
    mutationKey: ['documentInvites', 'cancelEmail', documentId],
    networkMode: 'always',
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
    },
    onError: (error) => {
      toast.Error(error instanceof Error ? error.message : 'Couldn’t cancel invite')
    }
  })

  const createInviteLink = async (args: {
    role: InviteLinkRole
    expiryDays?: InviteLinkExpiryDays
  }) => {
    if (refuseOfflineShareMutation()) return null
    return createInviteLinkMutation.mutateAsync(args)
  }

  const copyOrCreateInviteLink = (args: {
    generalAccess: DocumentGeneralAccess
    inviteLinks?: readonly DocumentInviteLink[]
    preferredRole?: InviteLinkRole
    expiryDays?: InviteLinkExpiryDays
  }) =>
    copyOrCreateDocumentInviteLink(queryClient, {
      documentId,
      ...args,
      createLink: createInviteLink
    })

  return {
    createInviteLink,
    updateInviteLinkExpiry: async (role: InviteLinkRole, expiryDays: InviteLinkExpiryDays) => {
      if (refuseOfflineShareMutation()) return null
      return updateInviteLinkExpiryMutation.mutateAsync({ role, expiryDays })
    },
    resetInviteLink: async (role: InviteLinkRole, expiryDays?: InviteLinkExpiryDays) => {
      if (refuseOfflineShareMutation()) return null
      return resetInviteLinkMutation.mutateAsync({ role, expiryDays })
    },
    sendEmailInvites: async (args: {
      emails: string[]
      role: DocumentGrantRole
      note?: string
      notify: boolean
    }) => {
      if (refuseOfflineShareMutation()) return null
      return sendEmailInvitesMutation.mutateAsync(args)
    },
    resendEmailInvite: async (inviteId: string) => {
      if (refuseOfflineShareMutation()) return null
      return resendEmailInviteMutation.mutateAsync(inviteId)
    },
    updatePendingEmailInviteRole: async (inviteId: string, role: DocumentGrantRole) => {
      if (refuseOfflineShareMutation()) return null
      return updatePendingEmailInviteRoleMutation.mutateAsync({ inviteId, role })
    },
    cancelEmailInvite: async (inviteId: string) => {
      if (refuseOfflineShareMutation()) return null
      return cancelEmailInviteMutation.mutateAsync(inviteId)
    },
    copyOrCreateInviteLink,
    isCreatingInviteLink: createInviteLinkMutation.isPending,
    isUpdatingInviteLinkExpiry: updateInviteLinkExpiryMutation.isPending,
    isResettingInviteLink: resetInviteLinkMutation.isPending,
    isSendingEmailInvites: sendEmailInvitesMutation.isPending,
    isResendingEmailInvite: resendEmailInviteMutation.isPending,
    isUpdatingPendingInviteRole: updatePendingEmailInviteRoleMutation.isPending,
    isCancellingEmailInvite: cancelEmailInviteMutation.isPending
  }
}
