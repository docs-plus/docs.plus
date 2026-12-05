import SharedCloseButton from '@components/ui/CloseButton'
import { headingChat } from '@services/headingChat'

type Props = {
  className?: string
}

export const CloseButton = ({ className }: Props) => {
  return (
    <SharedCloseButton
      onClick={() => headingChat.close('interactive')}
      className={className}
      aria-label="Close chat"
      tooltip="Close chat"
    />
  )
}
