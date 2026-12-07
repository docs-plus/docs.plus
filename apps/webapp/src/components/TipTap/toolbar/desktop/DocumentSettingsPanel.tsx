import { PanelSurfaceShell } from '@components/PanelSurfaceShell'
import { ScrollArea } from '@components/ui/ScrollArea'
import { selectDocumentEditingLocked } from '@hooks/isDocumentEditingLocked'
import { useDismissPanel } from '@hooks/useDismissPanel'
import { Icons } from '@icons'
import { useDocumentFollow } from '@services/documentFollow'
import { selectIsSignedIn, useAuthStore, useStore } from '@stores'
import { type PanelSurfaceVariant } from '@types'
import {
  canEditDocumentMetadata,
  isDocumentOwner,
  resolveGeneralAccess
} from '@utils/isDocumentOwner'
import { openInlineSignInDialog } from '@utils/openInlineSignInDialog'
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
  const user = useAuthStore((state) => state.profile)
  const isSignedIn = useAuthStore(selectIsSignedIn)
  const editor = useStore((state) => state.settings.editor.instance)
  const isAuthServiceAvailable = useStore((state) => state.settings.isAuthServiceAvailable)
  const docMetadata = useStore((state) => state.settings.metadata)
  const joinedWorkspace = useStore((state) => state.settings.workspaceJoin === 'joined')
  const editingLocked = useStore((state) => selectDocumentEditingLocked(state.settings, user?.id))
  const profileId = useAuthStore((state) => state.profile?.id ?? state.session?.id)
  const canEditMetadata = useStore((state) =>
    canEditDocumentMetadata(state.settings.metadata, profileId)
  )
  const isOwner = useStore((state) => isDocumentOwner(state.settings.metadata, profileId))

  const rows = documentSettingsRows({
    userId: user?.id,
    isAuthServiceAvailable,
    metadata: docMetadata
  })
  const { following, canToggle, toggle, readPending } = useDocumentFollow({
    documentId: docMetadata.documentId,
    // Membership, not sign-in. join_workspace writes the row the RPC matches,
    // so a read before it lands answers null and paints a false "off".
    enabled: rows.showFollow && joinedWorkspace
  })

  // Print snapshots the DOM the moment it is called, so let the surface finish closing first —
  // the sheet's spring runs longer than the popover's fade.
  const handlePrint = () => {
    dismissPanel()
    setTimeout(() => window.print(), isSheet ? 320 : 100)
  }

  const handleSignIn = () => {
    dismissPanel()
    openInlineSignInDialog()
  }

  const createdAt = (docMetadata as { createdAt?: string }).createdAt

  const softWell = (
    <DocumentAccessWell
      rows={rows}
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
          documentId={docMetadata.documentId}
          slug={docMetadata.slug}
          description={docMetadata.description || ''}
          keywords={docMetadata.keywords || []}
          ownerProfile={docMetadata.ownerProfile}
          createdAt={createdAt}
          canEdit={canEditMetadata}
        />

        <DocumentPeopleSection
          key={docMetadata.documentId}
          documentId={docMetadata.documentId}
          isSignedIn={isSignedIn}
          currentUserId={profileId}
          onSignIn={handleSignIn}
        />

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
              isPrivate={resolveGeneralAccess(docMetadata) === 'invite'}
              userId={profileId}
              isSheet={isSheet}
              onPrint={handlePrint}
            />
          </div>
        </div>
      </div>
    </div>
  )

  return (
    <PanelSurfaceShell
      variant={variant}
      title="Document settings"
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
