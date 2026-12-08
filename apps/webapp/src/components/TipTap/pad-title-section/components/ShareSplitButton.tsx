import { shareOpenRequest } from '@components/TipTap/popoverOpenRequest'
import { ContextMenuRow, MenuItem } from '@components/ui/ContextMenu'
import { DropdownMenu } from '@components/ui/DropdownMenu'
import {
  Popover,
  PopoverContent,
  popoverPanelClassName,
  PopoverTrigger
} from '@components/ui/Popover'
import useCopyToClipboard from '@hooks/useCopyToClipboard'
import { Icons } from '@icons'
import { padUrl } from '@services/padUrl'
import { selectDocumentId, useAuthStore, useStore } from '@stores'
import { useQueryClient } from '@tanstack/react-query'
import {
  canManageDocumentAccess,
  resolveEffectiveRole,
  resolveGeneralAccess,
  selectCallerUserId
} from '@utils/documentAccessPolicy'
import { plainTitle } from '@utils/titleWrite'
import { twMerge } from '@utils/twMerge'
import React, { useRef, useState } from 'react'

import { copyOrCreateDocumentInviteLink } from '../hooks/useDocumentInvites'
import { PresentQrCodeDialog } from '../PresentQrCode'
import SharePopover from '../SharePopover'

/**
 * Self-contained desktop Share split button (`Share` popover + `▾` quick actions + QR dialog).
 * Avoids daisyUI `.join` because `DropdownMenu`'s portal mounts sibling nodes when open.
 */
export function ShareSplitButton() {
  const queryClient = useQueryClient()
  const profileId = useAuthStore(selectCallerUserId)
  const documentId = useStore(selectDocumentId)
  const hasOwner = useStore((state) => Boolean(state.settings.metadata?.ownerId))
  const generalAccess = useStore((state) => resolveGeneralAccess(state.settings.metadata))
  const effectiveRole = useStore((state) =>
    resolveEffectiveRole(state.settings.metadata, profileId)
  )
  const rawTitle = useStore((state) => state.settings.metadata?.title || '')

  const [isShareOpen, setShareOpen] = useState(false)
  const [isQuickMenuOpen, setQuickMenuOpen] = useState(false)
  const [isQrPresentOpen, setQrPresentOpen] = useState(false)
  const shareButtonRef = useRef<HTMLButtonElement>(null)
  const { copy } = useCopyToClipboard({ successMessage: 'Link copied!' })

  const canManageAccess = Boolean(documentId && hasOwner) && canManageDocumentAccess(effectiveRole)
  const isPublic = generalAccess !== 'invite'
  const showQuickInviteCopy = generalAccess === 'invite' && canManageAccess
  const shareUrl = padUrl.link({ kind: 'document' })
  const documentTitle = plainTitle(rawTitle) || 'Untitled'

  const handleQuickMenuOpenChange = (open: boolean) => {
    setQuickMenuOpen(open)
    if (open) setShareOpen(false)
  }

  const handleQuickCopyInviteLink = () => {
    void copyOrCreateDocumentInviteLink(queryClient, {
      documentId,
      generalAccess
    })
  }

  return (
    <>
      <div className="bg-primary text-primary-content rounded-field inline-flex h-8 shrink-0 items-stretch">
        <Popover placement="bottom-end" open={isShareOpen} onOpenChange={setShareOpen}>
          <shareOpenRequest.Listener />
          <PopoverTrigger asChild>
            <button
              ref={shareButtonRef}
              type="button"
              aria-expanded={isShareOpen}
              onClick={() => setShareOpen(!isShareOpen)}
              className={twMerge(
                'rounded-l-field focus-visible:ring-primary focus-visible:ring-offset-base-100 inline-flex cursor-pointer items-center gap-1.5 px-3 text-sm font-medium transition-colors focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none',
                isShareOpen
                  ? 'bg-primary-content/15'
                  : 'hover:bg-primary-content/10 active:bg-primary-content/15'
              )}>
              <Icons.share size={16} aria-hidden />
              <span>Share</span>
            </button>
          </PopoverTrigger>
          <PopoverContent className={twMerge(popoverPanelClassName, 'w-[28rem]')}>
            <SharePopover
              onClose={() => setShareOpen(false)}
              onPresentQr={() => setQrPresentOpen(true)}
            />
          </PopoverContent>
        </Popover>

        <span aria-hidden className="bg-primary-content/25 my-1.5 w-px shrink-0" />

        <DropdownMenu
          placement="bottom-end"
          onOpenChange={handleQuickMenuOpenChange}
          trigger={({ ref, getProps }) => (
            <button
              ref={ref}
              type="button"
              aria-label="More share options"
              {...getProps()}
              className={twMerge(
                'rounded-r-field focus-visible:ring-primary focus-visible:ring-offset-base-100 inline-flex cursor-pointer items-center justify-center px-2 transition-colors focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none',
                isQuickMenuOpen
                  ? 'bg-primary-content/15'
                  : 'hover:bg-primary-content/10 active:bg-primary-content/15'
              )}>
              <Icons.chevronDown
                size={15}
                aria-hidden
                className={twMerge(
                  'transition-transform duration-150',
                  isQuickMenuOpen && 'rotate-180'
                )}
              />
            </button>
          )}>
          <MenuItem onClick={() => copy(shareUrl)}>
            <ContextMenuRow icon={<Icons.copy size={16} />}>Copy link</ContextMenuRow>
          </MenuItem>
          {showQuickInviteCopy ? (
            <MenuItem onClick={handleQuickCopyInviteLink}>
              <ContextMenuRow icon={<Icons.link size={16} />}>Copy invite link</ContextMenuRow>
            </MenuItem>
          ) : null}
          {isPublic ? (
            <MenuItem onClick={() => setQrPresentOpen(true)}>
              <ContextMenuRow icon={<Icons.qrCode size={16} />}>Show QR code</ContextMenuRow>
            </MenuItem>
          ) : null}
        </DropdownMenu>
      </div>

      {/* Hosted here so closing SharePopover or the quick menu never unmounts the dialog. */}
      {isPublic ? (
        <PresentQrCodeDialog
          open={isQrPresentOpen}
          onOpenChange={setQrPresentOpen}
          value={shareUrl}
          title={documentTitle}
          returnFocusRef={shareButtonRef}
        />
      ) : null}
    </>
  )
}
