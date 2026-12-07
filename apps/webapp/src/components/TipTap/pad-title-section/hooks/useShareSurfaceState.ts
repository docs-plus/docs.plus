import * as toast from '@components/toast'
import useCopyToClipboard from '@hooks/useCopyToClipboard'
import {
  refuseOfflineShareMutation,
  useDocumentPeople,
  useLeaveDocumentGrant
} from '@hooks/useDocumentPeople'
import { padUrl } from '@services/padUrl'
import { selectIsSignedIn, useAuthStore, useStore } from '@stores'
import { resolveDisplayName } from '@utils/avatarFace'
import { copyToClipboard } from '@utils/clipboard'
import {
  canManageDocumentAccess,
  type DocumentGeneralAccess,
  type DocumentGrantRole,
  isDocumentOwner,
  resolveEffectiveRole,
  resolveGeneralAccess,
  selectCallerUserId
} from '@utils/documentAccessPolicy'
import { openInlineSignInDialog } from '@utils/openInlineSignInDialog'
import { openLeaveDocumentConfirm } from '@utils/openLeaveDocumentConfirm'
import { plainTitle } from '@utils/titleWrite'
import { useRouter } from 'next/router'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import {
  openMakePublicConfirm,
  openRemoveAccessConfirm,
  openSwitchToInviteOnlyDialog
} from '../components/shareConfirmDialogs'
import type {
  DocumentSharingGrant,
  InviteLinkExpiryDays,
  InviteLinkRole,
  PendingEmailInvite,
  ShareInviteLinkState,
  ShareSurfaceVariant,
  ShareTab,
  SwitchInviteOnlyKeepEntry
} from '../types'
import {
  computeRecentSwitchGroups,
  DEFAULT_AGENT_ACCESS_POLICY,
  DEFAULT_INVITE_LINK_EXPIRY_DAYS,
  findInviteLinkByRole,
  getAllowedInviteLinkRoles,
  inferInviteLinkExpiryDays,
  pickPrimaryInviteLink,
  REMOVE_ACCESS_OPTION_VALUE,
  resolveShareCopyLinkVariant,
  triggerNativeShare
} from '../utils/shareConfig'
import { useDocumentInvites } from './useDocumentInvites'
import { useDocumentSharingMutations } from './useDocumentSharing'

function useTransientCopied(durationMs = 2000) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [])

  const trigger = useCallback(() => {
    setCopied(true)
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => setCopied(false), durationMs)
  }, [durationMs])

  return { copied, trigger }
}

/**
 * Shared deep state, derived access, invite-link selection, and guarded actions for
 * desktop `SharePopover` and mobile `ShareSheet`.
 */
