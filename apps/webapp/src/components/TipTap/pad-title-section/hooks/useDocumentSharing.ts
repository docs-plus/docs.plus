import { ownerDocumentsPrefix } from '@components/settings/documentsQueryKey'
import * as toast from '@components/toast'
import {
  documentPeopleKey,
  refuseOfflineShareMutation,
  requestDocumentAccessApi,
  unbanDocumentChatUser
} from '@hooks/useDocumentPeople'
import { padUrl } from '@services/padUrl'
import { documentRestPath, RestApiError } from '@services/restApi'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  type DocumentGeneralAccess,
  type DocumentGrantRole,
  getCallerUserId
} from '@utils/documentAccessPolicy'
import type { DocumentAgentAccessPolicy, DocumentMetadata } from '@utils/fetchDocument'
import { adoptDocumentSlug, adoptOwner, patchOpenPadMetadata } from '@utils/openPadMetadata'
import { useCallback } from 'react'

import type {
  DocumentSettingsPatch,
  DocumentSharingData,
  InitiateOwnershipTransferInput,
  RenameSlugResult,
  SlugAvailabilityResult,
  SwitchInviteOnlyKeepEntry
} from '../types'

type AccessRequestAction =
  | { action: 'approve'; requestId: string; role: DocumentGrantRole }
  | { action: 'decline'; requestId: string }

/** Shared offline-guarded TanStack mutation helper for sharing and invite writes. */
export function useShareMutation<TData, TVariables>(options: {
  mutationKey: readonly unknown[]
  mutationFn: (variables: TVariables) => Promise<TData>
  fallbackError: string
  toastOnError?: boolean
  onSuccess?: (data: TData, variables: TVariables) => void
}) {
  const mutation = useMutation({
    mutationKey: options.mutationKey,
    networkMode: 'always',
    mutationFn: options.mutationFn,
    onSuccess: options.onSuccess,
    onError: (error) => {
      if (options.toastOnError === false) return
      toast.Error(error instanceof Error ? error.message : options.fallbackError)
    }
  })

  return {
    run: async (variables: TVariables): Promise<TData | null> => {
      if (refuseOfflineShareMutation()) return null
      return mutation.mutateAsync(variables)
    },
    isPending: mutation.isPending
  }
}

