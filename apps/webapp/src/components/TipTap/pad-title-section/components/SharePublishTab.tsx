import Button from '@components/ui/Button'
import { EmptyState } from '@components/ui/EmptyState'
import { ListGroupLabel } from '@components/ui/ListGroupLabel'
import { ToggleRow } from '@components/ui/ToggleRow'
import { Icons } from '@icons'
import { formatGeneralAccessShortLabel } from '@utils/documentAccessPolicy'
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
        className="rounded-box border-base-300 bg-base-200/40 border"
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
  const displayUrl = document.shareUrl.replace(/^https?:\/\//, '')

  return (
    <div className="flex flex-col gap-4">
      <section className="rounded-box border-base-300 bg-base-100 overflow-hidden border">
        <div
          className={twMerge(
            'bg-base-200/60 flex p-3.5',
            isSheet
              ? 'flex-col items-start gap-3 min-[375px]:flex-row'
              : 'flex-row items-center gap-3.5'
          )}>
          <div
            className={twMerge(
              'rounded-box border-base-300 aspect-square shrink-0 self-start border bg-[var(--qr-plate)] p-1',
              isSheet ? 'w-[104px]' : 'w-[120px]'
            )}>
            <InlineQrPreview value={document.shareUrl} onPresent={onPresentQr} />
          </div>
          <div className="flex min-w-0 flex-1 flex-col justify-between gap-2.5 self-stretch py-0.5">
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between gap-2">
                <p className="text-base-content text-sm font-semibold">QR code</p>
                <span className="badge badge-sm badge-soft shrink-0">
                  {formatGeneralAccessShortLabel(access.general)}
                </span>
              </div>
              <p className="text-base-content/60 text-meta">
                Scan to open this document on any device.
              </p>
            </div>
            <Button
              variant="cancel"
              size="sm"
              startIcon={Icons.fullscreen}
              className={twMerge('self-start', isSheet && 'min-h-11')}
              onClick={onPresentQr}>
              Present full screen
            </Button>
          </div>
        </div>

        {showOwnerPublishControls ? (
          <LinkNameEditorRow
            variant={variant}
            currentSlug={document.slug}
            isRenaming={access.isRenamingSlug}
            checkAvailability={access.checkSlugAvailability}
            onRename={access.renameSlug}
          />
        ) : (
          <div className="border-base-300 bg-base-100 flex items-center gap-2 border-t px-3.5 py-2.5">
            <Icons.link size={14} className="text-base-content/50 shrink-0" aria-hidden />
            <p
              title={displayUrl}
              className="text-base-content/70 min-w-0 flex-1 truncate font-mono text-xs select-all">
              {displayUrl}
            </p>
          </div>
        )}
      </section>

      <section className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <ListGroupLabel as="h3" id="share-send-link-label">
            Send link to…
          </ListGroupLabel>
          {!isSheet && document.canNativeShare ? (
            <Button variant="quiet" onClick={document.nativeShare}>
              More options
            </Button>
          ) : null}
        </div>
        <div
          role="group"
          aria-labelledby="share-send-link-label"
          className={twMerge('grid gap-2', isSheet ? 'grid-cols-2' : 'grid-cols-3')}>
          {SHARE_TARGETS.map(({ label, icon: Icon, color, href, newTab }) => (
            <a
              key={label}
              href={href(encodeURIComponent(document.shareUrl), encodeURIComponent(document.title))}
              {...(newTab && { target: '_blank', rel: 'noopener noreferrer' })}
              className={twMerge(
                'rounded-field border-base-300 bg-base-100 text-base-content/70 hover:bg-base-200 hover:text-base-content focus-visible:ring-primary flex min-w-0 items-center gap-2.5 border px-3 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none',
                isSheet ? 'min-h-11' : 'min-h-10'
              )}>
              <Icon size={18} className={`shrink-0 ${color}`} aria-hidden />
              <span className="truncate">{label}</span>
              {newTab ? <span className="sr-only">(opens in new tab)</span> : null}
            </a>
          ))}
        </div>
      </section>

      {showOwnerPublishControls ? (
        <div
          className={twMerge(
            'rounded-box border-base-300 border px-3.5',
            access.disableViewerExport ? 'bg-base-200/40' : 'bg-base-100'
          )}>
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
            className="py-3"
          />
        </div>
      ) : null}
    </div>
  )
}
