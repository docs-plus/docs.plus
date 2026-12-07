import { SheetFooter } from '@components/SheetFooter'
import { SheetLayout } from '@components/SheetLayout'
import Button, { dangerGhostClassName } from '@components/ui/Button'
import { PanelTabBar } from '@components/ui/PanelTabBar'
import { Icons } from '@icons'
import { useSheetStore, useStore } from '@stores'
import { resolveDisplayName } from '@utils/avatarFace'
import { twMerge } from '@utils/twMerge'
import { useCallback, useEffect, useId, useMemo, useState } from 'react'

import { AddPeopleComposeView, AddPeopleTrigger } from './components/AddPeopleComposeView'
import { InviteLinkSheetTrigger, InviteLinkSheetView } from './components/InviteLinkSection'
import { OpenDocumentNotice } from './components/OpenDocumentNotice'
import { PendingInviteDetailView } from './components/PendingInviteRow'
import { SwitchToInviteOnlyFields } from './components/shareConfirmDialogs'
import { ShareGeneralAccessSection, SharePeopleSection } from './components/ShareOverviewSections'
import { SharePublishTab } from './components/SharePublishTab'
import { ShareRadioGroup } from './components/ShareRadioGroup'
import { ShareSettingsView } from './components/ShareSettingsView'
import { useShareSurfaceState } from './hooks/useShareSurfaceState'
import { PresentQrCodeDialog } from './PresentQrCode'
import type { RecentEditorChoice, RecentVisitorChoice, ShareSheetView } from './types'
import {
  buildSwitchInviteOnlyKeepList,
  canUseWebShare,
  COLLABORATOR_ROLE_OPTIONS,
  GENERAL_ACCESS_OPTIONS,
  getGeneralAccessIcon,
  SHARE_TABS
} from './utils/shareConfig'

/**
 * Mobile `'share'` BottomSheet with in-sheet drill-in subviews (zero nested floating dropdowns).
 * Owns Escape stepping via `escapeKey: false` in BottomSheet.tsx so Back/Esc unwinds one subview.
 */
