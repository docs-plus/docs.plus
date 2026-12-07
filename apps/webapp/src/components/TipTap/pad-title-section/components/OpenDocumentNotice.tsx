import useDuplicateDocument from '@components/settings/hooks/useDuplicateDocument'
import { Banner } from '@components/ui/Banner'
import Button from '@components/ui/Button'
import { selectIsSignedIn, useAuthStore } from '@stores'
import { selectCallerUserId } from '@utils/documentAccessPolicy'
import { openInlineSignInDialog } from '@utils/openInlineSignInDialog'

interface OpenDocumentNoticeProps {
  documentId: string
  title: string
  onBeforeSignIn?: () => void
}

/** Notice for ownerless Open documents, offering the existing duplicate flow to own a copy. */
export function OpenDocumentNotice({ documentId, title, onBeforeSignIn }: OpenDocumentNoticeProps) {
  const isSignedIn = useAuthStore(selectIsSignedIn)
  const callerUserId = useAuthStore(selectCallerUserId)
  const { duplicate, isPending } = useDuplicateDocument(callerUserId)

  const handleMakeCopy = () => {
    if (!isSignedIn) {
      onBeforeSignIn?.()
      openInlineSignInDialog()
      return
    }
    duplicate({ documentId, name: title || 'Untitled' })
  }

  return (
    <Banner tone="info" role="note" title="Open document (no owner)">
      <p className="text-meta text-base-content/70">
        Anyone with the link can edit this document. Make a copy to own it and manage who has
        access.
      </p>
      <div className="pt-1.5">
        <Button
          variant="primary"
          size="sm"
          loading={isPending}
          onClick={handleMakeCopy}
          className="min-h-10 sm:min-h-8">
          Make a copy to own
        </Button>
      </div>
    </Banner>
  )
}
