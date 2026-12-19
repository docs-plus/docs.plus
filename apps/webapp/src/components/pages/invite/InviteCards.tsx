import SignInForm from '@components/auth/SignInForm'
import { PageCard, PageCardIdentity, PageCardIdentityRow } from '@components/PageCard'
import { Avatar } from '@components/ui/Avatar'
import { Banner } from '@components/ui/Banner'
import Button from '@components/ui/Button'
import { type FaceSource, resolveDisplayName } from '@utils/avatarFace'
import type { ReactNode } from 'react'

import type { InvitePreviewData } from './types'

/** Pure security predicate: email-mismatch claim is only allowed for non-transfer, non-full invites. */
export function canClaimEmailMismatch(
  preview: Pick<InvitePreviewData, 'kind' | 'allowMismatchClaim' | 'role'>
): boolean {
  return (
    preview.kind !== 'transfer' && preview.allowMismatchClaim !== false && preview.role !== 'full'
  )
}

const EmEmail = ({ children }: { children: string }) => (
  <b className="text-base-content font-semibold [overflow-wrap:anywhere]">{children}</b>
)

const InviteNote = ({ note }: { note?: string | null }) =>
  note?.trim() ? (
    <p className="border-base-300 text-base-content/70 border-l-2 pl-3 text-sm [overflow-wrap:anywhere]">
      {note}
    </p>
  ) : null

export function InviteEmailMismatchCard({
  preview,
  roleLabel,
  currentEmail,
  actionError,
  switchBusy,
  redeemBusy,
  onSwitchAccount,
  onContinue,
  actions
}: {
  preview: InvitePreviewData
  roleLabel: string
  currentEmail: string
  actionError: string | null
  switchBusy: boolean
  redeemBusy: boolean
  onSwitchAccount: () => void
  onContinue: () => void
  actions: ReactNode
}) {
  const invitedEmail = preview.email ?? ''
  const isTransfer = preview.kind === 'transfer'
  const canClaimWithMismatch = canClaimEmailMismatch(preview)

  return (
    <PageCard
      title={
        isTransfer
          ? 'Sign in with the recipient email'
          : canClaimWithMismatch
            ? 'Accept with a different account?'
            : 'Sign in with the invited email'
      }
      description={
        isTransfer ? (
          <>
            This ownership transfer was sent to <EmEmail>{invitedEmail}</EmEmail>, but you&apos;re
            signed in as <EmEmail>{currentEmail}</EmEmail>. Sign in as{' '}
            <EmEmail>{invitedEmail}</EmEmail> to accept.
          </>
        ) : canClaimWithMismatch ? (
          <>
            This invite was sent to <EmEmail>{invitedEmail}</EmEmail>, but you&apos;re signed in as{' '}
            <EmEmail>{currentEmail}</EmEmail>.
          </>
        ) : (
          <>
            This Full access invite was sent to <EmEmail>{invitedEmail}</EmEmail>, but you&apos;re
            signed in as <EmEmail>{currentEmail}</EmEmail>. Sign in as{' '}
            <EmEmail>{invitedEmail}</EmEmail> to accept.
          </>
        )
      }
      actions={actions}>
      <PageCardIdentity>
        <PageCardIdentityRow
          name={<span className="[overflow-wrap:anywhere]">{preview.title}</span>}
          meta={
            isTransfer
              ? `Ownership transfer · From ${preview.inviterName}`
              : `Role: ${roleLabel} · Invited by ${preview.inviterName}`
          }
        />
      </PageCardIdentity>
      <InviteNote note={preview.note} />
      {actionError ? <Banner tone="error">{actionError}</Banner> : null}
      <div className="flex flex-col gap-2">
        <Button
          type="button"
          variant="primary"
          shape="block"
          loading={switchBusy}
          disabled={switchBusy || redeemBusy}
          onClick={onSwitchAccount}>
          Switch account
        </Button>
        {canClaimWithMismatch ? (
          <Button
            type="button"
            variant="cancel"
            shape="block"
            loading={redeemBusy}
            disabled={switchBusy || redeemBusy}
            onClick={onContinue}>
            Continue as {currentEmail}
          </Button>
        ) : null}
      </div>
    </PageCard>
  )
}

export function InviteReadyCard({
  preview,
  roleLabel,
  isSignedInAccount,
  selectAccount,
  profile,
  currentEmail,
  actionError,
  redeemBusy,
  declineBusy,
  onBeforeEmailSignIn,
  onJoin,
  onDecline,
  actions
}: {
  preview: InvitePreviewData
  roleLabel: string
  isSignedInAccount: boolean
  selectAccount: boolean
  profile: FaceSource | null
  currentEmail: string
  actionError: string | null
  redeemBusy: boolean
  declineBusy: boolean
  onBeforeEmailSignIn: () => void
  onJoin: () => void
  onDecline: () => void
  actions: ReactNode
}) {
  const isTransfer = preview.kind === 'transfer'
  const title = (
    <span className="[overflow-wrap:anywhere]">
      {isTransfer
        ? `${preview.inviterName} wants to transfer ownership of ${preview.title} to you`
        : `${preview.inviterName} invited you to ${preview.title}`}
    </span>
  )
  const transferDescription = `You will become the document owner, and ${preview.inviterName} will keep Full access.`

  if (!isSignedInAccount) {
    return (
      <PageCard
        title={title}
        description={isTransfer ? transferDescription : `Role: ${roleLabel}`}
        actions={actions}>
        <InviteNote note={preview.note} />
        <SignInForm
          returnTo="/invite"
          initialEmail={
            preview.kind === 'email' || preview.kind === 'transfer' ? preview.email : undefined
          }
          promptSelectAccount={selectAccount}
          hideRememberedAccount
          onBeforeEmailSignIn={onBeforeEmailSignIn}
          sentFollowUpText={
            isTransfer
              ? 'After you sign in, you will return here to review the ownership transfer.'
              : 'After you sign in, you will return here to join the document.'
          }>
          {({ sent, title: sentTitle, description, body, back }) => (
            <div className="flex flex-col gap-4" role={sent ? 'status' : undefined}>
              {sent ? (
                <div className="flex flex-col gap-1">
                  <h2 className="text-base-content text-base font-semibold">{sentTitle}</h2>
                  {description ? (
                    <p className="text-base-content/70 text-sm">{description}</p>
                  ) : null}
                </div>
              ) : null}
              {body}
              {back ? <div className="self-start">{back}</div> : null}
            </div>
          )}
        </SignInForm>
      </PageCard>
    )
  }

  return (
    <PageCard
      title={title}
      description={isTransfer ? transferDescription : `You're invited as ${roleLabel}`}
      actions={actions}>
      <PageCardIdentity>
        <PageCardIdentityRow
          leading={<Avatar face={profile} size="md" clickable={false} edge="none" />}
          name={resolveDisplayName(profile) ?? currentEmail}
          meta={currentEmail || undefined}
        />
      </PageCardIdentity>
      <InviteNote note={preview.note} />
      {actionError ? <Banner tone="error">{actionError}</Banner> : null}
      <div className="flex flex-col gap-2">
        <Button
          type="button"
          variant="primary"
          shape="block"
          loading={redeemBusy}
          disabled={redeemBusy || declineBusy}
          onClick={onJoin}>
          {isTransfer ? 'Accept ownership' : 'Join document'}
        </Button>
        {isTransfer ? (
          <Button
            type="button"
            variant="cancel"
            shape="block"
            loading={declineBusy}
            disabled={redeemBusy || declineBusy}
            onClick={onDecline}>
            Decline
          </Button>
        ) : null}
      </div>
    </PageCard>
  )
}
