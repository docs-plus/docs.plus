import { Avatar } from '@components/ui/Avatar'
import Button from '@components/ui/Button'
import { usePopoverState } from '@components/ui/Popover'
import { openPadSurface } from '@services/padSurfaceOpener'
import { useSheetStore } from '@stores'
import { formatGeneralAccessLabel } from '@utils/documentAccessPolicy'
import { openInlineSignInDialog } from '@utils/openInlineSignInDialog'

import { type DocumentSettingsRows, followIntentReturnTo } from './documentSettingsRows'

interface DocumentAccessWellProps {
  rows: DocumentSettingsRows
}

/** The soft well of Details. The panel and its chunk loader both draw this one. */
export function DocumentAccessWell({ rows }: DocumentAccessWellProps) {
  const { identity, generalAccess, isOpenDocument } = rows
  const { close: closePopover } = usePopoverState()

  const closeSettingsSurface = () => {
    closePopover()
    if (useSheetStore.getState().activeSheet === 'documentSettings') {
      useSheetStore.getState().closeSheet()
    }
  }

  const handleOpenShare = () => {
    closePopover()
    openPadSurface('share')
  }

  const handleSignInToFollow = () => {
    closeSettingsSurface()
    openInlineSignInDialog({ returnTo: followIntentReturnTo(window.location) })
  }

  const accessSummary = isOpenDocument
    ? 'Open document (anyone with the link can edit)'
    : formatGeneralAccessLabel(generalAccess)

  return (
    <div className="bg-base-200 border-base-300 flex flex-col border-b">
      {identity ? (
        <>
          <div className="flex items-center gap-3 px-4 py-3">
            <Avatar
              face={{ ...identity, avatar_url: identity.avatar_url || identity.default_avatar_url }}
              alt={identity.full_name ?? undefined}
              clickable={false}
              size="sm"
              className="shrink-0"
            />
            <div className="min-w-0 flex-1">
              <p className="text-base-content/70 text-meta font-semibold">Owned by</p>
              <p className="text-base-content truncate text-sm font-medium">{identity.full_name}</p>
            </div>
          </div>
          <div className="border-base-300 border-t" />
        </>
      ) : null}
      <div className="flex flex-col px-4 py-2">
        <div className="flex min-h-11 items-center justify-between gap-3 py-2 sm:min-h-0">
          <div className="min-w-0">
            <p className="text-base-content text-sm font-medium">General access</p>
            <p className="text-base-content/60 text-meta">{accessSummary}</p>
          </div>
          <Button variant="quiet" className="shrink-0" onClick={handleOpenShare}>
            Open Share
          </Button>
        </div>

        {rows.showVisitorFollow ? (
          <div className="flex min-h-11 items-center justify-between gap-3 py-2 sm:min-h-0">
            <div className="min-w-0">
              <p className="text-base-content text-sm font-medium">Follow updates</p>
              <p className="text-base-content/60 text-meta">
                Get a daily digest when this document changes.
              </p>
            </div>
            <Button variant="quiet" className="shrink-0" onClick={handleSignInToFollow}>
              Sign in to follow
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  )
}
