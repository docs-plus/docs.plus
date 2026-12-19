import { PanelSurfaceShell } from '@components/PanelSurfaceShell'
import { ScrollArea } from '@components/ui/ScrollArea'
import { useDismissPanel } from '@hooks/useDismissPanel'
import { Icons } from '@icons'
import { useDocumentFollow } from '@services/documentFollow'
import { selectIsSignedIn, useAuthStore, useStore } from '@stores'
import { type PanelSurfaceVariant } from '@types'
import {
  canEditDocumentMetadata,
  isDocumentOwner,
  selectCallerUserId,
  selectCanDuplicate,
  selectDocumentEditingLocked,
  selectExportBlocked
} from '@utils/documentAccessPolicy'
import { openInlineSignInDialog } from '@utils/openInlineSignInDialog'
import { printPadDocument } from '@utils/printDocument'
import React from 'react'

import { DocumentAboutSection } from './DocumentAboutSection'
import { DocumentAccessWell } from './DocumentAccessWell'
import { DocumentPeopleSection } from './DocumentPeopleSection'
import { documentSettingsRows } from './documentSettingsRows'
import ImportExportSection from './ImportExportSection'

interface DocumentSettingsPanelProps {
  variant?: PanelSurfaceVariant
}

const DocumentSettingsPanel = ({ variant = 'popover' }: DocumentSettingsPanelProps) => {
  const dismissPanel = useDismissPanel(variant)
  const isSheet = variant === 'sheet'
  const callerUserId = useAuthStore(selectCallerUserId)
  const isSignedIn = useAuthStore(selectIsSignedIn)
  const editor = useStore((state) => state.settings.editor.instance)
  const isAuthServiceAvailable = useStore((state) => state.settings.isAuthServiceAvailable)
  const docMetadata = useStore((state) => state.settings.metadata)
  const joinedWorkspace = useStore((state) => state.settings.workspaceJoin === 'joined')
  const editingLocked = useStore((state) =>
    selectDocumentEditingLocked(state.settings, callerUserId)
  )
  const canEditMetadata = useStore((state) =>
    canEditDocumentMetadata(state.settings.metadata, callerUserId)
  )
  const isOwner = useStore((state) => isDocumentOwner(state.settings.metadata, callerUserId))
  const canDuplicate = useStore((state) => selectCanDuplicate(state.settings, callerUserId))
  const exportBlocked = useStore((state) => selectExportBlocked(state.settings, callerUserId))

  const rows = documentSettingsRows({
    userId: callerUserId,
    isAuthServiceAvailable,
    metadata: docMetadata
  })
  const { following, canToggle, toggle, readPending } = useDocumentFollow({
    documentId: docMetadata.documentId,
    // Membership, not sign-in. join_workspace writes the row the RPC matches,
    // so a read before it lands answers null and paints a false "off".
    // Desktop hosts Follow in `Title ▾`; mobile keeps it in this sheet.
    enabled: isSheet && rows.showFollow && joinedWorkspace
  })

  // Print snapshots the DOM the moment it is called, so let the surface finish closing first —
  // the sheet's spring runs longer than the popover's fade.
  const handlePrint = () => {
    if (exportBlocked) return
    dismissPanel()
    setTimeout(() => void printPadDocument(), isSheet ? 320 : 100)
  }

  const handleSignIn = () => {
    dismissPanel()
    openInlineSignInDialog()
  }

  const softWell = (
    <DocumentAccessWell
      rows={rows}
      showFollow={isSheet}
      // A pending read paints "on", so the switch is a bone while the read is in flight.
      follow={
        readPending
          ? undefined
          : {
              checked: following,
              // `set_document_follow` is UPDATE-only, so it needs the membership row first.
              disabled: !joinedWorkspace || !canToggle,
              onChange: () => void toggle()
            }
      }
    />
  )

  const settingsBody = (
    <div className="flex flex-col">
      {softWell}
      <div className="flex flex-col gap-4 p-4">
        <DocumentAboutSection
          key={`about-${docMetadata.documentId}`}
          documentId={docMetadata.documentId}
          slug={docMetadata.slug}
          description={docMetadata.description || ''}
          keywords={docMetadata.keywords || []}
          ownerProfile={docMetadata.ownerProfile}
          createdAt={docMetadata.createdAt}
          canEdit={canEditMetadata}
        />

        <DocumentPeopleSection
          key={`people-${docMetadata.documentId}`}
          documentId={docMetadata.documentId}
          isSignedIn={isSignedIn}
          currentUserId={callerUserId}
          onSignIn={handleSignIn}
        />

        {/* Desktop moves Duplicate, Download, Replace, and Print into `Title ▾`;
            keep Import & export intact on mobile `variant="sheet"` until a mobile menu ships. */}
        {isSheet ? (
          <div className="collapse-arrow rounded-box border-base-300 bg-base-100 collapse border">
            <input type="checkbox" className="peer" aria-label="Import & export" />
            <div className="collapse-title text-base-content flex items-center gap-2 font-medium">
              <Icons.download size={16} className="text-base-content/50" />
              Import & export
            </div>
            <div className="collapse-content border-base-300 px-4 peer-checked:border-t peer-checked:pt-4">
              <ImportExportSection
                editor={editor}
                documentId={docMetadata.documentId}
                documentSlug={docMetadata.slug}
                documentTitle={docMetadata.title || ''}
                editingLocked={editingLocked}
                isOwner={isOwner}
                canDuplicate={canDuplicate}
                exportBlocked={exportBlocked}
                userId={callerUserId}
                isSheet={isSheet}
                onPrint={handlePrint}
              />
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )

  return (
    <PanelSurfaceShell
      variant={variant}
      title="Details"
      fillHeight
      bodyClassName="min-h-0 overflow-hidden"
      className="max-h-[inherit]">
      {isSheet ? (
        <ScrollArea
          className="min-h-0 flex-1"
          scrollbarSize="thin"
          hideScrollbar
          preserveWidth={false}>
          {settingsBody}
        </ScrollArea>
      ) : (
        <div className="min-h-0 overflow-y-auto">{settingsBody}</div>
      )}
    </PanelSurfaceShell>
  )
}

export default DocumentSettingsPanel
