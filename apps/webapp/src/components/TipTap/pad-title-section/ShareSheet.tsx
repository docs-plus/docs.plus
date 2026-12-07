import { SheetFooter } from '@components/SheetFooter'
import { SheetLayout } from '@components/SheetLayout'
import * as toast from '@components/toast'
import { Avatar } from '@components/ui/Avatar'
import Button, { dangerGhostClassName } from '@components/ui/Button'
import { EmptyState } from '@components/ui/EmptyState'
import { ListGroupLabel } from '@components/ui/ListGroupLabel'
import { PanelTabBar } from '@components/ui/PanelTabBar'
import { TextLine } from '@components/ui/TextLine'
import useCopyToClipboard from '@hooks/useCopyToClipboard'
import { Icons } from '@icons'
import { padUrl } from '@services/padUrl'
import { selectIsSignedIn, useAuthStore, useSheetStore, useStore } from '@stores'
import { resolveDisplayName } from '@utils/avatarFace'
import { copyToClipboard } from '@utils/clipboard'
import { wipeSealedMirror } from '@utils/exitSealedDocument'
import {
  canManageDocumentAccess,
  type DocumentGeneralAccess,
  type DocumentGrantRole,
  formatAccessRoleLabel,
  isDocumentOwner,
  resolveEffectiveRole,
  resolveGeneralAccess
} from '@utils/isDocumentOwner'
import { openInlineSignInDialog } from '@utils/openInlineSignInDialog'
import { openLeaveDocumentConfirm } from '@utils/openLeaveDocumentConfirm'
import { leaveDocumentRealtimeChannels } from '@utils/supabase/subscribePrivateTopic'
import { plainTitle } from '@utils/titleWrite'
import { twMerge } from '@utils/twMerge'
import { useRouter } from 'next/router'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'

import { AddPeopleComposeView, AddPeopleTrigger } from './components/AddPeopleComposeView'
import { InviteLinkSheetTrigger, InviteLinkSheetView } from './components/InviteLinkSection'
import { OpenDocumentNotice } from './components/OpenDocumentNotice'
import { PendingInviteDetailView, PendingInviteSheetRow } from './components/PendingInviteRow'
import {
  openMakePublicConfirm,
  openRemoveAccessConfirm,
  SwitchToInviteOnlyFields
} from './components/shareConfirmDialogs'
import { SharePublishTab } from './components/SharePublishTab'
import { ShareSettingsView } from './components/ShareSettingsView'
import { useDocumentInvites } from './hooks/useDocumentInvites'
import {
  refuseOfflineShareMutation,
  useDocumentSharing,
  useDocumentSharingMutations
} from './hooks/useDocumentSharing'
import { PresentQrCodeDialog } from './PresentQrCode'
import type {
  DocumentSharingGrant,
  PendingEmailInvite,
  RecentEditorChoice,
  RecentVisitorChoice,
  ShareSheetView,
  ShareTab
} from './types'
import {
  buildSwitchInviteOnlyKeepList,
  COLLABORATOR_ROLE_OPTIONS,
  computeRecentSwitchGroups,
  DEFAULT_AGENT_ACCESS_POLICY,
  GENERAL_ACCESS_OPTIONS,
  getGeneralAccessOption,
  hasLinkFloorOverride
} from './utils/shareConfig'

const SHARE_TABS = [{ label: 'Share' }, { label: 'Publish' }] as const

function generalAccessIcon(access: DocumentGeneralAccess) {
  switch (access) {
    case 'invite':
      return Icons.lock
    case 'view':
      return Icons.eye
    case 'comment':
      return Icons.comment
    case 'edit':
      return Icons.pencil
  }
}

interface ShareSheetProps {
  initialTab?: ShareTab
}

/**
 * Mobile `'share'` BottomSheet with in-sheet drill-in subviews (zero nested floating dropdowns).
 * Owns Escape stepping via `escapeKey: false` in BottomSheet.tsx so Back/Esc unwinds one subview.
 */