/** Offline-guarded mutations for general access, grants, Invite only switch, and AI policy. */
export function useDocumentSharingMutations(documentId: string | undefined, slug?: string) {
  const queryClient = useQueryClient()

  const invalidatePeople = () => {
    if (!documentId) return
    void queryClient.invalidateQueries({ queryKey: documentPeopleKey(documentId) })
  }

  const requireDocumentId = () => {
    if (!documentId) throw new Error('Missing document ID')
    return documentId
  }

  const docApi = <T = unknown>(
    suffix: string,
    opts: Omit<Parameters<typeof requestDocumentAccessApi>[1], 'requireOnline'>
  ) =>
    requestDocumentAccessApi<T>(documentRestPath(requireDocumentId(), suffix), {
      requireOnline: true,
      requireEnvelopeData: false,
      ...opts
    })

  const docMutation = <TData, TVariables>(opts: {
    key: string
    fallbackError: string
    toastOnError?: boolean
    mutationFn: (variables: TVariables, fallbackError: string) => Promise<TData>
    onSuccess?: (data: TData, variables: TVariables) => void
  }) =>
    useShareMutation<TData, TVariables>({
      mutationKey: ['documentSharing', opts.key, documentId],
      fallbackError: opts.fallbackError,
      toastOnError: opts.toastOnError,
      mutationFn: (variables) => opts.mutationFn(variables, opts.fallbackError),
      onSuccess: opts.onSuccess
    })

  const generalAccess = docMutation({
    key: 'generalAccess',
    fallbackError: 'Couldn’t update General access',
    mutationFn: async (nextAccess: DocumentGeneralAccess, fallbackError) => {
      const body: Record<string, unknown> = { generalAccess: nextAccess }
      if (slug) body.slug = slug
      const data = await docApi<{
        generalAccess?: DocumentGeneralAccess
        isPrivate?: boolean
        readOnly?: boolean
      }>('/general-access', { method: 'PUT', body, fallbackError })
      return {
        generalAccess: data?.generalAccess ?? nextAccess,
        isPrivate: data?.isPrivate ?? nextAccess === 'invite',
        readOnly: data?.readOnly ?? (nextAccess === 'view' || nextAccess === 'comment')
      }
    },
    onSuccess: (data) => {
      if (documentId) {
        patchOpenPadMetadata(documentId, {
          generalAccess: data.generalAccess,
          isPrivate: data.isPrivate,
          readOnly: data.readOnly
        })
      }
      invalidatePeople()
      toast.Success('General access updated')
    }
  })

  const switchToInviteOnly = docMutation({
    key: 'inviteOnly',
    fallbackError: 'Couldn’t switch to Invite only',
    mutationFn: (keep: SwitchInviteOnlyKeepEntry[], fallbackError) => {
      const body: Record<string, unknown> = { keep }
      if (slug) body.slug = slug
      return docApi('/invite-only', { method: 'POST', body, fallbackError })
    },
    onSuccess: () => {
      if (documentId) {
        patchOpenPadMetadata(documentId, {
          generalAccess: 'invite',
          isPrivate: true,
          readOnly: false
        })
      }
      invalidatePeople()
      toast.Success('Document is now Invite only')
    }
  })

  const updateGrant = docMutation({
    key: 'updateGrant',
    fallbackError: 'Couldn’t update access',
    mutationFn: (
      {
        userId,
        role,
        expiresAt
      }: { userId: string; role: DocumentGrantRole; expiresAt?: string | null },
      fallbackError
    ) => {
      const body: Record<string, unknown> = { role }
      if (expiresAt !== undefined) body.expiresAt = expiresAt
      return docApi(`/grants/${encodeURIComponent(userId)}`, {
        method: 'PATCH',
        body,
        fallbackError
      })
    },
    onSuccess: (_data, variables) => {
      invalidatePeople()
      if (variables.expiresAt === null) {
        toast.Success('Expiration removed')
      } else if (variables.expiresAt !== undefined) {
        toast.Success('Access expiration updated')
      } else {
        toast.Success('Access updated')
      }
    }
  })

  const removeGrant = docMutation({
    key: 'removeGrant',
    fallbackError: 'Couldn’t remove access',
    mutationFn: (userId: string, fallbackError) =>
      docApi(`/grants/${encodeURIComponent(userId)}`, { method: 'DELETE', fallbackError }),
    onSuccess: () => {
      invalidatePeople()
      toast.Success('Access removed')
    }
  })

  const documentSettings = docMutation({
    key: 'settings',
    fallbackError: 'Couldn’t update sharing settings',
    mutationFn: async (patch: DocumentSettingsPatch, fallbackError) => {
      const data = await docApi<DocumentSettingsPatch | undefined>('/settings', {
        method: 'PUT',
        body: patch,
        fallbackError
      })
      return { ...patch, ...(data && typeof data === 'object' ? data : {}) }
    },
    onSuccess: (resolved, patch) => {
      const metadataPatch: Partial<DocumentMetadata> = {}
      if (resolved.agentAccessPolicy !== undefined) {
        metadataPatch.agentAccessPolicy = resolved.agentAccessPolicy
      }
      if (resolved.disableViewerExport !== undefined) {
        metadataPatch.disableViewerExport = resolved.disableViewerExport
      }
      if (resolved.allowVisitorCopy !== undefined) {
        metadataPatch.allowVisitorCopy = resolved.allowVisitorCopy
      }
      if (documentId && Object.keys(metadataPatch).length > 0) {
        patchOpenPadMetadata(documentId, metadataPatch)
        queryClient.setQueryData<DocumentSharingData | undefined>(
          documentPeopleKey(documentId),
          (prev) => (prev ? { ...prev, ...metadataPatch } : prev)
        )
      }
      if (
        patch.agentAccessPolicy !== undefined &&
        patch.disableViewerExport === undefined &&
        patch.allowVisitorCopy === undefined
      ) {
        toast.Success('Connected AI apps setting updated')
      } else {
        toast.Success('Sharing settings updated')
      }
    }
  })

  const unbanChat = docMutation({
    key: 'unbanChatUser',
    fallbackError: 'Couldn’t restore user to chat',
    mutationFn: async (userId: string) => {
      await unbanDocumentChatUser(requireDocumentId(), userId)
      return userId
    },
    onSuccess: () => {
      invalidatePeople()
      toast.Success('Restored to chat')
    }
  })

  const handleAccessRequest = docMutation<
    { handled: 'approved' | 'declined' | 'already-handled' },
    AccessRequestAction
  >({
    key: 'handleAccessRequest',
    fallbackError: 'Couldn’t update access request',
    mutationFn: async (input) => {
      const isApprove = input.action === 'approve'
      try {
        await docApi(`/access-requests/${encodeURIComponent(input.requestId)}/${input.action}`, {
          method: 'POST',
          body: isApprove ? { role: input.role } : {},
          fallbackError: isApprove
            ? 'Couldn’t approve access request'
            : 'Couldn’t decline access request'
        })
        return { handled: isApprove ? 'approved' : 'declined' }
      } catch (error) {
        if (error instanceof RestApiError && error.status === 409) {
          return { handled: 'already-handled' }
        }
        throw error
      }
    },
    onSuccess: (result) => {
      invalidatePeople()
      if (result.handled === 'already-handled') toast.Info('Already handled')
      else if (result.handled === 'approved') toast.Success('Access request approved')
      else toast.Success('Access request declined')
    }
  })

  const initiateTransfer = docMutation({
    key: 'initiateTransfer',
    fallbackError: 'Couldn’t send ownership transfer',
    mutationFn: (input: InitiateOwnershipTransferInput, fallbackError) => {
      const body: Record<string, unknown> = {}
      if (input.targetUserId) body.targetUserId = input.targetUserId
      if (input.email) body.email = input.email.trim().toLowerCase()
      return docApi('/ownership-transfer', { method: 'POST', body, fallbackError })
    },
    onSuccess: () => {
      invalidatePeople()
      toast.Success('Ownership transfer sent')
    }
  })

  const cancelTransfer = docMutation({
    key: 'cancelTransfer',
    fallbackError: 'Couldn’t cancel ownership transfer',
    mutationFn: (_: undefined, fallbackError) =>
      docApi('/ownership-transfer', { method: 'DELETE', fallbackError }),
    onSuccess: () => {
      invalidatePeople()
      toast.Success('Ownership transfer cancelled')
    }
  })

  const acceptTransfer = docMutation({
    key: 'acceptTransfer',
    fallbackError: 'Couldn’t accept ownership transfer',
    mutationFn: (_: undefined, fallbackError) =>
      docApi<{ ownerId?: string }>('/ownership-transfer/accept', {
        method: 'POST',
        body: {},
        fallbackError
      }),
    onSuccess: (data) => {
      const callerId = getCallerUserId()
      const nextOwnerId = data?.ownerId ?? callerId
      if (documentId && nextOwnerId) adoptOwner(documentId, nextOwnerId)
      invalidatePeople()
      if (callerId) {
        void queryClient.invalidateQueries({ queryKey: ownerDocumentsPrefix(callerId) })
      }
      toast.Success('You are now the owner of this document')
    }
  })

  const declineTransfer = docMutation({
    key: 'declineTransfer',
    fallbackError: 'Couldn’t decline ownership transfer',
    mutationFn: (_: undefined, fallbackError) =>
      docApi('/ownership-transfer/decline', { method: 'POST', body: {}, fallbackError }),
    onSuccess: () => {
      invalidatePeople()
      toast.Success('Ownership transfer declined')
    }
  })

  const renameSlugMutation = docMutation<RenameSlugResult, string>({
    key: 'renameSlug',
    fallbackError: 'Couldn’t rename link',
    toastOnError: false,
    mutationFn: (name, fallbackError) =>
      docApi<RenameSlugResult>('/slug', {
        method: 'PUT',
        body: { name },
        requireEnvelopeData: true,
        fallbackError,
        invalidResponseError: 'Invalid rename response'
      }),
    onSuccess: (result) => {
      if (documentId) adoptDocumentSlug(documentId, result.slug)
      void padUrl.go?.({ kind: 'slugRenamed', slug: result.slug })
      invalidatePeople()
      const callerId = getCallerUserId()
      if (callerId) {
        void queryClient.invalidateQueries({ queryKey: ownerDocumentsPrefix(callerId) })
      }
    }
  })

  const checkSlugAvailability = useCallback(
    async (name: string, signal?: AbortSignal): Promise<SlugAvailabilityResult> => {
      if (!documentId) throw new Error('Missing document ID')
      return requestDocumentAccessApi<SlugAvailabilityResult>(
        documentRestPath(documentId, `/slug/check?name=${encodeURIComponent(name)}`),
        {
          method: 'GET',
          signal,
          requireOnline: true,
          fallbackError: 'Couldn’t check this name right now.',
          invalidResponseError: 'Couldn’t check this name right now.'
        }
      )
    },
    [documentId]
  )

  return {
    updateGeneralAccess: generalAccess.run,
    switchToInviteOnly: switchToInviteOnly.run,
    updateGrantRole: (userId: string, role: DocumentGrantRole, expiresAt?: string | null) =>
      updateGrant.run({ userId, role, expiresAt }),
    removeGrant: removeGrant.run,
    updateAgentAccessPolicy: (agentAccessPolicy: DocumentAgentAccessPolicy) =>
      documentSettings.run({ agentAccessPolicy }),
    updateSettings: documentSettings.run,
    unbanChatUser: unbanChat.run,
    approveAccessRequest: (requestId: string, role: DocumentGrantRole) =>
      handleAccessRequest.run({ action: 'approve', requestId, role }),
    declineAccessRequest: (requestId: string) =>
      handleAccessRequest.run({ action: 'decline', requestId }),
    initiateOwnershipTransfer: initiateTransfer.run,
    cancelOwnershipTransfer: () => cancelTransfer.run(undefined),
    acceptOwnershipTransfer: () => acceptTransfer.run(undefined),
    declineOwnershipTransfer: () => declineTransfer.run(undefined),
    checkSlugAvailability,
    renameSlug: renameSlugMutation.run,
    isUpdatingGeneralAccess: generalAccess.isPending,
    isSwitchingToInviteOnly: switchToInviteOnly.isPending,
    isUpdatingGrant: updateGrant.isPending,
    isRemovingGrant: removeGrant.isPending,
    isUpdatingAgentPolicy: documentSettings.isPending,
    isUpdatingSettings: documentSettings.isPending,
    isUnbanningChatUser: unbanChat.isPending,
    isHandlingAccessRequest: handleAccessRequest.isPending,
    isUpdatingTransfer:
      initiateTransfer.isPending ||
      cancelTransfer.isPending ||
      acceptTransfer.isPending ||
      declineTransfer.isPending,
    isRenamingSlug: renameSlugMutation.isPending
  }
}
