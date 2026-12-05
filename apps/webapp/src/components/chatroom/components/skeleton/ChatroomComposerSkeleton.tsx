import type { ChatroomVariant } from '@components/chatroom/types/chatroom.types'
import { twMerge } from '@utils/twMerge'

type Props = {
  variant?: keyof ChatroomVariant
  className?: string
}

/** Mirrors ComposerBar's input row. The field paints no box, so only its placeholder is a bone. */
export const ChatroomComposerSkeleton = ({ variant = 'desktop', className }: Props) => {
  const isDesktop = variant === 'desktop'
  const buttonBoneClass = twMerge(
    'skeleton rounded-field shrink-0',
    isDesktop ? 'size-8' : 'size-11'
  )

  return (
    <div
      className={twMerge(
        'channel-composer w-full',
        isDesktop &&
          'm-auto w-[98%] group-data-[chat-layout=full]/chat:w-full group-data-[chat-layout=full]/chat:max-w-[52rem] group-data-[chat-layout=full]/chat:px-3',
        className
      )}
      role="status"
      aria-busy="true"
      aria-label="Loading composer">
      <div
        className={twMerge(
          'flex flex-col overflow-hidden',
          isDesktop
            ? 'border-base-300 bg-base-200 rounded-field mb-2 border'
            : 'composer-bar--mobile border-base-300 bg-base-200 border-t'
        )}>
        <div
          className={twMerge(
            'flex w-full items-center',
            isDesktop ? 'gap-1.5 px-3 py-2' : 'min-h-11 gap-1 px-3 py-2'
          )}>
          <div className={buttonBoneClass} />
          <div className={twMerge('flex min-w-0 flex-1 items-center', isDesktop ? 'h-8' : 'h-11')}>
            <div className="skeleton h-4 w-32" />
          </div>
          <div
            className={twMerge(
              'flex shrink-0 items-center sm:gap-1.5',
              isDesktop ? 'gap-1' : 'gap-0.5'
            )}>
            <div className={buttonBoneClass} />
            <div className={buttonBoneClass} />
          </div>
        </div>
      </div>
    </div>
  )
}
