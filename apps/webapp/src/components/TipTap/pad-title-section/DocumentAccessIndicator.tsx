import { shareOpenRequest } from '@components/TipTap/popoverOpenRequest'
import { useAuthStore, useStore } from '@stores'
import {
  formatGeneralAccessLabel,
  isDocumentOwner,
  resolveGeneralAccess,
  selectCallerUserId
} from '@utils/documentAccessPolicy'
import { twMerge } from '@utils/twMerge'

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
  const generalAccess = useStore((state) => resolveGeneralAccess(state.settings.metadata))
  const isOwner = useStore((state) => isDocumentOwner(state.settings.metadata, profileId))

  if (generalAccess === 'edit') return null

  const label = formatGeneralAccessLabel(generalAccess)
  const Icon = getGeneralAccessIcon(generalAccess)
  const handleClick = onClick ?? (isOwner ? () => shareOpenRequest.request() : undefined)

  const content = (
    <>
      <span aria-hidden className="flex">
        <Icon size={13} />
      </span>
      <span className="ml-2 text-xs font-bold antialiased">{label}</span>
    </>
  )

  if (handleClick) {
    return (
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
    )
  }

  return <div className={twMerge(chipClassName, className)}>{content}</div>
}
