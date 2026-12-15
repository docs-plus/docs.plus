import { Banner } from '@components/ui/Banner'
import Button from '@components/ui/Button'
import { Icons } from '@icons'
import { openInlineSignInDialog } from '@utils/openInlineSignInDialog'
import { getNeedsAuthCopy } from '@utils/providerCollabStatus'
import { twMerge } from '@utils/twMerge'

// Full sheet width: `--pad-sheet-max-width` is the sheet's max width. `100vw - 2rem` keeps a 16px
// end gap on the phone pad, which has no end padding. It is an alert: edits stop saving until sign-in.
const SessionExpiredBanner = ({ className }: { className?: string }) => {
  const { banner } = getNeedsAuthCopy()

  return (
    <Banner
      tone="warning"
      role="alert"
      icon={Icons.cloudOff}
      className={twMerge(
        'sticky top-0 z-10 my-4 w-full max-w-[min(var(--pad-sheet-max-width),calc(100vw-2rem))]',
        className
      )}
      actions={
        <Button variant="quiet" onClick={() => openInlineSignInDialog()}>
          Sign in
        </Button>
      }>
      <span>{banner}</span>
    </Banner>
  )
}

export default SessionExpiredBanner
