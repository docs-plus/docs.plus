import Button from '@components/ui/Button'
import { formatCooldownDate } from '@hooks/useDocumentPeople'
import { openPadSurface } from '@services/padSurfaceOpener'
import { selectIsSignedIn, useAuthStore, useStore } from '@stores'
import {
  formatGeneralAccessLabel,
  isDocumentOwner,
  resolveEffectiveRole,
  resolveGeneralAccess,
  selectCallerUserId
} from '@utils/documentAccessPolicy'
import { twMerge } from '@utils/twMerge'

import {
  openRequestAccessDialog,
  resolveInPadAccessRequestState
} from './components/RequestAccessDialog'
import { getGeneralAccessIcon } from './utils/shareConfig'

const chipClassName =
  'rounded-field border-base-300 p-2 ml-4 flex shrink-0 whitespace-nowrap align-middle items-center justify-center border text-base-content/70 motion-safe:animate-[doc-region-in_180ms_ease-out_both]'

type Props = {
  onClick?: () => void
  className?: string
}

/** Single desktop header chip for restricted General access (`invite` / `comment` / `view`). */
export function DocumentAccessIndicator({ onClick, className }: Props) {
  const profileId = useAuthStore(selectCallerUserId)
  const isSignedIn = useAuthStore(selectIsSignedIn)
  const metadata = useStore((state) => state.settings.metadata)
  const generalAccess = resolveGeneralAccess(metadata)
  const isOwner = isDocumentOwner(metadata, profileId)
  const effectiveRole = resolveEffectiveRole(metadata, profileId)

  if (generalAccess === 'edit') return null

  const label = formatGeneralAccessLabel(generalAccess)
  const Icon = getGeneralAccessIcon(generalAccess)
  const handleClick = onClick ?? (isOwner ? () => openPadSurface('share') : undefined)
  const requestState = resolveInPadAccessRequestState({
    metadata,
    isSignedIn,
    effectiveRole,
    targetRole: 'edit'
  })

  const content = (
    <>
      <span aria-hidden className="flex">
        <Icon size={13} />
      </span>
      <span className="text-xs font-bold antialiased max-md:sr-only md:ml-2">{label}</span>
    </>
  )

  const chip = handleClick ? (
    <button
      type="button"
      onClick={handleClick}
      className={twMerge(
        chipClassName,
        'hover:bg-base-200 hover:text-base-content focus-visible:ring-primary cursor-pointer transition-colors focus-visible:ring-2 focus-visible:outline-none',
        className
      )}>
      {content}
    </button>
  ) : (
    <div className={twMerge(chipClassName, className)}>{content}</div>
  )

  if (requestState === 'hidden') return chip

  const cooldownUntil = metadata?.myAccessRequest?.cooldownUntil
  const cooldownTitle = cooldownUntil
    ? `You can request access again after ${formatCooldownDate(cooldownUntil)}.`
    : undefined

  return (
    <div className="flex shrink-0 items-center gap-2">
      {chip}
      {requestState === 'available' ? (
        <Button
          variant="quiet"
          size="sm"
          className="text-xs font-semibold whitespace-nowrap"
          onClick={() =>
            openRequestAccessDialog({
              slug: metadata.slug,
              documentId: metadata.documentId,
              requestedRole: 'edit'
            })
          }>
          Request edit access
        </Button>
      ) : requestState === 'pending' ? (
        <span className="text-base-content/60 text-xs font-medium whitespace-nowrap">
          Request sent
        </span>
      ) : (
        <span title={cooldownTitle} className="text-base-content/50 text-xs whitespace-nowrap">
          Request declined
        </span>
      )}
    </div>
  )
}
