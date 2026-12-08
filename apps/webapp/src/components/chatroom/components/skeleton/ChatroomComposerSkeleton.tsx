import type { ChatroomVariant } from '@components/chatroom/types/chatroom.types'
import { Icons } from '@icons'
import { twMerge } from '@utils/twMerge'

type Props = {
  variant?: keyof ChatroomVariant
  className?: string
}

/**
 * Mirrors ComposerBar pixel-for-pixel: static action icons stay real muted frame
 * (never chunky grey blocks), and only the placeholder text renders as a bone.
 */
export const ChatroomComposerSkeleton = ({ variant = 'desktop', className }: Props) => {
  const isDesktop = variant === 'desktop'
  const iconSize = isDesktop ? 18 : 20
  const slotClass = twMerge(
    'text-base-content/30 inline-flex shrink-0 items-center justify-center',
    isDesktop ? 'size-8' : 'size-11'
  )

  return (
    <div
      className={twMerge('w-full', className)}
      role="status"
      aria-busy="true"
      aria-label="Loading composer">
      <div
        className={twMerge(
          'flex flex-col overflow-hidden',
          isDesktop
            ? 'border-base-300 bg-base-200 rounded-field border'
            : 'composer-bar--mobile border-base-300 bg-base-200 border-t'
        )}>
        <div
          className={twMerge(
            'flex w-full items-center',
            isDesktop ? 'gap-1.5 px-3 py-2' : 'min-h-11 gap-1 px-3 py-2'
          )}>
          <span className={slotClass} aria-hidden="true">
            <Icons.plus size={iconSize} className="stroke-[1.75]" />
          </span>
          <div className={twMerge('flex min-w-0 flex-1 items-center', isDesktop ? 'h-8' : 'h-11')}>
            <div className="skeleton h-3.5 w-36 max-w-[60%]" />
          </div>
          <div
            className={twMerge(
              'flex shrink-0 items-center sm:gap-1.5',
              isDesktop ? 'gap-1' : 'gap-0.5'
            )}
            aria-hidden="true">
            <span className={slotClass}>
              <Icons.emoji size={iconSize} className="stroke-[1.75]" />
            </span>
            <span className={slotClass}>
              <Icons.mic size={iconSize} className="stroke-[1.75]" />
            </span>
          </div>
        </div>
      </div>
    </div>
  )
}
