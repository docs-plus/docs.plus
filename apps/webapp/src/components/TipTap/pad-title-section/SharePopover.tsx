import { PanelSurfaceShell } from '@components/PanelSurfaceShell'
import * as toast from '@components/toast'
import { Avatar } from '@components/ui/Avatar'
import Button, { dangerGhostClassName } from '@components/ui/Button'
import { EmptyState } from '@components/ui/EmptyState'
import { ListGroupLabel } from '@components/ui/ListGroupLabel'
import { PanelTabBar } from '@components/ui/PanelTabBar'
import Select, { type SelectOption } from '@components/ui/Select'
import { TextLine } from '@components/ui/TextLine'
import useCopyToClipboard from '@hooks/useCopyToClipboard'
import { Icons } from '@icons'
import { padUrl } from '@services/padUrl'
import { selectIsSignedIn, useAuthStore, useStore } from '@stores'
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
import { useRouter } from 'next/router'
import { useId, useMemo, useState } from 'react'

import { AddPeopleComposeView, AddPeopleTrigger } from './components/AddPeopleComposeView'
import { InviteLinkSection } from './components/InviteLinkSection'
import { OpenDocumentNotice } from './components/OpenDocumentNotice'
import { PendingInviteDesktopRow } from './components/PendingInviteRow'
import {
  openMakePublicConfirm,
  openRemoveAccessConfirm,
  openSwitchToInviteOnlyDialog
} from './components/shareConfirmDialogs'
import { SharePublishTab } from './components/SharePublishTab'
import { ShareSettingsView } from './components/ShareSettingsView'
import { useDocumentInvites } from './hooks/useDocumentInvites'
import {
  refuseOfflineShareMutation,
  useDocumentSharing,
  useDocumentSharingMutations
} from './hooks/useDocumentSharing'
import type { DocumentSharingGrant, PendingEmailInvite, SharePopoverView, ShareTab } from './types'
import {
  COLLABORATOR_ROLE_OPTIONS,
  computeRecentSwitchGroups,
  DEFAULT_AGENT_ACCESS_POLICY,
  formatShortExpiryDate,
  GENERAL_ACCESS_OPTIONS,
  getGeneralAccessOption,
  hasLinkFloorOverride,
  REMOVE_ACCESS_OPTION_VALUE
} from './utils/shareConfig'

const SHARE_TABS = [{ label: 'Share' }, { label: 'Publish' }] as const

const ROLE_SELECT_OPTIONS: SelectOption[] = [
  ...COLLABORATOR_ROLE_OPTIONS.map((opt) => ({ value: opt.value, label: opt.label })),
  {
    value: REMOVE_ACCESS_OPTION_VALUE,
    label: 'Remove access…',
    dividerBefore: true,
    danger: true
  }
]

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

interface SharePopoverProps {
  onClose: () => void
  onPresentQr: () => void
  initialTab?: ShareTab
}

