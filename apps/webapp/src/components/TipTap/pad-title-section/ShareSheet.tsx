import { SheetFooter } from '@components/SheetFooter'
import { SheetLayout } from '@components/SheetLayout'
import Button, { dangerGhostClassName } from '@components/ui/Button'
import { PanelTabBar } from '@components/ui/PanelTabBar'
import { Icons } from '@icons'
import { useSheetStore, useStore } from '@stores'
import { resolveDisplayName } from '@utils/avatarFace'
import { twMerge } from '@utils/twMerge'
import { useCallback, useEffect, useId, useState } from 'react'

import { AccessRequestsListView } from './components/AccessRequestsSection'
import { AddPeopleComposeView } from './components/AddPeopleComposeView'
import { MobileGrantExpirySection } from './components/CustomGrantExpiryDialog'
import { InviteLinkSheetView } from './components/InviteLinkSection'
import { PendingInviteDetailView } from './components/PendingInviteRow'
import { SwitchToInviteOnlyFields } from './components/shareConfirmDialogs'
import { ShareOverviewSections } from './components/ShareOverviewSections'
import { SharePublishTab } from './components/SharePublishTab'
import { ShareRadioGroup } from './components/ShareRadioGroup'
import { ShareSettingsView } from './components/ShareSettingsView'
import { useShareSurfaceState } from './hooks/useShareSurfaceState'
import { PresentQrCodeDialog } from './PresentQrCode'
import type { RecentEditorChoice, RecentVisitorChoice, ShareSheetView } from './types'
import {
  COLLABORATOR_ROLE_OPTIONS,
  GENERAL_ACCESS_OPTIONS,
  getGeneralAccessIcon,
  SHARE_TABS
} from './utils/shareConfig'

const GENERAL_ACCESS_RADIO_OPTIONS = GENERAL_ACCESS_OPTIONS.map((option) => ({
  value: option.value,
  label: option.label,
  description: option.helper,
  icon: getGeneralAccessIcon(option.value)
}))

/**
 * Mobile `'share'` BottomSheet with in-sheet drill-in subviews (zero nested floating dropdowns).
 * Owns Escape stepping via `escapeKey: false` in BottomSheet.tsx so Back/Esc unwinds one subview.
 */
