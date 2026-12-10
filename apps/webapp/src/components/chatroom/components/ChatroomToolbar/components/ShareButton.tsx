import { useOptionalChatroomContext } from '@components/chatroom/chatroomContextBase'
import Button from '@components/ui/Button'
import CopyButton, { CopyButtonSize } from '@components/ui/CopyButton'
import useCopyToClipboard from '@hooks/useCopyToClipboard'
import { Icons } from '@icons'
import { padUrl } from '@services/padUrl'
import { selectDockedHeadingId, useChatWindowsStore } from '@stores'
import { twMerge } from '@utils/twMerge'
import { useMemo } from 'react'

type Props = {
  className?: string
  size?: CopyButtonSize
  iconSize?: number
  successMessage?: string
  errorMessage?: string
  /** Always copy the channel URL directly (Full Chat `🔗` action) instead of OS share sheet. */
  copyOnly?: boolean
  tooltip?: string
}

export const ShareButton = ({
  className,
  size = 'sm',
  iconSize,
  successMessage = 'Channel link copied',
  errorMessage = 'Failed to copy URL',
  copyOnly = false,
  tooltip
}: Props) => {
  const chatroomCtx = useOptionalChatroomContext()
  const dockedHeadingId = useChatWindowsStore(selectDockedHeadingId)
  const headingId = chatroomCtx?.headingId || dockedHeadingId

  const chatRoomUrl = useMemo(() => {
    if (!headingId) return ''
    return padUrl.link({ kind: 'chat', linkId: headingId })
  }, [headingId])
  const { copy } = useCopyToClipboard({ successMessage, errorMessage })

  if (!chatRoomUrl) return null

  // Open the OS share sheet where the browser has a share sheet; copy elsewhere.
  if (!copyOnly && typeof navigator.share === 'function') {
    const share = () => {
      navigator.share({ url: chatRoomUrl, title: document.title }).catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return
        void copy(chatRoomUrl)
      })
    }
    return (
      <Button
        variant="ghost"
        shape="square"
        size={size}
        startIcon={Icons.shareNative}
        iconSize={iconSize}
        tooltip={tooltip ?? 'Share link'}
        aria-label={tooltip ?? 'Share link'}
        onClick={share}
        className={twMerge(
          'text-base-content/70 hover:text-base-content hover:bg-base-300 focus-visible:ring-primary focus-visible:ring-2 focus-visible:outline-none [&_svg]:stroke-[1.75]',
          className
        )}
      />
    )
  }

  return (
    <CopyButton
      text={chatRoomUrl}
      size={size}
      iconSize={iconSize}
      variant="ghost"
      square
      icon={Icons.link}
      className={twMerge(
        'text-base-content/70 hover:text-base-content hover:bg-base-300 focus-visible:ring-primary focus-visible:ring-2 focus-visible:outline-none',
        className
      )}
      tooltip={tooltip ?? (copyOnly ? 'Copy channel link' : 'Copy link')}
      successMessage={successMessage}
      errorMessage={errorMessage}
    />
  )
}