/** Desktop L1 Share popover (`w-[28rem]`): Share | Publish tabs + Owner Sharing settings. */
export function SharePopover({ onClose, onPresentQr, initialTab = 'Share' }: SharePopoverProps) {
  const router = useRouter()
  const tabIdPrefix = useId()
  const metadata = useStore((state) => state.settings.metadata)
  const isAuthServiceAvailable = useStore((state) => state.settings.isAuthServiceAvailable)
  const user = useAuthStore((state) => state.profile)
  const profileId = useAuthStore((state) => state.profile?.id ?? state.session?.id)
  const isSignedIn = useAuthStore(selectIsSignedIn)

  const [view, setView] = useState<SharePopoverView>('overview')
  const [activeTab, setActiveTab] = useState<ShareTab>(initialTab)
  const { copy, copied } = useCopyToClipboard({ successMessage: 'Link copied!' })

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

  const handleCopyEmails = async () => {
    if (collaboratorEmails.length === 0) return
    const ok = await copyToClipboard(collaboratorEmails.join(', '))
    if (ok) toast.Success('Emails copied')
    else toast.Error('Couldn’t copy emails')
  }

  const handleRoleChange = (grant: DocumentSharingGrant, nextValue: string) => {
    if (nextValue === grant.role) return
    if (refuseOfflineShareMutation()) return

    if (nextValue === REMOVE_ACCESS_OPTION_VALUE) {
      const name = resolveDisplayName(grant.profile) ?? grant.email ?? 'this person'
      openRemoveAccessConfirm({
        personName: name,
        generalAccess,
        onConfirm: () => mutations.removeGrant(grant.userId)
      })
      return
    }

    void mutations.updateGrantRole(grant.userId, nextValue as DocumentGrantRole)
  }

  const handleGeneralAccessChange = (nextValue: string) => {
    const next = nextValue as DocumentGeneralAccess
    if (next === generalAccess) return
    if (refuseOfflineShareMutation()) return

    if (next === 'invite') {
      const groups = computeRecentSwitchGroups(sharingQuery.data, metadata?.ownerId)
      openSwitchToInviteOnlyDialog({
        groups,
        onConfirm: (keep) => mutations.switchToInviteOnly(keep)
      })
      return
    }

    if (generalAccess === 'invite') {
      openMakePublicConfirm({
        target: next,
        onConfirm: () => mutations.updateGeneralAccess(next)
      })
      return
    }

    void mutations.updateGeneralAccess(next)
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
          onClose()
          void router.push('/')
        }
      }
    })
  }

  const handleSignIn = () => {
    onClose()
    openInlineSignInDialog()
  }

  const handlePresentQr = () => {
    onClose()
    onPresentQr()
  }

  const showOwnerSettingsButton = view === 'overview' && isOwner && !isOpenDocument
  const headerTitle = view === 'sharingSettings' ? 'Sharing settings' : `Share “${title}”`

  const backToShareButton = (
    <Button
      variant="ghost"
      size="sm"
      shape="square"
      aria-label="Back to Share"
      onClick={() => setView('overview')}
      className="text-base-content/70 hover:text-base-content"
      startIcon={Icons.back}
    />
  )

  if (view === 'compose') {
    return (
      <AddPeopleComposeView
        variant="popover"
        leading={backToShareButton}
        onCancel={() => setView('overview')}
        onClose={onClose}
        onSend={invites.sendEmailInvites}
        isSending={invites.isSendingEmailInvites}
      />
    )
  }

  // Direction C P4: max ONE `btn-primary` per view. When OpenDocumentNotice holds `btn-primary`
  // or the doc is Invite only (where InviteLinkSection holds `btn-primary`), Copy link steps down.
  const hasInlinePrimaryCta = view === 'overview' && visibleTab === 'Share' && isOpenDocument
  const copyLinkVariant = copied
    ? 'success'
    : hasInlinePrimaryCta || generalAccess === 'invite'
      ? 'cancel'
      : 'primary'

  const pendingBusy =
    invites.isUpdatingPendingInviteRole ||
    invites.isResendingEmailInvite ||
    invites.isCancellingEmailInvite

  const AccessGlyph = generalAccessIcon(generalAccess)
  const accessOption = getGeneralAccessOption(generalAccess)

  const footer =
    view === 'overview' ? (
      <div className="flex flex-col gap-2 px-4 py-3">
        {generalAccess === 'invite' ? (
          <p className="text-meta text-base-content/60">
            Only people with access can open this link.
          </p>
        ) : null}
        <div className="flex items-center justify-between gap-2">
          <div>
            {hasActiveSelfGrant ? (
              <Button
                variant="ghost"
                size="sm"
                className={dangerGhostClassName}
                onClick={handleLeaveDocument}>
                Leave document
              </Button>
            ) : null}
          </div>
          <Button
            variant={copyLinkVariant}
            size="sm"
            startIcon={copied ? Icons.check : Icons.copy}
            onClick={() => copy(shareUrl)}>
            {copied ? 'Copied' : 'Copy link'}
          </Button>
          <span role="status" className="sr-only">
            {copied ? 'Link copied' : ''}
          </span>
        </div>
      </div>
    ) : null

  return (
    <PanelSurfaceShell
      variant="popover"
      title={headerTitle}
      onClose={onClose}
      leading={view === 'sharingSettings' ? backToShareButton : undefined}
      headerActions={
        showOwnerSettingsButton ? (
          <Button
            variant="ghost"
            size="sm"
            shape="square"
            aria-label="Sharing settings"
            tooltip="Sharing settings"
            tooltipPlacement="bottom"
            onClick={() => setView('sharingSettings')}
            className="text-base-content/70 hover:text-base-content"
            startIcon={Icons.settings}
          />
        ) : undefined
      }
      footer={footer}
      className="max-h-[inherit]">
      {view === 'sharingSettings' ? (
        <div className="min-h-0 overflow-y-auto p-4">
          <ShareSettingsView
            policy={agentAccessPolicy}
            disabled={mutations.isUpdatingAgentPolicy}
            onChange={(next) => {
              void mutations.updateAgentAccessPolicy(next)
            }}
          />
        </div>
      ) : (
        <>
          {showTabs ? (
            <PanelTabBar
              tabs={SHARE_TABS}
              activeTab={visibleTab}
              onSelect={setActiveTab}
              idPrefix={tabIdPrefix}
              panelId={`${tabIdPrefix}-panel`}
            />
          ) : null}

          <div
            id={`${tabIdPrefix}-panel`}
            role={showTabs ? 'tabpanel' : undefined}
            className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
            {visibleTab === 'Publish' ? (
              <SharePublishTab
                generalAccess={generalAccess}
                shareUrl={shareUrl}
                title={title}
                description={metadata?.description}
                isOwner={isOwner}
                variant="popover"
                onPresentQr={handlePresentQr}
                onChangeGeneralAccess={() => setActiveTab('Share')}
              />
            ) : (
              <>
                {isOpenDocument && documentId ? (
                  <OpenDocumentNotice
                    documentId={documentId}
                    title={title}
                    onBeforeSignIn={onClose}
                  />
                ) : null}

                {canManageAccess ? (
                  <AddPeopleTrigger variant="popover" onOpen={() => setView('compose')} />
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
                          <div key={idx} className="flex items-center gap-2.5 py-1">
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
                          <li className="flex items-center justify-between gap-2.5 py-1">
                            <div className="flex min-w-0 flex-1 items-center gap-2.5">
                              <Avatar
                                size="sm"
                                clickable={false}
                                face={ownerProfile}
                                alt={ownerName}
                                className="shrink-0"
                              />
                              <span className="flex min-w-0 flex-1 flex-col">
                                <span className="flex min-w-0 items-center gap-1 text-sm">
                                  <span className="text-base-content truncate font-medium">
                                    <bdi>{ownerName}</bdi>
                                  </span>
                                  {isOwner ? (
                                    <span className="text-base-content/60 shrink-0">(you)</span>
                                  ) : null}
                                </span>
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

                          return (
                            <li
                              key={grant.userId}
                              className="flex items-center justify-between gap-2.5 py-1">
                              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                                <Avatar
                                  size="sm"
                                  clickable={false}
                                  face={grant.profile}
                                  alt={personName}
                                  className="shrink-0"
                                />
                                <span className="flex min-w-0 flex-1 flex-col">
                                  <span className="flex min-w-0 items-center gap-1 text-sm">
                                    <span className="text-base-content truncate font-medium">
                                      <bdi>{personName}</bdi>
                                    </span>
                                    {isSelf ? (
                                      <span className="text-base-content/60 shrink-0">(you)</span>
                                    ) : null}
                                    {grant.expiresAt ? (
                                      <span className="badge badge-xs badge-soft shrink-0">
                                        Expires {formatShortExpiryDate(grant.expiresAt)}
                                      </span>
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

                              {canManageAccess && !isSelf ? (
                                <Select
                                  size="sm"
                                  aria-label={`Access level for ${personName}`}
                                  value={grant.role}
                                  disabled={mutations.isUpdatingGrant || mutations.isRemovingGrant}
                                  wrapperClassName="w-36 shrink-0"
                                  onChange={(nextVal) => handleRoleChange(grant, nextVal)}
                                  options={ROLE_SELECT_OPTIONS}
                                />
                              ) : (
                                <span className="text-meta text-base-content/70 shrink-0">
                                  {formatAccessRoleLabel(grant.role)}
                                </span>
                              )}
                            </li>
                          )
                        })}

                        {canManageAccess
                          ? pendingInvites.map((invite) => (
                              <PendingInviteDesktopRow
                                key={invite.id}
                                invite={invite}
                                busy={pendingBusy}
                                onRoleChange={(role) => {
                                  void invites
                                    .updatePendingEmailInviteRole(invite.id, role)
                                    .catch(() => {})
                                }}
                                onResend={() => {
                                  void invites.resendEmailInvite(invite.id).catch(() => {})
                                }}
                                onCancel={() => {
                                  void invites.cancelEmailInvite(invite.id).catch(() => {})
                                }}
                              />
                            ))
                          : null}
                      </ul>
                    )}

                    {!isSignedIn && isAuthServiceAvailable ? (
                      <div className="flex items-center justify-between gap-2 pt-1">
                        <p className="text-meta text-base-content/60">
                          Sign in to see everyone with access.
                        </p>
                        <Button variant="quiet" onClick={handleSignIn} className="shrink-0">
                          Sign in
                        </Button>
                      </div>
                    ) : null}
                  </section>
                ) : null}

                {canManageAccess ? (
                  <InviteLinkSection
                    generalAccess={generalAccess}
                    inviteLinks={sharingQuery.data?.inviteLinks}
                    invites={invites}
                  />
                ) : null}

                {!isOpenDocument ? (
                  <section className="border-base-300 flex flex-col gap-2 border-t pt-3">
                    <ListGroupLabel as="h3">General access</ListGroupLabel>

                    {isOwner ? (
                      <div className="flex flex-col gap-1.5">
                        <Select
                          size="sm"
                          aria-label="General access"
                          value={generalAccess}
                          disabled={
                            mutations.isUpdatingGeneralAccess || mutations.isSwitchingToInviteOnly
                          }
                          onChange={handleGeneralAccessChange}
                          options={GENERAL_ACCESS_OPTIONS.map((opt) => ({
                            value: opt.value,
                            label: opt.label
                          }))}
                        />
                        <p role="status" className="text-meta text-base-content/60">
                          {accessOption.helper}
                        </p>
                      </div>
                    ) : (
                      <div className="flex items-start gap-2.5">
                        <span className="bg-base-200 rounded-field mt-0.5 flex size-8 shrink-0 items-center justify-center">
                          <AccessGlyph
                            size={16}
                            className="text-base-content/70"
                            aria-hidden="true"
                          />
                        </span>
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
              </>
            )}
          </div>
        </>
      )}
    </PanelSurfaceShell>
  )
}

export default SharePopover
