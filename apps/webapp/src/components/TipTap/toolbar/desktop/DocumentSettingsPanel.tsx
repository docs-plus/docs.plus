import { PanelSurfaceShell } from '@components/PanelSurfaceShell'
import { ScrollArea } from '@components/ui/ScrollArea'
import { useDismissPanel } from '@hooks/useDismissPanel'
import { selectIsSignedIn, useAuthStore, useStore } from '@stores'
import { type PanelSurfaceVariant } from '@types'
import { canEditDocumentMetadata, selectCallerUserId } from '@utils/documentAccessPolicy'
import { openInlineSignInDialog } from '@utils/openInlineSignInDialog'
import React from 'react'

import { DocumentAboutSection } from './DocumentAboutSection'
import { DocumentAccessWell } from './DocumentAccessWell'
import { DocumentPeopleSection } from './DocumentPeopleSection'
import { documentSettingsRows } from './documentSettingsRows'

interface DocumentSettingsPanelProps {
  variant?: PanelSurfaceVariant
}

const DocumentSettingsPanel = ({ variant = 'popover' }: DocumentSettingsPanelProps) => {
  const dismissPanel = useDismissPanel(variant)
  const isSheet = variant === 'sheet'
  const callerUserId = useAuthStore(selectCallerUserId)
  const isSignedIn = useAuthStore(selectIsSignedIn)
  const isAuthServiceAvailable = useStore((state) => state.settings.isAuthServiceAvailable)
  const docMetadata = useStore((state) => state.settings.metadata)
  const canEditMetadata = useStore((state) =>
    canEditDocumentMetadata(state.settings.metadata, callerUserId)
  )

  const rows = documentSettingsRows({
    userId: callerUserId,
    isAuthServiceAvailable,
    metadata: docMetadata
  })
  const handleSignIn = () => {
    dismissPanel()
    openInlineSignInDialog()
  }

  const settingsBody = (
    <div className="flex flex-col">
      <DocumentAccessWell rows={rows} />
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
