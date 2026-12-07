import * as toast from '@components/toast'
import { documentPeopleKey } from '@hooks/useDocumentPeople'
import { onlineManager, useMutation, useQueryClient } from '@tanstack/react-query'
import { copyToClipboard } from '@utils/clipboard'
import type { DocumentGeneralAccess, DocumentGrantRole } from '@utils/isDocumentOwner'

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
import {
  getAuthHeaders,
  OFFLINE_ERROR_MESSAGE,
  readErrorMessage,
  refuseOfflineShareMutation
} from './useDocumentSharing'

async function parseEnvelopeData<T>(response: Response, fallbackError: string): Promise<T> {
  const json = await response.json().catch(() => null)
  if (!json?.success || !json?.data) {
    throw new Error(fallbackError)
  }
  return json.data as T
}

function mergeInviteLink(
  links: readonly DocumentInviteLink[] | undefined,
  next: DocumentInviteLink
): DocumentInviteLink[] {
  const existing = links ?? []
  const filtered = existing.filter((link) => link.role !== next.role)
  return [...filtered, next]
}

/** Offline-guarded mutations for role-scoped invite links and direct email invitations. */
export function useDocumentInvites(documentId: string | undefined) {
  const queryClient = useQueryClient()

  const invalidatePeople = () => {
    if (!documentId) return
    void queryClient.invalidateQueries({ queryKey: documentPeopleKey(documentId) })
  }

  const patchCachedInviteLink = (link: DocumentInviteLink) => {
    if (!documentId) return
    queryClient.setQueryData<DocumentSharingData | undefined>(
      documentPeopleKey(documentId),
      (prev) => (prev ? { ...prev, inviteLinks: mergeInviteLink(prev.inviteLinks, link) } : prev)
    )
  }

  const createInviteLinkMutation = useMutation({
    mutationKey: ['documentInvites', 'createLink', documentId],
    networkMode: 'always',
    mutationFn: async ({
      role,
      expiryDays
    }: {
      role: InviteLinkRole
      expiryDays?: InviteLinkExpiryDays
    }) => {
      if (!documentId) throw new Error('Missing document ID')
      if (!onlineManager.isOnline()) throw new Error(OFFLINE_ERROR_MESSAGE)
      const headers = await getAuthHeaders()
      const url = `${process.env.NEXT_PUBLIC_RESTAPI_URL}/documents/${encodeURIComponent(documentId)}/invite-links`
      const body: Record<string, unknown> = { role }
      if (expiryDays !== undefined) body.expiryDays = expiryDays
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body)
      })
      if (!response.ok) {
        throw new Error(await readErrorMessage(response, 'Couldn’t create invite link'))
      }
      return parseEnvelopeData<DocumentInviteLink>(response, 'Invalid invite link response')
    },
    onSuccess: (link) => {
      patchCachedInviteLink(link)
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
      if (!documentId) throw new Error('Missing document ID')
      if (!onlineManager.isOnline()) throw new Error(OFFLINE_ERROR_MESSAGE)
      const headers = await getAuthHeaders()
      const url = `${process.env.NEXT_PUBLIC_RESTAPI_URL}/documents/${encodeURIComponent(documentId)}/invite-links/${encodeURIComponent(role)}`
      const response = await fetch(url, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ expiryDays })
      })
      if (!response.ok) {
        throw new Error(await readErrorMessage(response, 'Couldn’t update link expiry'))
      }
      return parseEnvelopeData<DocumentInviteLink>(response, 'Invalid invite link response')
    },
    onSuccess: (link) => {
      patchCachedInviteLink(link)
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
      if (!documentId) throw new Error('Missing document ID')
      if (!onlineManager.isOnline()) throw new Error(OFFLINE_ERROR_MESSAGE)
      const headers = await getAuthHeaders()
      const url = `${process.env.NEXT_PUBLIC_RESTAPI_URL}/documents/${encodeURIComponent(documentId)}/invite-links/${encodeURIComponent(role)}/reset`
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: expiryDays !== undefined ? JSON.stringify({ expiryDays }) : undefined
      })
      if (!response.ok) {
        throw new Error(await readErrorMessage(response, 'Couldn’t reset invite link'))
      }
      return parseEnvelopeData<DocumentInviteLink>(response, 'Invalid invite link response')
    },
    onSuccess: (link) => {
      patchCachedInviteLink(link)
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
      if (!documentId) throw new Error('Missing document ID')
      if (!onlineManager.isOnline()) throw new Error(OFFLINE_ERROR_MESSAGE)
      const headers = await getAuthHeaders()
      const url = `${process.env.NEXT_PUBLIC_RESTAPI_URL}/documents/${encodeURIComponent(documentId)}/invites/email`
      const trimmedNote = note?.trim()
      const body: Record<string, unknown> = { emails, role, notify }
      if (trimmedNote) body.note = trimmedNote
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body)
      })
      if (!response.ok) {
        throw new Error(await readErrorMessage(response, 'Couldn’t send invites'))
      }
      return parseEnvelopeData<SendEmailInvitesResponse>(response, 'Invalid invite response')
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
      if (!documentId) throw new Error('Missing document ID')
      if (!onlineManager.isOnline()) throw new Error(OFFLINE_ERROR_MESSAGE)
      const headers = await getAuthHeaders()
      const url = `${process.env.NEXT_PUBLIC_RESTAPI_URL}/documents/${encodeURIComponent(documentId)}/invites/email/${encodeURIComponent(inviteId)}/resend`
      const response = await fetch(url, { method: 'POST', headers })
      if (!response.ok) {
        throw new Error(await readErrorMessage(response, 'Couldn’t resend invite'))
      }
      return parseEnvelopeData<EmailInviteSummary>(response, 'Invalid resend response')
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
      if (!documentId) throw new Error('Missing document ID')
      if (!onlineManager.isOnline()) throw new Error(OFFLINE_ERROR_MESSAGE)
      const headers = await getAuthHeaders()
      const url = `${process.env.NEXT_PUBLIC_RESTAPI_URL}/documents/${encodeURIComponent(documentId)}/invites/email/${encodeURIComponent(inviteId)}`
      const response = await fetch(url, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ role })
      })
      if (!response.ok) {
        throw new Error(await readErrorMessage(response, 'Couldn’t update invite access'))
      }
      return parseEnvelopeData<EmailInviteSummary>(response, 'Invalid invite update response')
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
      if (!documentId) throw new Error('Missing document ID')
      if (!onlineManager.isOnline()) throw new Error(OFFLINE_ERROR_MESSAGE)
      const headers = await getAuthHeaders()
      const url = `${process.env.NEXT_PUBLIC_RESTAPI_URL}/documents/${encodeURIComponent(documentId)}/invites/email/${encodeURIComponent(inviteId)}`
      const response = await fetch(url, { method: 'DELETE', headers })
      if (!response.ok) {
        throw new Error(await readErrorMessage(response, 'Couldn’t cancel invite'))
      }
      return parseEnvelopeData<{ revoked: boolean }>(response, 'Invalid cancel response')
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

  const copyOrCreateInviteLink = async (args: {
    generalAccess: DocumentGeneralAccess
    inviteLinks?: readonly DocumentInviteLink[]
    preferredRole?: InviteLinkRole
    expiryDays?: InviteLinkExpiryDays
  }): Promise<boolean> => {
    const allowed = getAllowedInviteLinkRoles(args.generalAccess)
    if (allowed.length === 0) return false

    const cachedLinks =
      args.inviteLinks ??
      (documentId
        ? queryClient.getQueryData<DocumentSharingData>(documentPeopleKey(documentId))?.inviteLinks
        : undefined)

    const existing = args.preferredRole
      ? findInviteLinkByRole(cachedLinks, args.generalAccess, args.preferredRole)
      : pickPrimaryInviteLink(cachedLinks, args.generalAccess)

    let targetUrl = existing?.url
    if (!targetUrl) {
      const targetRole =
        args.preferredRole && allowed.some((opt) => opt.value === args.preferredRole)
          ? args.preferredRole
          : allowed[0].value
      try {
        const created = await createInviteLink({
          role: targetRole,
          expiryDays: args.expiryDays ?? DEFAULT_INVITE_LINK_EXPIRY_DAYS
        })
        if (!created) return false
        targetUrl = created.url
      } catch {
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