export function ShareSheet() {
  const tabIdPrefix = useId()
  const closeSheet = useSheetStore((state) => state.closeSheet)
  const state = useShareSurfaceState({ surface: 'sheet', onClose: closeSheet })

  const [view, setView] = useState<ShareSheetView>({ kind: 'overview' })
  const [isQrPresentOpen, setQrPresentOpen] = useState(false)
  const [editorChoice, setEditorChoice] = useState<RecentEditorChoice>('edit')
  const [visitorChoice, setVisitorChoice] = useState<RecentVisitorChoice>('remove')

  const hasWebShare = canUseWebShare()

  const generalAccessRadioOptions = useMemo(
    () =>
      GENERAL_ACCESS_OPTIONS.map((option) => ({
        value: option.value,
        label: option.label,
        description: option.helper,
        icon: getGeneralAccessIcon(option.value)
      })),
    []
  )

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

  const handleConfirmSwitchInviteOnly = async () => {
    const keep = buildSwitchInviteOnlyKeepList(
      state.recentSwitchGroups,
      editorChoice,
      visitorChoice
    )
    const ok = await state.handleConfirmSwitchToInviteOnly(keep)
    if (ok) setView({ kind: 'overview' })
  }

  const qrDialogHost =
    state.generalAccess !== 'invite' ? (
      <PresentQrCodeDialog
        open={isQrPresentOpen}
        onOpenChange={setQrPresentOpen}
        value={state.shareUrl}
        title={state.title}
      />
    ) : null

  if (view.kind === 'addPeople') {
    return (
      <AddPeopleComposeView
        variant="sheet"
        leading={backButton}
        onCancel={() => setView({ kind: 'overview' })}
        onClose={closeSheet}
        onSend={state.invites.sendEmailInvites}
        isSending={state.invites.isSendingEmailInvites}
      />
    )
  }

  if (view.kind === 'inviteLink') {
    return (
      <InviteLinkSheetView
        inviteLink={state.inviteLink}
        leading={backButton}
        onClose={closeSheet}
      />
    )
  }

  if (view.kind === 'pendingDetail') {
    const pendingInvite = state.pendingInvites.find((item) => item.id === view.inviteId)
    return (
      <PendingInviteDetailView
        invite={pendingInvite}
        leading={backButton}
        onClose={closeSheet}
        isUpdatingRole={state.invites.isUpdatingPendingInviteRole}
        isResending={state.invites.isResendingEmailInvite}
        isCancelling={state.invites.isCancellingEmailInvite}
        onRoleChange={async (role) => {
          if (!pendingInvite) return
          if (await state.handlePendingRoleChange(pendingInvite.id, role)) {
            setView({ kind: 'overview' })
          }
        }}
        onResend={async () => {
          if (!pendingInvite) return
          await state.handlePendingResend(pendingInvite.id)
        }}
        onCancel={async () => {
          if (!pendingInvite) return
          if (await state.handlePendingCancel(pendingInvite.id)) {
            setView({ kind: 'overview' })
          }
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
          policy={state.agentAccessPolicy}
          disabled={state.mutations.isUpdatingAgentPolicy}
          onChange={state.handleUpdateAgentAccessPolicy}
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
              loading={state.mutations.isSwitchingToInviteOnly}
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
          groups={state.recentSwitchGroups}
          editorChoice={editorChoice}
          visitorChoice={visitorChoice}
          onEditorChoiceChange={setEditorChoice}
          onVisitorChoiceChange={setVisitorChoice}
          variant="sheet"
          disabled={state.mutations.isSwitchingToInviteOnly}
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
        <ShareRadioGroup
          label="General access"
          value={state.generalAccess}
          disabled={state.mutations.isUpdatingGeneralAccess}
          allowReselect
          onChange={(next) =>
            state.handleGeneralAccessChange(next, {
              onSwitchInviteOnly: () => {
                setEditorChoice('edit')
                setVisitorChoice('remove')
                setView({ kind: 'switchInviteOnly' })
              },
              onUpdated: () => setView({ kind: 'overview' })
            })
          }
          options={generalAccessRadioOptions}
        />
      </SheetLayout>
    )
  }

  if (view.kind === 'personAccess') {
    const grant = state.activeGrants.find((g) => g.userId === view.userId)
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

        <ShareRadioGroup
          label={`Access level for ${personName}`}
          value={grant.role}
          disabled={state.grantBusy}
          allowReselect
          onChange={(nextRole) => {
            if (nextRole === grant.role) {
              setView({ kind: 'overview' })
              return
            }
            void state.handleUpdateGrantRole(grant, nextRole).then((ok) => {
              if (ok) setView({ kind: 'overview' })
            })
          }}
          options={COLLABORATOR_ROLE_OPTIONS}
        />

        <div className="border-base-300 border-t pt-3">
          <Button
            variant="ghost"
            className={twMerge(dangerGhostClassName, 'min-h-11 w-full justify-start')}
            disabled={state.mutations.isRemovingGrant}
            onClick={() => state.handleRemoveGrant(grant, () => setView({ kind: 'overview' }))}>
            Remove access…
          </Button>
        </div>
      </SheetLayout>
    )
  }

  const useInviteLinkPrimaryCta = state.generalAccess === 'invite' && state.canManageAccess

  return (
    <>
      <SheetLayout
        title={`Share “${state.title}”`}
        onClose={closeSheet}
        fillHeight
        headerActions={
          state.isOwner && !state.isOpenDocument ? (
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
            {state.generalAccess === 'invite' && !useInviteLinkPrimaryCta ? (
              <p className="text-meta text-base-content/60">
                Only people with access can open this link.
              </p>
            ) : null}
            <div className="flex items-center gap-2">
              {useInviteLinkPrimaryCta ? (
                <Button
                  variant={state.inviteLink.copied ? 'success' : 'primary'}
                  startIcon={state.inviteLink.copied ? Icons.check : Icons.link}
                  loading={state.inviteLink.isCreating}
                  onClick={() => void state.inviteLink.copy()}
                  className="min-h-12 flex-1 text-base font-semibold">
                  {state.inviteLink.copied ? 'Copied' : 'Copy invite link'}
                </Button>
              ) : (
                <Button
                  variant={state.copyLinkVariant}
                  startIcon={state.docLinkCopied ? Icons.check : Icons.copy}
                  onClick={state.handleCopyLink}
                  className="min-h-12 flex-1 text-base font-semibold">
                  {state.docLinkCopied ? 'Copied' : 'Copy link'}
                </Button>
              )}
              {hasWebShare && state.generalAccess !== 'invite' ? (
                <Button
                  variant="cancel"
                  startIcon={Icons.shareNative}
                  onClick={state.handleNativeShare}
                  className="min-h-12 text-base font-semibold">
                  Share
                </Button>
              ) : null}
              <span role="status" className="sr-only">
                {state.docLinkCopied || state.inviteLink.copied ? 'Link copied' : ''}
              </span>
            </div>
          </SheetFooter>
        }>
        {state.showTabs ? (
          <PanelTabBar
            tabs={SHARE_TABS}
            activeTab={state.visibleTab}
            onSelect={state.setActiveTab}
            touchTarget
            idPrefix={tabIdPrefix}
            panelId={`${tabIdPrefix}-panel`}
          />
        ) : null}

        <div
          id={`${tabIdPrefix}-panel`}
          role={state.showTabs ? 'tabpanel' : undefined}
          className="flex flex-col gap-4 px-4 py-3">
          {state.visibleTab === 'Publish' ? (
            <SharePublishTab
              generalAccess={state.generalAccess}
              shareUrl={state.shareUrl}
              title={state.title}
              description={state.description}
              isOwner={state.isOwner}
              variant="sheet"
              onPresentQr={() => setQrPresentOpen(true)}
              onChangeGeneralAccess={() =>
                state.isOwner ? setView({ kind: 'generalAccess' }) : state.setActiveTab('Share')
              }
            />
          ) : (
            <>
              {state.isOpenDocument && state.documentId ? (
                <OpenDocumentNotice
                  documentId={state.documentId}
                  title={state.title}
                  onBeforeSignIn={closeSheet}
                />
              ) : null}

              {state.canManageAccess ? (
                <AddPeopleTrigger variant="sheet" onOpen={() => setView({ kind: 'addPeople' })} />
              ) : null}

              {!state.isOpenDocument ? (
                <SharePeopleSection
                  variant="sheet"
                  isSignedIn={state.isSignedIn}
                  isAuthServiceAvailable={state.isAuthServiceAvailable}
                  isLoading={state.peopleQuery.isLoading}
                  isError={state.peopleQuery.isError}
                  isFetching={state.peopleQuery.isFetching}
                  onRefetch={() => void state.peopleQuery.refetch()}
                  ownerId={state.ownerId}
                  ownerProfile={state.ownerProfile}
                  ownerName={state.ownerName}
                  isOwner={state.isOwner}
                  profileId={state.profileId}
                  peopleCount={state.peopleCount}
                  activeGrants={state.activeGrants}
                  pendingInvites={state.pendingInvites}
                  canManageAccess={state.canManageAccess}
                  collaboratorEmails={state.collaboratorEmails}
                  onCopyEmails={() => void state.handleCopyEmails()}
                  onSignIn={state.handleSignIn}
                  onSelectGrant={(userId) => setView({ kind: 'personAccess', userId })}
                  onSelectPending={(inviteId) => setView({ kind: 'pendingDetail', inviteId })}
                />
              ) : null}

              {state.canManageAccess ? (
                <InviteLinkSheetTrigger
                  generalAccess={state.generalAccess}
                  inviteLink={state.inviteLink}
                  onOpen={() => setView({ kind: 'inviteLink' })}
                />
              ) : null}

              {!state.isOpenDocument ? (
                <ShareGeneralAccessSection
                  variant="sheet"
                  generalAccess={state.generalAccess}
                  isOwner={state.isOwner}
                  ownerName={state.ownerName}
                  onMobileOpen={() => setView({ kind: 'generalAccess' })}
                />
              ) : null}

              {state.hasActiveSelfGrant ? (
                <div className="border-base-300 border-t pt-2">
                  <Button
                    variant="ghost"
                    className={twMerge(dangerGhostClassName, 'min-h-11 w-full justify-start')}
                    onClick={state.handleLeaveDocument}>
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
