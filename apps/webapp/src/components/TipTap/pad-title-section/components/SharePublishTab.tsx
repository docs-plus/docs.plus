import Button from '@components/ui/Button'
import { EmptyState } from '@components/ui/EmptyState'
import { ToggleRow } from '@components/ui/ToggleRow'
import { Icons } from '@icons'
import { twMerge } from '@utils/twMerge'

import { InlineQrPreview } from '../PresentQrCode'
import type { ShareAccessState, ShareDocumentState, ShareSurfaceVariant } from '../types'
import { SHARE_TARGETS } from '../utils/shareConfig'
import { LinkNameEditorRow } from './LinkNameEditorRow'

interface SharePublishTabProps {
  variant: ShareSurfaceVariant
  document: Pick<
    ShareDocumentState,
    'slug' | 'shareUrl' | 'title' | 'isOpenDocument' | 'canNativeShare' | 'nativeShare'
  >
  access: Pick<
    ShareAccessState,
    | 'general'
    | 'isOwner'
    | 'disableViewerExport'
    | 'allowVisitorCopy'
    | 'isUpdatingSettings'
    | 'updateSettings'
    | 'checkSlugAvailability'
    | 'renameSlug'
    | 'isRenamingSlug'
  >
  onPresentQr: () => void
  onChangeGeneralAccess: () => void
}

/** Publish tab shared by desktop SharePopover and mobile ShareSheet. */
export function SharePublishTab({
  variant,
  document,
  access,
  onPresentQr,
  onChangeGeneralAccess
}: SharePublishTabProps) {
  const isSheet = variant === 'sheet'

  if (access.general === 'invite') {
    return (
      <EmptyState
        icon={Icons.lock}
        title="This document is Invite only."
        body="QR codes and public sharing turn on when anyone with the link can open this document."
        action={
          access.isOwner ? (
            <Button variant="quiet" onClick={onChangeGeneralAccess}>
              Change General access
            </Button>
          ) : undefined
        }
      />
    )
  }

  const showOwnerPublishControls = access.isOwner && !document.isOpenDocument

  return (
    <div className="flex flex-col gap-4">
      <div
        className={twMerge(
          'flex items-center gap-4',
          isSheet ? 'flex-col text-center' : 'flex-row'
        )}>
        <div className={twMerge('shrink-0', isSheet ? 'w-44' : 'w-32')}>
          <InlineQrPreview value={document.shareUrl} onPresent={onPresentQr} />
        </div>
        <div
          className={twMerge(
            'flex min-w-0 flex-1 flex-col gap-2',
            isSheet ? 'items-center' : 'items-start'
          )}>
          <p className="text-base-content text-sm font-semibold">QR code</p>
          <p className="text-base-content/60 text-meta">
            Scan to open this document on any device.
          </p>
          <Button
            variant="cancel"
            size="sm"
            startIcon={Icons.fullscreen}
            className={isSheet ? 'min-h-11' : undefined}
            onClick={onPresentQr}>
            Present full screen
          </Button>
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <span id="share-send-link-label" className="text-base-content/70 text-meta font-semibold">
            Send link to…
          </span>
          {document.canNativeShare ? (
            <Button
              variant="quiet"
              startIcon={Icons.shareNative}
              onClick={document.nativeShare}
              className={isSheet ? 'min-h-11' : undefined}>
              More options
            </Button>
          ) : null}
        </div>
        <div
          role="group"
          aria-labelledby="share-send-link-label"
          className="grid grid-cols-2 gap-1 sm:grid-cols-3">
          {SHARE_TARGETS.map(({ label, icon: Icon, color, href, newTab }) => (
            <a
              key={label}
              href={href(encodeURIComponent(document.shareUrl), encodeURIComponent(document.title))}
              {...(newTab && { target: '_blank', rel: 'noopener noreferrer' })}
              className={twMerge(
                'rounded-field text-base-content/70 hover:bg-base-200 hover:text-base-content focus-visible:ring-primary flex items-center gap-2 px-2.5 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none',
                isSheet ? 'min-h-11' : 'min-h-10'
              )}>
              <Icon size={20} className={`shrink-0 ${color}`} aria-hidden />
              <span className="truncate">{label}</span>
              {newTab ? <span className="sr-only">(opens in new tab)</span> : null}
            </a>
          ))}
        </div>
      </div>

      {showOwnerPublishControls ? (
        <>
          <LinkNameEditorRow
            variant={variant}
            currentSlug={document.slug}
            isRenaming={access.isRenamingSlug}
            checkAvailability={access.checkSlugAvailability}
            onRename={access.renameSlug}
          />

          <div className="border-base-300 border-t pt-1">
            <ToggleRow
              label="Allow visitors to make a copy"
              description={
                access.disableViewerExport
                  ? 'Turned off while export, print, and copy are blocked in Sharing settings.'
                  : 'Copies only the document text. Chats and people are not copied.'
              }
              checked={!access.disableViewerExport && access.allowVisitorCopy}
              disabled={access.isUpdatingSettings || access.disableViewerExport}
              onChange={(checked) => access.updateSettings({ allowVisitorCopy: checked })}
              className="py-2"
            />
          </div>
        </>
      ) : null}
    </div>
  )
}