export function useShareSurfaceState({
  surface,
  onClose
}: {
  surface: ShareSurfaceVariant
  onClose: () => void
}) {
  const router = useRouter()
  const metadata = useStore((state) => state.settings.metadata)
  const isAuthServiceAvailable = Boolean(useStore((state) => state.settings.isAuthServiceAvailable))
  const user = useAuthStore((state) => state.profile)
  const profileId = useAuthStore(selectCallerUserId)
  const isSignedIn = useAuthStore(selectIsSignedIn)

  const [activeTab, setActiveTab] = useState<ShareTab>('Share')
  const [selectedInviteRole, setSelectedInviteRole] = useState<InviteLinkRole | null>(null)
  const [draftInviteExpiry, setDraftInviteExpiry] = useState<InviteLinkExpiryDays>(
    DEFAULT_INVITE_LINK_EXPIRY_DAYS
  )
  const { copy: copyDocLink, copied: docLinkCopied } = useCopyToClipboard({
    successMessage: 'Link copied!'
  })
  const { copied: inviteLinkCopied, trigger: triggerInviteCopied } = useTransientCopied()

  const documentId = metadata?.documentId
  const slug = metadata?.slug || ''
  const title = plainTitle(metadata?.title || '') || 'Untitled'
  const description = metadata?.description
  const shareUrl = padUrl.link({ kind: 'document' })

  const peopleQuery = useDocumentPeople(documentId, isSignedIn)
  const mutations = useDocumentSharingMutations(documentId, slug)
  const invites = useDocumentInvites(documentId)
  const { leaveDocument, isLeaving } = useLeaveDocumentGrant(profileId)

  const isOpenDocument = Boolean(documentId && !metadata?.ownerId)
  const isOwner = isDocumentOwner(metadata, profileId)
  const generalAccess = peopleQuery.data?.generalAccess ?? resolveGeneralAccess(metadata)
  const effectiveRole = peopleQuery.data?.effectiveRole ?? resolveEffectiveRole(metadata, profileId)
  const canManageAccess = !isOpenDocument && canManageDocumentAccess(effectiveRole)

  const activeGrants = useMemo<DocumentSharingGrant[]>(
    () => (peopleQuery.data?.grants ?? []).filter((g) => g.userId !== metadata?.ownerId),
    [peopleQuery.data?.grants, metadata?.ownerId]
  )

  const pendingInvites = useMemo<PendingEmailInvite[]>(
    () => (canManageAccess ? (peopleQuery.data?.pendingEmailInvites ?? []) : []),
    [canManageAccess, peopleQuery.data?.pendingEmailInvites]
  )

  const ownerProfile = useMemo(() => {
    if (!metadata?.ownerId) return null
    if (metadata.ownerProfile) return metadata.ownerProfile
    const ownerEditor = peopleQuery.data?.editors?.find((e) => e.isOwner)
    if (ownerEditor?.profile) return ownerEditor.profile
    if (isOwner && user) return user
    return null
  }, [metadata?.ownerId, metadata?.ownerProfile, peopleQuery.data?.editors, isOwner, user])

  const ownerName = resolveDisplayName(ownerProfile) ?? 'the owner'
  const peopleCount = (metadata?.ownerId ? 1 : 0) + activeGrants.length

  const collaboratorEmails = useMemo(
    () =>
      activeGrants.map((g) => g.email?.trim()).filter((email): email is string => Boolean(email)),
    [activeGrants]
  )

  const hasActiveSelfGrant =
    !isOwner &&
    Boolean(profileId) &&
    (activeGrants.some((g) => g.userId === profileId) || Boolean(metadata?.storedGrantRole))

  const agentAccessPolicy =
    peopleQuery.data?.agentAccessPolicy ??
    metadata?.agentAccessPolicy ??
    DEFAULT_AGENT_ACCESS_POLICY

  const showTabs = isOwner || generalAccess !== 'invite'
  const visibleTab: ShareTab = showTabs ? activeTab : 'Share'

  const recentSwitchGroups = useMemo(
    () => computeRecentSwitchGroups(peopleQuery.data, metadata?.ownerId),
    [peopleQuery.data, metadata?.ownerId]
  )

  const inviteLinks = peopleQuery.data?.inviteLinks
  const allowedInviteRoles = getAllowedInviteLinkRoles(generalAccess)
  const primaryInviteLink = pickPrimaryInviteLink(inviteLinks, generalAccess)
  const activeInviteRole: InviteLinkRole | null =
    allowedInviteRoles.length === 0
      ? null
      : selectedInviteRole && allowedInviteRoles.some((opt) => opt.value === selectedInviteRole)
        ? selectedInviteRole
        : (primaryInviteLink?.role ?? allowedInviteRoles[0].value)
  const activeInviteLink = activeInviteRole
    ? findInviteLinkByRole(inviteLinks, generalAccess, activeInviteRole)
    : null
  const activeInviteExpiry: InviteLinkExpiryDays = activeInviteLink
    ? inferInviteLinkExpiryDays(activeInviteLink.expiresAt)
    : draftInviteExpiry

  const inviteLinkBusy =
    invites.isCreatingInviteLink ||
    invites.isUpdatingInviteLinkExpiry ||
    invites.isResettingInviteLink

  const pendingBusy =
    invites.isUpdatingPendingInviteRole ||
    invites.isResendingEmailInvite ||
    invites.isCancellingEmailInvite

  const grantBusy = mutations.isUpdatingGrant || mutations.isRemovingGrant

  const handleCopyInviteLink = async (): Promise<boolean> => {
    const ok = await invites.copyOrCreateInviteLink({
      generalAccess,
      inviteLinks,
      preferredRole:
        selectedInviteRole ??
        (inviteLinks !== undefined ? (activeInviteRole ?? undefined) : undefined),
      expiryDays: activeInviteExpiry
    })
    if (ok) triggerInviteCopied()
    return ok
  }

  const handleSelectInviteRole = (nextRole: InviteLinkRole) => {
    if (nextRole === activeInviteRole) return
    setSelectedInviteRole(nextRole)
    if (primaryInviteLink && !findInviteLinkByRole(inviteLinks, generalAccess, nextRole)) {
      void invites
        .createInviteLink({ role: nextRole, expiryDays: activeInviteExpiry })
        .catch(() => {})
    }
  }

  const handleSelectInviteExpiry = (days: InviteLinkExpiryDays) => {
    setDraftInviteExpiry(days)
    if (activeInviteLink && activeInviteRole) {
      void invites.updateInviteLinkExpiry(activeInviteRole, days).catch(() => {})
    }
  }

  const handleResetInviteLink = () => {
    if (!activeInviteLink || !activeInviteRole) return
    void invites.resetInviteLink(activeInviteRole, activeInviteExpiry).catch(() => {})
  }

  const inviteLink: ShareInviteLinkState = {
    allowedRoles: allowedInviteRoles,
    primaryLink: primaryInviteLink,
    activeRole: activeInviteRole,
    activeLink: activeInviteLink,
    activeExpiry: activeInviteExpiry,
    copied: inviteLinkCopied,
    busy: inviteLinkBusy,
    isCreating: invites.isCreatingInviteLink,
    isResetting: invites.isResettingInviteLink,
    copy: handleCopyInviteLink,
    selectRole: handleSelectInviteRole,
    selectExpiry: handleSelectInviteExpiry,
    reset: handleResetInviteLink
  }

  const handleCopyEmails = async () => {
    if (collaboratorEmails.length === 0) return
    const ok = await copyToClipboard(collaboratorEmails.join(', '))
    if (ok) toast.Success('Emails copied')
    else toast.Error('Couldn’t copy emails')
  }

  const handleCopyLink = () => {
    void copyDocLink(shareUrl)
  }

  const handleNativeShare = () => {
    triggerNativeShare({ title, text: description, url: shareUrl })
  }

  const handleSignIn = () => {
    onClose()
    openInlineSignInDialog()
  }

  const handleRemoveGrant = (grant: DocumentSharingGrant, onRemoved?: () => void) => {
    if (refuseOfflineShareMutation()) return
    const personName = resolveDisplayName(grant.profile) ?? grant.email ?? 'this person'
    openRemoveAccessConfirm({
      personName,
      generalAccess,
      onConfirm: async () => {
        const res = await mutations.removeGrant(grant.userId)
        if (res !== null) onRemoved?.()
      }
    })
  }

  const handleUpdateGrantRole = async (
    grant: DocumentSharingGrant,
    nextRole: DocumentGrantRole
  ): Promise<boolean> => {
    if (nextRole === grant.role) return true
    if (refuseOfflineShareMutation()) return false
    try {
      const res = await mutations.updateGrantRole(grant.userId, nextRole)
      return res !== null
    } catch {
      return false
    }
  }

  const handleDesktopGrantRoleChange = (grant: DocumentSharingGrant, nextValue: string) => {
    if (nextValue === grant.role) return
    if (refuseOfflineShareMutation()) return
    if (nextValue === REMOVE_ACCESS_OPTION_VALUE) {
      handleRemoveGrant(grant)
      return
    }
    void handleUpdateGrantRole(grant, nextValue as DocumentGrantRole)
  }

  const handleGeneralAccessChange = (
    next: DocumentGeneralAccess,
    callbacks?: {
      onSwitchInviteOnly?: () => void
      onUpdated?: () => void
    }
  ) => {
    if (next === generalAccess) {
      callbacks?.onUpdated?.()
      return
    }
    if (refuseOfflineShareMutation()) return

    if (next === 'invite') {
      if (callbacks?.onSwitchInviteOnly) {
        callbacks.onSwitchInviteOnly()
      } else {
        openSwitchToInviteOnlyDialog({
          groups: recentSwitchGroups,
          onConfirm: (keep) => mutations.switchToInviteOnly(keep)
        })
      }
      return
    }

    if (generalAccess === 'invite') {
      openMakePublicConfirm({
        target: next,
        onConfirm: async () => {
          const res = await mutations.updateGeneralAccess(next)
          if (res !== null) callbacks?.onUpdated?.()
        }
      })
      return
    }

    void mutations
      .updateGeneralAccess(next)
      .then((res) => {
        if (res !== null) callbacks?.onUpdated?.()
      })
      .catch(() => {})
  }

  const handleConfirmSwitchToInviteOnly = async (
    keep: SwitchInviteOnlyKeepEntry[]
  ): Promise<boolean> => {
    if (refuseOfflineShareMutation()) return false
    try {
      const res = await mutations.switchToInviteOnly(keep)
      return res !== null
    } catch {
      return false
    }
  }

  const handleUpdateAgentAccessPolicy = (next: typeof agentAccessPolicy) => {
    void mutations.updateAgentAccessPolicy(next).catch(() => {})
  }

  const handleLeaveDocument = () => {
    if (!documentId || refuseOfflineShareMutation()) return
    openLeaveDocumentConfirm({
      isInviteOnly: generalAccess === 'invite',
      onConfirm: async () => {
        const res = await leaveDocument({
          documentId,
          isInviteOnly: generalAccess === 'invite'
        })
        if (res.lostOpenAccess) {
          onClose()
          void router.push('/')
        }
      }
    })
  }

  const handlePendingRoleChange = async (
    inviteId: string,
    role: DocumentGrantRole
  ): Promise<boolean> => {
    const res = await invites.updatePendingEmailInviteRole(inviteId, role).catch(() => null)
    return res !== null
  }

  const handlePendingResend = async (inviteId: string): Promise<void> => {
    await invites.resendEmailInvite(inviteId).catch(() => {})
  }

  const handlePendingCancel = async (inviteId: string): Promise<boolean> => {
    const res = await invites.cancelEmailInvite(inviteId).catch(() => null)
    return res !== null
  }

  const copyLinkVariant = resolveShareCopyLinkVariant({
    copied: docLinkCopied,
    surface,
    visibleTab,
    isOpenDocument,
    generalAccess,
    canManageAccess
  })

  return {
    documentId,
    ownerId: metadata?.ownerId,
    title,
    description,
    shareUrl,
    profileId,
    isSignedIn,
    isAuthServiceAvailable,
    isOpenDocument,
    isOwner,
    generalAccess,
    canManageAccess,
    activeGrants,
    pendingInvites,
    ownerProfile,
    ownerName,
    peopleCount,
    collaboratorEmails,
    hasActiveSelfGrant,
    agentAccessPolicy,
    showTabs,
    visibleTab,
    setActiveTab,
    recentSwitchGroups,
    peopleQuery,
    mutations,
    invites,
    inviteLink,
    docLinkCopied,
    copyLinkVariant,
    grantBusy,
    pendingBusy,
    isLeaving,
    handleCopyEmails,
    handleCopyLink,
    handleNativeShare,
    handleSignIn,
    handleRemoveGrant,
    handleUpdateGrantRole,
    handleDesktopGrantRoleChange,
    handleGeneralAccessChange,
    handleConfirmSwitchToInviteOnly,
    handleUpdateAgentAccessPolicy,
    handleLeaveDocument,
    handlePendingRoleChange,
    handlePendingResend,
    handlePendingCancel
  }
}
