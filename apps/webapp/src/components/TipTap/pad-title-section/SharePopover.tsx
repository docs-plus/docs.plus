import { PanelSurfaceShell } from '@components/PanelSurfaceShell'
import Button, { dangerGhostClassName } from '@components/ui/Button'
import { PanelTabBar } from '@components/ui/PanelTabBar'
import { Icons } from '@icons'
import { useId, useState } from 'react'

import { AddPeopleComposeView, AddPeopleTrigger } from './components/AddPeopleComposeView'
import { InviteLinkSection } from './components/InviteLinkSection'
import { OpenDocumentNotice } from './components/OpenDocumentNotice'
import { ShareGeneralAccessSection, SharePeopleSection } from './components/ShareOverviewSections'
import { SharePublishTab } from './components/SharePublishTab'
import { ShareSettingsView } from './components/ShareSettingsView'
import { useShareSurfaceState } from './hooks/useShareSurfaceState'
import type { SharePopoverView } from './types'
import { SHARE_TABS } from './utils/shareConfig'

interface SharePopoverProps {
  onClose: () => void
  onPresentQr: () => void
}

/** Desktop L1 Share popover (`w-[28rem]`): Share | Publish tabs + Owner Sharing settings. */
export function SharePopover({ onClose, onPresentQr }: SharePopoverProps) {
  const tabIdPrefix = useId()
  const [view, setView] = useState<SharePopoverView>('overview')
  const state = useShareSurfaceState({ surface: 'popover', onClose })

  const handlePresentQr = () => {
    onClose()
    onPresentQr()
  }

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
        onSend={state.invites.sendEmailInvites}
        isSending={state.invites.isSendingEmailInvites}
      />
    )
  }

  const showOwnerSettingsButton = view === 'overview' && state.isOwner && !state.isOpenDocument
  const headerTitle = view === 'sharingSettings' ? 'Sharing settings' : `Share “${state.title}”`

  const footer =
    view === 'overview' ? (
      <div className="flex flex-col gap-2 px-4 py-3">
        {state.generalAccess === 'invite' ? (
          <p className="text-meta text-base-content/60">
            Only people with access can open this link.
          </p>
        ) : null}
        <div className="flex items-center justify-between gap-2">
          <div>
            {state.hasActiveSelfGrant ? (
              <Button
                variant="ghost"
                size="sm"
                className={dangerGhostClassName}
                onClick={state.handleLeaveDocument}>
                Leave document
              </Button>
            ) : null}
          </div>
          <Button
            variant={state.copyLinkVariant}
            size="sm"
            startIcon={state.docLinkCopied ? Icons.check : Icons.copy}
            onClick={state.handleCopyLink}>
            {state.docLinkCopied ? 'Copied' : 'Copy link'}
          </Button>
          <span role="status" className="sr-only">
            {state.docLinkCopied ? 'Link copied' : ''}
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
            policy={state.agentAccessPolicy}
            disabled={state.mutations.isUpdatingAgentPolicy}
            onChange={state.handleUpdateAgentAccessPolicy}
          />
        </div>
      ) : (
        <>
          {state.showTabs ? (
            <PanelTabBar
              tabs={SHARE_TABS}
              activeTab={state.visibleTab}
              onSelect={state.setActiveTab}
              idPrefix={tabIdPrefix}
              panelId={`${tabIdPrefix}-panel`}
            />
          ) : null}

          <div
            id={`${tabIdPrefix}-panel`}
            role={state.showTabs ? 'tabpanel' : undefined}
            className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
            {state.visibleTab === 'Publish' ? (
              <SharePublishTab
                generalAccess={state.generalAccess}
                shareUrl={state.shareUrl}
                title={state.title}
                description={state.description}
                isOwner={state.isOwner}
                variant="popover"
                onPresentQr={handlePresentQr}
                onChangeGeneralAccess={() => state.setActiveTab('Share')}
              />
            ) : (
              <>
                {state.isOpenDocument && state.documentId ? (
                  <OpenDocumentNotice
                    documentId={state.documentId}
                    title={state.title}
                    onBeforeSignIn={onClose}
                  />
                ) : null}

                {state.canManageAccess ? (
                  <AddPeopleTrigger variant="popover" onOpen={() => setView('compose')} />
                ) : null}

                {!state.isOpenDocument ? (
                  <SharePeopleSection
                    variant="popover"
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
                    grantBusy={state.grantBusy}
                    pendingBusy={state.pendingBusy}
                    onGrantRoleChange={state.handleDesktopGrantRoleChange}
                    onPendingRoleChange={(id, role) => void state.handlePendingRoleChange(id, role)}
                    onPendingResend={(id) => void state.handlePendingResend(id)}
                    onPendingCancel={(id) => void state.handlePendingCancel(id)}
                  />
                ) : null}

                {state.canManageAccess ? (
                  <InviteLinkSection
                    generalAccess={state.generalAccess}
                    inviteLink={state.inviteLink}
                  />
                ) : null}

                {!state.isOpenDocument ? (
                  <ShareGeneralAccessSection
                    variant="popover"
                    generalAccess={state.generalAccess}
                    isOwner={state.isOwner}
                    ownerName={state.ownerName}
                    disabled={
                      state.mutations.isUpdatingGeneralAccess ||
                      state.mutations.isSwitchingToInviteOnly
                    }
                    onDesktopChange={(next) =>
                      state.handleGeneralAccessChange(next as typeof state.generalAccess)
                    }
                  />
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