export function ShareSheet() {
  const tabIdPrefix = useId()
  const closeSheet = useSheetStore((state) => state.closeSheet)
  const state = useShareSurfaceState({ surface: 'sheet', onClose: closeSheet })
  const { document: doc, people, access, inviteLink } = state

  const [view, setView] = useState<ShareSheetView>({ kind: 'overview' })
  const [isQrPresentOpen, setQrPresentOpen] = useState(false)
  const [editorChoice, setEditorChoice] = useState<RecentEditorChoice>('edit')
  const [visitorChoice, setVisitorChoice] = useState<RecentVisitorChoice>('remove')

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
    const ok = await access.confirmSwitchToInviteOnly(editorChoice, visitorChoice)
    if (ok) setView({ kind: 'overview' })
  }

  const qrDialogHost =
    access.general !== 'invite' ? (
      <PresentQrCodeDialog
        open={isQrPresentOpen}
        onOpenChange={setQrPresentOpen}
        value={doc.shareUrl}
        title={doc.title}
      />
    ) : null

  if (view.kind === 'addPeople') {
    return (
      <AddPeopleComposeView
        variant="sheet"
        leading={backButton}
        onCancel={() => setView({ kind: 'overview' })}
        onClose={closeSheet}
        onSend={people.sendInvites}
        isSending={people.isSendingInvites}
      />
    )
  }

  if (view.kind === 'accessRequests') {
    return (
      <AccessRequestsListView
        variant="sheet"
        requests={people.accessRequests}
        busy={people.isHandlingAccessRequest}
        leading={backButton}
        onClose={closeSheet}
        onApprove={people.approveAccessRequest}
        onDecline={people.declineAccessRequest}
      />
    )
  }

  if (view.kind === 'inviteLink') {
    return <InviteLinkSheetView inviteLink={inviteLink} leading={backButton} onClose={closeSheet} />
  }

  if (view.kind === 'pendingDetail') {
    const pendingInvite = people.pendingInvites.find((item) => item.id === view.inviteId)
    return (
      <PendingInviteDetailView
        invite={pendingInvite}
        leading={backButton}
        onClose={closeSheet}
        pendingAction={people.pendingAction}
        onRoleChange={async (role) => {
          if (!pendingInvite) return
          if (await people.updatePendingRole(pendingInvite.id, role)) {
            setView({ kind: 'overview' })
          }
        }}
        onResend={async () => {
          if (!pendingInvite) return
          await people.resendPending(pendingInvite.id)
        }}
        onCancel={async () => {
          if (!pendingInvite) return
          if (await people.cancelPending(pendingInvite.id)) {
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
          policy={access.agentPolicy}
          disableViewerExport={access.disableViewerExport}
          disabled={access.isUpdatingSettings}
          onChange={access.updateAgentPolicy}
          onToggleDisableViewerExport={(disableViewerExport) =>
            access.updateSettings({ disableViewerExport })
          }
          transfer={{
            variant: 'sheet',
            grants: people.grants,
            pendingTransfer: people.pendingTransfer,
            busy: people.isUpdatingTransfer,
            onInitiate: people.initiateOwnershipTransfer,
            onCancel: people.cancelOwnershipTransfer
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
              loading={access.isSwitchingToInviteOnly}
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
          groups={access.recentSwitchGroups}
          editorChoice={editorChoice}
          visitorChoice={visitorChoice}
          onEditorChoiceChange={setEditorChoice}
          onVisitorChoiceChange={setVisitorChoice}
          variant="sheet"
          disabled={access.isSwitchingToInviteOnly}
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
          value={access.general}
          disabled={access.isUpdatingGeneral}
          allowReselect
          onChange={(next) =>
            access.changeGeneral(next, {
              onSwitchInviteOnly: () => {
                setEditorChoice('edit')
                setVisitorChoice('remove')
                setView({ kind: 'switchInviteOnly' })
              },
              onUpdated: () => setView({ kind: 'overview' })
            })
          }
          options={GENERAL_ACCESS_RADIO_OPTIONS}
        />
      </SheetLayout>
    )
  }

  if (view.kind === 'personAccess') {
    const grant = people.grants.find((g) => g.userId === view.userId)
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
          disabled={people.grantBusy}
          allowReselect
          onChange={(nextRole) => {
            if (nextRole === grant.role) {
              setView({ kind: 'overview' })
              return
            }
            void people.updateGrantRole(grant, nextRole).then((ok) => {
              if (ok) setView({ kind: 'overview' })
            })
          }}
          options={COLLABORATOR_ROLE_OPTIONS}
        />

        <MobileGrantExpirySection
          currentExpiresAt={grant.expiresAt}
          disabled={people.grantBusy}
          onUpdateExpiry={(expiresAt) => people.updateGrantExpiry(grant, expiresAt)}
        />

        <div className="border-base-300 border-t pt-3">
          <Button
            variant="ghost"
            className={twMerge(dangerGhostClassName, 'min-h-11 w-full justify-start')}
            disabled={people.grantBusy}
            onClick={() => people.removeGrant(grant, () => setView({ kind: 'overview' }))}>
            Remove access…
          </Button>
        </div>
      </SheetLayout>
    )
  }

  const useInviteLinkPrimaryCta = doc.footerPrimaryAction === 'invite-link'

  return (
    <>
      <SheetLayout
        title={`Share “${doc.title}”`}
        onClose={closeSheet}
        fillHeight
        headerActions={
          access.isOwner && !doc.isOpenDocument ? (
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
            {access.general === 'invite' && !useInviteLinkPrimaryCta ? (
              <p className="text-meta text-base-content/60">
                Only people with access can open this link.
              </p>
            ) : null}
            <div className="flex items-center gap-2">
              {useInviteLinkPrimaryCta ? (
                <Button
                  variant={inviteLink.copied ? 'success' : 'primary'}
                  startIcon={
                    <span className={`swap ${inviteLink.copied ? 'swap-active' : ''}`} aria-hidden>
                      <Icons.check size={18} className="swap-on stroke-[1.75]" />
                      <Icons.link size={18} className="swap-off stroke-[1.75]" />
                    </span>
                  }
                  loading={inviteLink.isCreating}
                  onClick={() => void inviteLink.copy()}
                  className="min-h-12 flex-1 text-base font-semibold">
                  {inviteLink.copied ? 'Copied' : 'Copy invite link'}
                </Button>
              ) : (
                <Button
                  variant={doc.copyLinkVariant}
                  startIcon={
                    <span className={`swap ${doc.linkCopied ? 'swap-active' : ''}`} aria-hidden>
                      <Icons.check size={18} className="swap-on stroke-[1.75]" />
                      <Icons.copy size={18} className="swap-off stroke-[1.75]" />
                    </span>
                  }
                  onClick={doc.copyLink}
                  className="min-h-12 flex-1 text-base font-semibold">
                  {doc.linkCopied ? 'Copied' : 'Copy link'}
                </Button>
              )}
              {doc.canNativeShare && access.general !== 'invite' ? (
                <Button
                  variant="cancel"
                  startIcon={Icons.shareNative}
                  onClick={doc.nativeShare}
                  className="min-h-12 text-base font-semibold">
                  Share
                </Button>
              ) : null}
              <span role="status" className="sr-only">
                {doc.linkCopied || inviteLink.copied ? 'Link copied' : ''}
              </span>
            </div>
          </SheetFooter>
        }>
        {doc.showTabs ? (
          <PanelTabBar
            tabs={SHARE_TABS}
            activeTab={doc.visibleTab}
            onSelect={doc.setActiveTab}
            touchTarget
            idPrefix={tabIdPrefix}
            panelId={`${tabIdPrefix}-panel`}
          />
        ) : null}

        <div
          id={`${tabIdPrefix}-panel`}
          role={doc.showTabs ? 'tabpanel' : undefined}
          className="flex flex-col gap-4 px-4 py-3">
          {doc.visibleTab === 'Publish' ? (
            <SharePublishTab
              variant="sheet"
              document={doc}
              access={access}
              onPresentQr={() => setQrPresentOpen(true)}
              onChangeGeneralAccess={() =>
                access.isOwner ? setView({ kind: 'generalAccess' }) : doc.setActiveTab('Share')
              }
            />
          ) : (
            <>
              <ShareOverviewSections
                variant="sheet"
                state={state}
                onOpenAddPeople={() => setView({ kind: 'addPeople' })}
                onOpenAccessRequests={() => setView({ kind: 'accessRequests' })}
                onOpenInviteLink={() => setView({ kind: 'inviteLink' })}
                onOpenGeneralAccess={() => setView({ kind: 'generalAccess' })}
                onSelectGrant={(userId) => setView({ kind: 'personAccess', userId })}
                onSelectPending={(inviteId) => setView({ kind: 'pendingDetail', inviteId })}
              />

              {people.hasActiveSelfGrant ? (
                <div className="border-base-300 border-t pt-2">
                  <Button
                    variant="ghost"
                    className={twMerge(dangerGhostClassName, 'min-h-11 w-full justify-start')}
                    onClick={people.leaveDocument}>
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
