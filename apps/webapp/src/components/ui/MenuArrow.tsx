import { Icons } from '@icons'
import { twMerge } from '@utils/twMerge'

/** The one menu arrow of the pad header and toolbar. A disabled trigger keeps its own ink. */
export function MenuArrow({ className }: { className?: string }) {
  return (
    <Icons.chevronDown
      size={14}
      className={twMerge('text-base-content/60 shrink-0 in-disabled:text-inherit', className)}
      aria-hidden
    />
  )
}
