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
  isDocumentOwner,
  resolveEffectiveRole,
  resolveGeneralAccess,
  selectCallerUserId
} from '@utils/documentAccessPolicy'
import type { DocumentAgentAccessPolicy } from '@utils/fetchDocument'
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
  PendingInviteAction,
  RecentEditorChoice,
  RecentVisitorChoice,
  SendEmailInvitesInput,
  ShareAccessState,
  ShareDocumentState,
  ShareInviteLinkState,
  SharePeopleState,
  ShareSurfaceState,
  ShareSurfaceVariant,
  ShareTab
} from '../types'
import {
  buildSwitchInviteOnlyKeepList,
  canUseWebShare,
  computeRecentSwitchGroups,
  DEFAULT_AGENT_ACCESS_POLICY,
  DEFAULT_INVITE_LINK_EXPIRY_DAYS,
  findInviteLinkByRole,
  getAllowedInviteLinkRoles,
  inferInviteLinkExpiryDays,
  pickPrimaryInviteLink,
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

async function runBoolean(promise: Promise<unknown>): Promise<boolean> {
  try {
    return (await promise) !== null
  } catch {
    return false
  }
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
}): ShareSurfaceState {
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
  const { leaveDocument: leaveGrant } = useLeaveDocumentGrant(profileId)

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

  const pendingAction: PendingInviteAction = invites.isCancellingEmailInvite
    ? 'cancel'
    : invites.isResendingEmailInvite
      ? 'resend'
      : invites.isUpdatingPendingInviteRole
        ? 'role'
        : null

  const grantBusy = mutations.isUpdatingGrant || mutations.isRemovingGrant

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
    copy: async () => {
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
    },
    selectRole: (nextRole) => {
      if (nextRole === activeInviteRole) return
      setSelectedInviteRole(nextRole)
      if (primaryInviteLink && !findInviteLinkByRole(inviteLinks, generalAccess, nextRole)) {
        void invites
          .createInviteLink({ role: nextRole, expiryDays: activeInviteExpiry })
          .catch(() => {})
      }
    },
    selectExpiry: (days) => {
      setDraftInviteExpiry(days)
      if (activeInviteLink && activeInviteRole) {
        void invites.updateInviteLinkExpiry(activeInviteRole, days).catch(() => {})
      }
    },
    reset: () => {
      if (!activeInviteLink || !activeInviteRole) return
      void invites.resetInviteLink(activeInviteRole, activeInviteExpiry).catch(() => {})
    }
  }

  const copyLinkVariant = resolveShareCopyLinkVariant({
    copied: docLinkCopied,
    surface,
    visibleTab,
    isOpenDocument,
    generalAccess,
    canManageAccess
  })

  const document: ShareDocumentState = {
    id: documentId,
    title,
    shareUrl,
    isOpenDocument,
    showTabs,
    visibleTab,
    setActiveTab,
    linkCopied: docLinkCopied,
    copyLinkVariant,
    canNativeShare: canUseWebShare(),
    copyLink: () => {
      void copyDocLink(shareUrl)
    },
    nativeShare: () => {
      triggerNativeShare({ title, text: description, url: shareUrl })
    },
    signIn: () => {
      onClose()
      openInlineSignInDialog()
    }
  }

  const people: SharePeopleState = {
    isSignedIn,
    isAuthServiceAvailable,
    isLoading: peopleQuery.isLoading,
    isError: peopleQuery.isError,
    isFetching: peopleQuery.isFetching,
    retry: () => {
      void peopleQuery.refetch()
    },
    viewerId: profileId,
    ownerId: metadata?.ownerId,
    ownerProfile,
    ownerName,
    count: peopleCount,
    grants: activeGrants,
    pendingInvites,
    hasCollaboratorEmails: collaboratorEmails.length > 0,
    hasActiveSelfGrant,
    grantBusy,
    pendingAction,
    isSendingInvites: invites.isSendingEmailInvites,
    copyEmails: () => {
      if (collaboratorEmails.length === 0) return
      void copyToClipboard(collaboratorEmails.join(', ')).then((ok) => {
        if (ok) toast.Success('Emails copied')
        else toast.Error('Couldn’t copy emails')
      })
    },
    leaveDocument: () => {
      if (!documentId || refuseOfflineShareMutation()) return
      openLeaveDocumentConfirm({
        isInviteOnly: generalAccess === 'invite',
        onConfirm: async () => {
          const res = await leaveGrant({
            documentId,
            isInviteOnly: generalAccess === 'invite'
          })
          if (res.lostOpenAccess) {
            onClose()
            void router.push('/')
          }
        }
      })
    },
    sendInvites: (input: SendEmailInvitesInput) => runBoolean(invites.sendEmailInvites(input)),
    updateGrantRole: (grant, nextRole) => {
      if (nextRole === grant.role) return Promise.resolve(true)
      return runBoolean(mutations.updateGrantRole(grant.userId, nextRole))
    },
    removeGrant: (grant, onRemoved) => {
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
    },
    updatePendingRole: (inviteId, role) =>
      runBoolean(invites.updatePendingEmailInviteRole(inviteId, role)),
    resendPending: async (inviteId) => {
      await invites.resendEmailInvite(inviteId).catch(() => {})
    },
    cancelPending: (inviteId) => runBoolean(invites.cancelEmailInvite(inviteId))
  }

  const access: ShareAccessState = {
    general: generalAccess,
    isOwner,
    canManage: canManageAccess,
    isUpdatingGeneral: mutations.isUpdatingGeneralAccess || mutations.isSwitchingToInviteOnly,
    isSwitchingToInviteOnly: mutations.isSwitchingToInviteOnly,
    recentSwitchGroups,
    changeGeneral: (next, callbacks) => {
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
    },
    confirmSwitchToInviteOnly: (
      editorChoice: RecentEditorChoice,
      visitorChoice: RecentVisitorChoice
    ) => {
      const keep = buildSwitchInviteOnlyKeepList(recentSwitchGroups, editorChoice, visitorChoice)
      return runBoolean(mutations.switchToInviteOnly(keep))
    },
    agentPolicy: agentAccessPolicy,
    isUpdatingAgentPolicy: mutations.isUpdatingAgentPolicy,
    updateAgentPolicy: (next: DocumentAgentAccessPolicy) => {
      void mutations.updateAgentAccessPolicy(next).catch(() => {})
    }
  }

  return {
    document,
    people,
    access,
    inviteLink
  }
}
