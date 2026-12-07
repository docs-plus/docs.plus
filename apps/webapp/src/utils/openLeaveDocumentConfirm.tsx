import { openConfirmDialog } from '@components/ui/dialogs/ConfirmDialog'

/** Confirms revoking the caller's own shared grant; consequence copy depends on general access. */
export function openLeaveDocumentConfirm(args: {
  title?: string
  isInviteOnly: boolean
  onConfirm: () => void | Promise<unknown>
}): void {
  openConfirmDialog({
    title: args.title ? (
      <>
        Leave <bdi>{args.title}</bdi>?
      </>
    ) : (
      'Leave document?'
    ),
    body: args.isInviteOnly
      ? 'This document is Invite only. You will lose access right away and will need a new invite to open it again.'
      : 'This removes your shared role on this document. You can still open it with the link using its general access level.',
    confirmLabel: 'Leave document',
    tone: 'danger',
    waitForConfirm: true,
    onConfirm: args.onConfirm
  })
}
