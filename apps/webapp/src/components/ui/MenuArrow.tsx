import { Icons } from '@icons'
import { twMerge } from '@utils/twMerge'

/** A disabled trigger keeps its own ink. */
export const menuArrowClassName = 'text-base-content/60 shrink-0 in-disabled:text-inherit'

/** The one menu arrow of the pad header and toolbar. */
export function MenuArrow({ className }: { className?: string }) {
  return (
    <Icons.chevronDown size={14} className={twMerge(menuArrowClassName, className)} aria-hidden />
  )
}