export function ShareSheet({ initialTab = 'Share' }: ShareSheetProps) {
  const router = useRouter()
  const tabIdPrefix = useId()
  const closeSheet = useSheetStore((state) => state.closeSheet)
  const metadata = useStore((state) => state.settings.metadata)
  const isAuthServiceAvailable = useStore((state) => state.settings.isAuthServiceAvailable)
  const user = useAuthStore((state) => state.profile)
  const profileId = useAuthStore((state) => state.profile?.id ?? state.session?.id)
  const isSignedIn = useAuthStore(selectIsSignedIn)

  const [view, setView] = useState<ShareSheetView>({ kind: 'overview' })
  const [activeTab, setActiveTab] = useState<ShareTab>(initialTab)
  const [isQrPresentOpen, setQrPresentOpen] = useState(false)
  const [editorChoice, setEditorChoice] = useState<RecentEditorChoice>('edit')
  const [visitorChoice, setVisitorChoice] = useState<RecentVisitorChoice>('remove')
  const [inviteLinkCopied, setInviteLinkCopied] = useState(false)
  const inviteCopiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const { copy, copied } = useCopyToClipboard({ successMessage: 'Link copied!' })

  useEffect(() => {
    return () => {
      if (inviteCopiedTimerRef.current) clearTimeout(inviteCopiedTimerRef.current)
    }
  }, [])

  const documentId = metadata?.documentId
  const slug = metadata?.slug || ''
  const title = plainTitle(metadata?.title || '') || 'Untitled'
  const shareUrl = padUrl.link({ kind: 'document' })

  const sharingQuery = useDocumentSharing(documentId, isSignedIn)
  const mutations = useDocumentSharingMutations(documentId, slug)
  const invites = useDocumentInvites(documentId)

  const isOpenDocument = Boolean(documentId && !metadata?.ownerId)
  const isOwner = isDocumentOwner(metadata, profileId)
  const generalAccess = sharingQuery.data?.generalAccess ?? resolveGeneralAccess(metadata)
  const effectiveRole =
    sharingQuery.data?.effectiveRole ?? resolveEffectiveRole(metadata, profileId)
  const canManageAccess = !isOpenDocument && canManageDocumentAccess(effectiveRole)

  const activeGrants = useMemo<DocumentSharingGrant[]>(
    () => (sharingQuery.data?.grants ?? []).filter((g) => g.userId !== metadata?.ownerId),
    [sharingQuery.data?.grants, metadata?.ownerId]
  )

  const pendingInvites = useMemo<PendingEmailInvite[]>(
    () => (canManageAccess ? (sharingQuery.data?.pendingEmailInvites ?? []) : []),
    [canManageAccess, sharingQuery.data?.pendingEmailInvites]
  )

  const ownerProfile = useMemo(() => {
    if (!metadata?.ownerId) return null
    if (metadata.ownerProfile) return metadata.ownerProfile
    const ownerEditor = sharingQuery.data?.editors?.find((e) => e.isOwner)
    if (ownerEditor?.profile) return ownerEditor.profile
    if (isOwner && user) return user
    return null
  }, [metadata?.ownerId, metadata?.ownerProfile, sharingQuery.data?.editors, isOwner, user])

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
    sharingQuery.data?.agentAccessPolicy ??
    metadata?.agentAccessPolicy ??
    DEFAULT_AGENT_ACCESS_POLICY

  const showTabs = isOwner || generalAccess !== 'invite'
  const visibleTab: ShareTab = showTabs ? activeTab : 'Share'
  const hasWebShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function'

  const stepBack = useCallback(() => {
    setView((prev) => {
      if (prev.kind === 'switchInviteOnly') return { kind: 'generalAccess' }
      return { kind: 'overview' }
    })
  }, [])

  // Step through drill-in views on Escape before closing the sheet (escapeKey: false on BottomSheet).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (useStore.getState().globalDialog.isOpen || isQrPresentOpen) return
      event.preventDefault()
      event.stopPropagation()
      if (view.kind === 'overview') {
        closeSheet()
      } else {
        stepBack()
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [view.kind, isQrPresentOpen, closeSheet, stepBack])

  const backButton = (
    <Button
      variant="ghost"
      size="sm"
      shape="square"
      aria-label="Back"
      onClick={stepBack}
      className="text-base-content/70 hover:text-base-content min-h-11 min-w-11"
      startIcon={Icons.back}
    />
  )

  const handleCopyEmails = async () => {
    if (collaboratorEmails.length === 0) return
    const ok = await copyToClipboard(collaboratorEmails.join(', '))
    if (ok) toast.Success('Emails copied')
    else toast.Error('Couldn’t copy emails')
  }

  const handleNativeShare = () => {
    navigator.share({ title, text: metadata?.description, url: shareUrl }).catch(() => {})
  }

  const handleLeaveDocument = () => {
    if (refuseOfflineShareMutation()) return
    openLeaveDocumentConfirm({
      isInviteOnly: generalAccess === 'invite',
      onConfirm: async () => {
        const res = await mutations.leaveDocument()
        if (res !== null && generalAccess === 'invite') {
          await Promise.all([
            wipeSealedMirror(documentId, null),
            leaveDocumentRealtimeChannels(documentId).catch(() => {})
          ])
          closeSheet()
          void router.push('/')
        }
      }
    })
  }

  const handlePickGeneralAccess = (next: DocumentGeneralAccess) => {
    if (next === generalAccess) {
      setView({ kind: 'overview' })
      return
    }
    if (refuseOfflineShareMutation()) return

    if (next === 'invite') {
      setEditorChoice('edit')
      setVisitorChoice('remove')
      setView({ kind: 'switchInviteOnly' })
      return
    }

    if (generalAccess === 'invite') {
      openMakePublicConfirm({
        target: next,
        onConfirm: async () => {
          const res = await mutations.updateGeneralAccess(next)
          if (res !== null) setView({ kind: 'overview' })
        }
      })
      return
    }

    void mutations.updateGeneralAccess(next).then((res) => {
      if (res !== null) setView({ kind: 'overview' })
    })
  }

  const groups = useMemo(
    () => computeRecentSwitchGroups(sharingQuery.data, metadata?.ownerId),
    [sharingQuery.data, metadata?.ownerId]
  )

  const handleConfirmSwitchInviteOnly = async () => {
    if (refuseOfflineShareMutation()) return
    const keep = buildSwitchInviteOnlyKeepList(groups, editorChoice, visitorChoice)
    try {
      const res = await mutations.switchToInviteOnly(keep)
      if (res !== null) setView({ kind: 'overview' })
    } catch {
      // Mutation error toast already handled.
    }
  }

  const handleCopyInviteLink = async () => {
    const ok = await invites.copyOrCreateInviteLink({
      generalAccess,
      inviteLinks: sharingQuery.data?.inviteLinks
    })
    if (ok) {
      setInviteLinkCopied(true)
      if (inviteCopiedTimerRef.current) clearTimeout(inviteCopiedTimerRef.current)
      inviteCopiedTimerRef.current = setTimeout(() => setInviteLinkCopied(false), 2000)
    }
  }

  const qrDialogHost =
    generalAccess !== 'invite' ? (
      <PresentQrCodeDialog
        open={isQrPresentOpen}
        onOpenChange={setQrPresentOpen}
        value={shareUrl}
        title={title}
      />
    ) : null

  if (view.kind === 'addPeople') {
    return (
      <AddPeopleComposeView
        variant="sheet"
        leading={backButton}
        onCancel={() => setView({ kind: 'overview' })}
        onClose={closeSheet}
        onSend={invites.sendEmailInvites}
        isSending={invites.isSendingEmailInvites}
      />
    )
  }

  if (view.kind === 'inviteLink') {
    return (
      <InviteLinkSheetView
        generalAccess={generalAccess}
        inviteLinks={sharingQuery.data?.inviteLinks}
        invites={invites}
        leading={backButton}
        onClose={closeSheet}
      />
    )
  }

  if (view.kind === 'pendingDetail') {
    const pendingInvite = pendingInvites.find((item) => item.id === view.inviteId)
    return (
      <PendingInviteDetailView
        invite={pendingInvite}
        leading={backButton}
        onClose={closeSheet}
        isUpdatingRole={invites.isUpdatingPendingInviteRole}
        isResending={invites.isResendingEmailInvite}
        isCancelling={invites.isCancellingEmailInvite}
        onRoleChange={async (role) => {
          if (!pendingInvite) return
          const res = await invites
            .updatePendingEmailInviteRole(pendingInvite.id, role)
            .catch(() => null)
          if (res !== null) setView({ kind: 'overview' })
        }}
        onResend={async () => {
          if (!pendingInvite) return
          await invites.resendEmailInvite(pendingInvite.id).catch(() => {})
        }}
        onCancel={async () => {
          if (!pendingInvite) return
          const res = await invites.cancelEmailInvite(pendingInvite.id).catch(() => null)
          if (res !== null) setView({ kind: 'overview' })
        }}
      />
    )
  }

  if (view.kind === 'sharingSettings') {
    return (
      <SheetLayout
        title="Sharing settings"
        leading={backButton}
        onClose={closeSheet}
        fillHeight
        body="stack">
        <ShareSettingsView
          policy={agentAccessPolicy}
          disabled={mutations.isUpdatingAgentPolicy}
          onChange={(next) => {
            void mutations.updateAgentAccessPolicy(next)
          }}
        />
      </SheetLayout>
    )
  }

  if (view.kind === 'switchInviteOnly') {
    return (
      <SheetLayout
        title="Switch to Invite only?"
        leading={backButton}
        onClose={closeSheet}
        fillHeight
        body="stack"
        footer={
          <SheetFooter>
            <Button
              variant="primary"
              loading={mutations.isSwitchingToInviteOnly}
              onClick={() => void handleConfirmSwitchInviteOnly()}
              className="min-h-12 w-full text-base font-semibold">
              Switch to Invite only
            </Button>
          </SheetFooter>
        }>
        <p className="text-base-content/70 text-sm">
          People without direct access will lose access to this document.
        </p>
        <SwitchToInviteOnlyFields
          groups={groups}
          editorChoice={editorChoice}
          visitorChoice={visitorChoice}
          onEditorChoiceChange={setEditorChoice}
          onVisitorChoiceChange={setVisitorChoice}
          variant="sheet"
          disabled={mutations.isSwitchingToInviteOnly}
        />
      </SheetLayout>
    )
  }

  if (view.kind === 'generalAccess') {
    return (
      <SheetLayout
        title="General access"
        leading={backButton}
        onClose={closeSheet}
        fillHeight
        body="stack">
        <div role="radiogroup" aria-label="General access" className="flex flex-col gap-1.5">
          {GENERAL_ACCESS_OPTIONS.map((option) => {
            const selected = option.value === generalAccess
            const OptionIcon = generalAccessIcon(option.value)
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={mutations.isUpdatingGeneralAccess}
                onClick={() => handlePickGeneralAccess(option.value)}
                className={twMerge(
                  'rounded-field flex min-h-11 w-full items-start justify-between gap-3 border px-3 py-2.5 text-left transition-colors',
                  'focus-visible:ring-primary focus-visible:ring-2 focus-visible:outline-none',
                  selected
                    ? 'border-primary/40 bg-primary/10 text-[var(--primary-ink)]'
                    : 'border-base-300 bg-base-100 text-base-content hover:bg-base-200'
                )}>
                <OptionIcon size={18} className="mt-0.5 shrink-0 opacity-70" aria-hidden />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="text-sm font-medium">{option.label}</span>
                  <span className="text-meta text-base-content/60 font-normal">
                    {option.helper}
                  </span>
                </span>
                {selected ? (
                  <Icons.check size={16} className="text-primary mt-0.5 shrink-0" aria-hidden />
                ) : null}
              </button>
            )
          })}
        </div>
      </SheetLayout>
    )
  }

  if (view.kind === 'personAccess') {
    const grant = activeGrants.find((g) => g.userId === view.userId)
    if (!grant) {
      return (
        <SheetLayout title="Access level" leading={backButton} onClose={closeSheet} fillHeight>
          <div className="p-4">
            <p className="text-base-content/60 text-sm">This person no longer has direct access.</p>
          </div>
        </SheetLayout>
      )
    }

    const personName = resolveDisplayName(grant.profile) ?? grant.email ?? 'Unknown'
    return (
      <SheetLayout
        title={personName}
        leading={backButton}
        onClose={closeSheet}
        fillHeight
        body="stack">
        {grant.email && grant.email !== personName ? (
          <p className="text-meta text-base-content/60">{grant.email}</p>
        ) : null}

        <div
          role="radiogroup"
          aria-label={`Access level for ${personName}`}
          className="flex flex-col gap-1.5">
          {COLLABORATOR_ROLE_OPTIONS.map((option) => {
            const selected = option.value === grant.role
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={mutations.isUpdatingGrant || mutations.isRemovingGrant}
                onClick={() => {
                  if (selected) {
                    setView({ kind: 'overview' })
                    return
                  }
                  void mutations
                    .updateGrantRole(grant.userId, option.value as DocumentGrantRole)
                    .then((res) => {
                      if (res !== null) setView({ kind: 'overview' })
                    })
                }}
                className={twMerge(
                  'rounded-field flex min-h-11 w-full items-center justify-between gap-2 border px-3 py-2 text-left text-sm transition-colors',
                  'focus-visible:ring-primary focus-visible:ring-2 focus-visible:outline-none',
                  selected
                    ? 'border-primary/40 bg-primary/10 font-medium text-[var(--primary-ink)]'
                    : 'border-base-300 bg-base-100 text-base-content hover:bg-base-200'
                )}>
                <span>{option.label}</span>
                {selected ? (
                  <Icons.check size={16} className="text-primary shrink-0" aria-hidden />
                ) : null}
              </button>
            )
          })}
        </div>

        <div className="border-base-300 border-t pt-3">
          <Button
            variant="ghost"
            className={twMerge(dangerGhostClassName, 'min-h-11 w-full justify-start')}
            disabled={mutations.isRemovingGrant}
            onClick={() => {
              if (refuseOfflineShareMutation()) return
              openRemoveAccessConfirm({
                personName,
                generalAccess,
                onConfirm: async () => {
                  const res = await mutations.removeGrant(grant.userId)
                  if (res !== null) setView({ kind: 'overview' })
                }
              })
            }}>
            Remove access…
          </Button>
        </div>
      </SheetLayout>
    )
  }

  const hasInlinePrimaryCta = visibleTab === 'Share' && isOpenDocument
  const useInviteLinkPrimaryCta = generalAccess === 'invite' && canManageAccess
  const copyLinkVariant = copied
    ? 'success'
    : hasInlinePrimaryCta || generalAccess === 'invite'
      ? 'cancel'
      : 'primary'
  const AccessGlyph = generalAccessIcon(generalAccess)
  const accessOption = getGeneralAccessOption(generalAccess)

  return (
    <>
      <SheetLayout
        title={`Share “${title}”`}
        onClose={closeSheet}
        fillHeight
        headerActions={
          isOwner && !isOpenDocument ? (
            <Button
              variant="ghost"
              size="sm"
              shape="square"
              aria-label="Sharing settings"
              onClick={() => setView({ kind: 'sharingSettings' })}
              className="text-base-content/70 hover:text-base-content min-h-11 min-w-11"
              startIcon={Icons.settings}
            />
          ) : undefined
        }
        footer={
          <SheetFooter className="flex flex-col gap-2">
            {generalAccess === 'invite' && !useInviteLinkPrimaryCta ? (
              <p className="text-meta text-base-content/60">
                Only people with access can open this link.
              </p>
            ) : null}
            <div className="flex items-center gap-2">
              {useInviteLinkPrimaryCta ? (
                <Button
                  variant={inviteLinkCopied ? 'success' : 'primary'}
                  startIcon={inviteLinkCopied ? Icons.check : Icons.link}
                  loading={invites.isCreatingInviteLink}
                  onClick={() => void handleCopyInviteLink()}
                  className="min-h-12 flex-1 text-base font-semibold">
                  {inviteLinkCopied ? 'Copied' : 'Copy invite link'}
                </Button>
              ) : (
                <Button
                  variant={copyLinkVariant}
                  startIcon={copied ? Icons.check : Icons.copy}
                  onClick={() => copy(shareUrl)}
                  className="min-h-12 flex-1 text-base font-semibold">
                  {copied ? 'Copied' : 'Copy link'}
                </Button>
              )}
              {hasWebShare && generalAccess !== 'invite' ? (
                <Button
                  variant="cancel"
                  startIcon={Icons.shareNative}
                  onClick={handleNativeShare}
                  className="min-h-12 text-base font-semibold">
                  Share
                </Button>
              ) : null}
              <span role="status" className="sr-only">
                {copied || inviteLinkCopied ? 'Link copied' : ''}
              </span>
            </div>
          </SheetFooter>
        }>
        {showTabs ? (
          <PanelTabBar
            tabs={SHARE_TABS}
            activeTab={visibleTab}
            onSelect={setActiveTab}
            touchTarget
            idPrefix={tabIdPrefix}
            panelId={`${tabIdPrefix}-panel`}
          />
        ) : null}

        <div
          id={`${tabIdPrefix}-panel`}
          role={showTabs ? 'tabpanel' : undefined}
          className="flex flex-col gap-4 px-4 py-3">
          {visibleTab === 'Publish' ? (
            <SharePublishTab
              generalAccess={generalAccess}
              shareUrl={shareUrl}
              title={title}
              description={metadata?.description}
              isOwner={isOwner}
              variant="sheet"
              onPresentQr={() => setQrPresentOpen(true)}
              onChangeGeneralAccess={() =>
                isOwner ? setView({ kind: 'generalAccess' }) : setActiveTab('Share')
              }
            />
          ) : (
            <>
              {isOpenDocument && documentId ? (
                <OpenDocumentNotice
                  documentId={documentId}
                  title={title}
                  onBeforeSignIn={closeSheet}
                />
              ) : null}

              {canManageAccess ? (
                <AddPeopleTrigger variant="sheet" onOpen={() => setView({ kind: 'addPeople' })} />
              ) : null}

              {!isOpenDocument ? (
                <section className="flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <ListGroupLabel as="h3" className="tabular-nums">
                      People with access · {peopleCount}
                    </ListGroupLabel>
                    {isOwner && collaboratorEmails.length > 0 ? (
                      <Button variant="quiet" onClick={() => void handleCopyEmails()}>
                        Copy emails
                      </Button>
                    ) : null}
                  </div>

                  {isSignedIn && sharingQuery.isLoading ? (
                    <div className="flex flex-col gap-2" aria-hidden>
                      {Array.from({ length: 2 }, (_, idx) => (
                        <div key={idx} className="flex min-h-11 items-center gap-2.5 py-1">
                          <div className="skeleton size-8 shrink-0 rounded-full" />
                          <div className="min-w-0 flex-1">
                            <TextLine bone="h-3.5 w-1/2" />
                            <TextLine bone="h-3 w-1/3" />
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : isSignedIn && sharingQuery.isError ? (
                    <EmptyState
                      layout="inline"
                      tone="error"
                      title="Couldn’t load people."
                      onRetry={() => void sharingQuery.refetch()}
                      retrying={sharingQuery.isFetching}
                    />
                  ) : (
                    <ul role="list" className="flex flex-col gap-1">
                      {metadata?.ownerId ? (
                        <li className="flex min-h-11 items-center justify-between gap-2.5 py-1">
                          <div className="flex min-w-0 flex-1 items-center gap-2.5">
                            <Avatar
                              size="sm"
                              clickable={false}
                              face={ownerProfile}
                              alt={ownerName}
                              className="shrink-0"
                            />
                            <span className="flex min-w-0 items-center gap-1 text-sm">
                              <span className="text-base-content truncate font-medium">
                                <bdi>{ownerName}</bdi>
                              </span>
                              {isOwner ? (
                                <span className="text-base-content/60 shrink-0">(you)</span>
                              ) : null}
                            </span>
                          </div>
                          <span className="badge badge-sm badge-soft shrink-0">Owner</span>
                        </li>
                      ) : null}

                      {activeGrants.map((grant) => {
                        const isSelf = Boolean(profileId && grant.userId === profileId)
                        const personName =
                          resolveDisplayName(grant.profile) ?? grant.email ?? 'Unknown'
                        const showFloor = hasLinkFloorOverride(grant.role, grant.effectiveRole)
                        const interactive = canManageAccess && !isSelf

                        const rowBody = (
                          <>
                            <div className="flex min-w-0 flex-1 items-center gap-2.5">
                              <Avatar
                                size="sm"
                                clickable={false}
                                face={grant.profile}
                                alt={personName}
                                className="shrink-0"
                              />
                              <span className="flex min-w-0 flex-1 flex-col text-left">
                                <span className="flex min-w-0 items-center gap-1 text-sm">
                                  <span className="text-base-content truncate font-medium">
                                    <bdi>{personName}</bdi>
                                  </span>
                                  {isSelf ? (
                                    <span className="text-base-content/60 shrink-0">(you)</span>
                                  ) : null}
                                </span>
                                {grant.email && grant.email !== personName ? (
                                  <span className="text-meta text-base-content/60 truncate">
                                    {grant.email}
                                  </span>
                                ) : null}
                                {showFloor ? (
                                  <span className="text-meta text-base-content/60 truncate">
                                    Currently {formatAccessRoleLabel(grant.effectiveRole)} (from
                                    General access)
                                  </span>
                                ) : null}
                              </span>
                            </div>
                            <span className="text-meta text-base-content/70 flex shrink-0 items-center gap-1">
                              <span>{formatAccessRoleLabel(grant.role)}</span>
                              {interactive ? (
                                <Icons.chevronRight
                                  size={16}
                                  className="text-base-content/50"
                                  aria-hidden
                                />
                              ) : null}
                            </span>
                          </>
                        )

                        return (
                          <li key={grant.userId}>
                            {interactive ? (
                              <button
                                type="button"
                                onClick={() =>
                                  setView({ kind: 'personAccess', userId: grant.userId })
                                }
                                className="rounded-field hover:bg-base-200 focus-visible:ring-primary flex min-h-11 w-full items-center justify-between gap-2.5 px-2 py-1.5 transition-colors focus-visible:ring-2 focus-visible:outline-none">
                                {rowBody}
                              </button>
                            ) : (
                              <div className="flex min-h-11 items-center justify-between gap-2.5 px-2 py-1.5">
                                {rowBody}
                              </div>
                            )}
                          </li>
                        )
                      })}

                      {canManageAccess
                        ? pendingInvites.map((invite) => (
                            <PendingInviteSheetRow
                              key={invite.id}
                              invite={invite}
                              onSelect={() =>
                                setView({ kind: 'pendingDetail', inviteId: invite.id })
                              }
                            />
                          ))
                        : null}
                    </ul>
                  )}

                  {!isSignedIn && isAuthServiceAvailable ? (
                    <div className="flex min-h-11 items-center justify-between gap-2 pt-1">
                      <p className="text-meta text-base-content/60">
                        Sign in to see everyone with access.
                      </p>
                      <Button
                        variant="quiet"
                        onClick={() => {
                          closeSheet()
                          openInlineSignInDialog()
                        }}
                        className="shrink-0">
                        Sign in
                      </Button>
                    </div>
                  ) : null}
                </section>
              ) : null}

              {canManageAccess ? (
                <InviteLinkSheetTrigger
                  generalAccess={generalAccess}
                  inviteLinks={sharingQuery.data?.inviteLinks}
                  onOpen={() => setView({ kind: 'inviteLink' })}
                />
              ) : null}

              {!isOpenDocument ? (
                <section className="border-base-300 flex flex-col gap-2 border-t pt-3">
                  <ListGroupLabel as="h3">General access</ListGroupLabel>
                  {isOwner ? (
                    <button
                      type="button"
                      onClick={() => setView({ kind: 'generalAccess' })}
                      className="rounded-field border-base-300 hover:bg-base-200 focus-visible:ring-primary flex min-h-11 w-full items-center justify-between gap-3 border px-3 py-2.5 text-left transition-colors focus-visible:ring-2 focus-visible:outline-none">
                      <span className="flex min-w-0 flex-1 items-center gap-2.5">
                        <AccessGlyph
                          size={18}
                          className="text-base-content/70 shrink-0"
                          aria-hidden="true"
                        />
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="text-base-content text-sm font-medium">
                            {accessOption.label}
                          </span>
                          <span className="text-meta text-base-content/60">
                            {accessOption.helper}
                          </span>
                        </span>
                      </span>
                      <Icons.chevronRight
                        size={16}
                        className="text-base-content/50 shrink-0"
                        aria-hidden
                      />
                    </button>
                  ) : (
                    <div className="flex min-h-11 items-start gap-2.5 py-1">
                      <AccessGlyph
                        size={18}
                        className="text-base-content/70 mt-0.5 shrink-0"
                        aria-hidden="true"
                      />
                      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <p className="text-base-content text-sm font-medium">
                          {accessOption.label}
                        </p>
                        <p className="text-meta text-base-content/60">
                          Only <bdi>{ownerName}</bdi> can change this.
                        </p>
                      </div>
                    </div>
                  )}
                </section>
              ) : null}

              {hasActiveSelfGrant ? (
                <div className="border-base-300 border-t pt-2">
                  <Button
                    variant="ghost"
                    className={twMerge(dangerGhostClassName, 'min-h-11 w-full justify-start')}
                    onClick={handleLeaveDocument}>
                    Leave document
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </div>
      </SheetLayout>
      {qrDialogHost}
    </>
  )
}

export default ShareSheet
