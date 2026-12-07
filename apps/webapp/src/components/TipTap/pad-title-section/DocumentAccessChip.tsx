import { Icons } from '@icons'
import { useStore } from '@stores'
import { resolveGeneralAccess } from '@utils/documentAccessPolicy'
import { twMerge } from '@utils/twMerge'
import type { ComponentType } from 'react'

const chipClassName =
  'rounded-field border-base-300 p-2 ml-4 flex align-middle items-center justify-center border text-base-content/70 motion-safe:animate-[doc-region-in_180ms_ease-out_both]'

type ChipIcon = ComponentType<{ size?: number; className?: string }>

/** Store-driven pad title chip for Invite only / Can comment / Can view (no WS listeners). */
export function DocumentAccessChip({
  visible,
  label,
  Icon,
  onClick,
  className
}: {
  visible: boolean
  label: string
  Icon: ChipIcon
  onClick?: () => void
  className?: string
}) {
  if (!visible) return null

  const content = (
    <>
      <span aria-hidden className="flex">
        <Icon size={13} />
      </span>
      {/* Phones hide the label visually when rendered inline but still announce the access state. */}
      <span className="sr-only text-xs font-bold antialiased sm:not-sr-only sm:ml-2">{label}</span>
    </>
  )

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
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

export function PrivateIndicator({
  onClick,
  className
}: {
  onClick?: () => void
  className?: string
}) {
  const generalAccess = useStore((state) => resolveGeneralAccess(state.settings.metadata))
  return (
    <DocumentAccessChip
      visible={generalAccess === 'invite'}
      label="Invite only"
      Icon={Icons.lock}
      onClick={onClick}
      className={className}
    />
  )
}

export function ReadOnlyIndicator({
  onClick,
  className
}: {
  onClick?: () => void
  className?: string
}) {
  const generalAccess = useStore((state) => resolveGeneralAccess(state.settings.metadata))
  const isView = generalAccess === 'view'
  const isComment = generalAccess === 'comment'
  const visible = isView || isComment

  return (
    <DocumentAccessChip
      visible={visible}
      label={isView ? 'Anyone with the link can view' : 'Anyone with the link can comment'}
      Icon={isView ? Icons.eye : Icons.comment}
      onClick={onClick}
      className={className}
    />
  )
}
