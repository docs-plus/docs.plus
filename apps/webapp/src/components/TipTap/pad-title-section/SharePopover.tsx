import { PanelSurfaceShell } from '@components/PanelSurfaceShell'
import Button, { dangerGhostClassName } from '@components/ui/Button'
import { PanelTabBar } from '@components/ui/PanelTabBar'
import { Icons } from '@icons'
import { useId, useState } from 'react'

import { AccessRequestsListView } from './components/AccessRequestsSection'
import { AddPeopleComposeView } from './components/AddPeopleComposeView'
import { ShareOverviewSections } from './components/ShareOverviewSections'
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
  const { document, people, access } = state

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
        onSend={people.sendInvites}
        isSending={people.isSendingInvites}
      />
    )
  }

  if (view === 'accessRequests') {
    return (
      <AccessRequestsListView
        variant="popover"
        requests={people.accessRequests}
        busy={people.isHandlingAccessRequest}
        leading={backToShareButton}
        onClose={onClose}
        onApprove={people.approveAccessRequest}
        onDecline={people.declineAccessRequest}
      />
    )
  }

  const showOwnerSettingsButton = view === 'overview' && access.isOwner && !document.isOpenDocument
  const headerTitle = view === 'sharingSettings' ? 'Sharing settings' : `Share “${document.title}”`

  const footer =
    view === 'overview' ? (
      <div className="flex flex-col gap-2 px-4 py-3">
        {access.general === 'invite' ? (
          <p className="text-meta text-base-content/60">
            Only people with access can open this link.
          </p>
        ) : null}
        <div className="flex items-center justify-between gap-2">
          <div>
            {people.hasActiveSelfGrant ? (
              <Button
                variant="ghost"
                size="sm"
                className={dangerGhostClassName}
                onClick={people.leaveDocument}>
                Leave document
              </Button>
            ) : null}
          </div>
          <Button
            variant={document.copyLinkVariant}
            size="sm"
            startIcon={
              <span className={`swap ${document.linkCopied ? 'swap-active' : ''}`} aria-hidden>
                <Icons.check size={16} className="swap-on stroke-[1.75]" />
                <Icons.copy size={16} className="swap-off stroke-[1.75]" />
              </span>
            }
            onClick={document.copyLink}>
            {document.linkCopied ? 'Copied' : 'Copy link'}
          </Button>
          <span role="status" className="sr-only">
            {document.linkCopied ? 'Link copied' : ''}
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
            policy={access.agentPolicy}
            disableViewerExport={access.disableViewerExport}
            disabled={access.isUpdatingSettings}
            onChange={access.updateAgentPolicy}
            onToggleDisableViewerExport={(disableViewerExport) =>
              access.updateSettings({ disableViewerExport })
            }
            transfer={{
              variant: 'popover',
              grants: people.grants,
              pendingTransfer: people.pendingTransfer,
              busy: people.isUpdatingTransfer,
              onInitiate: people.initiateOwnershipTransfer,
              onCancel: people.cancelOwnershipTransfer
            }}
          />
        </div>
      ) : (
        <>
          {document.showTabs ? (
            <PanelTabBar
              tabs={SHARE_TABS}
              activeTab={document.visibleTab}
              onSelect={document.setActiveTab}
              idPrefix={tabIdPrefix}
              panelId={`${tabIdPrefix}-panel`}
            />
          ) : null}

          <div
            id={`${tabIdPrefix}-panel`}
            role={document.showTabs ? 'tabpanel' : undefined}
            className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
            {document.visibleTab === 'Publish' ? (
              <SharePublishTab
                variant="popover"
                document={document}
                access={access}
                onPresentQr={handlePresentQr}
                onChangeGeneralAccess={() => document.setActiveTab('Share')}
              />
            ) : (
              <ShareOverviewSections
                variant="popover"
                state={state}
                onOpenAddPeople={() => setView('compose')}
                onOpenAccessRequests={() => setView('accessRequests')}
              />
            )}
          </div>
        </>
      )}
    </PanelSurfaceShell>
  )
}

export default SharePopover
