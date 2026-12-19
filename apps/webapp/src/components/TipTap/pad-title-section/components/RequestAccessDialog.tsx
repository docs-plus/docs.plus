import * as toast from '@components/toast'
import { Banner } from '@components/ui/Banner'
import Button from '@components/ui/Button'
import { DialogActions, ModalBody, ModalDescription, ModalHeading } from '@components/ui/Dialog'
import Textarea from '@components/ui/Textarea'
import {
  classifyAccessRequestError,
  formatCooldownDate,
  isCooldownActive,
  submitDocumentAccessRequest
} from '@hooks/useDocumentPeople'
import { useStore } from '@stores'
import {
  canEditDocument,
  canRoleComment,
  type DocumentEffectiveRole
} from '@utils/documentAccessPolicy'
import type { DocumentAccessRequestRole, DocumentMetadata } from '@utils/fetchDocument'
import { patchOpenPadMetadata } from '@utils/openPadMetadata'
import { createElement, type FormEvent, useState } from 'react'

export type InPadAccessRequestState = 'hidden' | 'available' | 'pending' | 'cooldown'

/** Resolves whether a signed-in read-only reader sees a request CTA, pending badge, or cooldown. */
export function resolveInPadAccessRequestState(args: {
  metadata: Pick<DocumentMetadata, 'ownerId' | 'slug' | 'myAccessRequest'> | undefined | null
  isSignedIn: boolean
  effectiveRole: DocumentEffectiveRole
  targetRole: 'edit' | 'comment'
  nowMs?: number
}): InPadAccessRequestState {
  const { metadata, isSignedIn, effectiveRole, targetRole, nowMs } = args
  if (!isSignedIn || !metadata?.ownerId || !metadata?.slug) return 'hidden'
  if (targetRole === 'edit' && canEditDocument(effectiveRole)) return 'hidden'
  if (targetRole === 'comment' && canRoleComment(effectiveRole)) return 'hidden'

  const current = metadata.myAccessRequest
  if (current?.status === 'pending') return 'pending'
  if (current?.status === 'declined' && isCooldownActive(current.cooldownUntil, nowMs)) {
    return 'cooldown'
  }
  return 'available'
}

interface RequestAccessDialogBodyProps {
  slug: string
  documentId?: string
  requestedRole: DocumentAccessRequestRole
}

function RequestAccessDialogBody({
  slug,
  documentId,
  requestedRole
}: RequestAccessDialogBodyProps) {
  const closeDialog = useStore((state) => state.closeDialog)
  const [message, setMessage] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const isCommentRequest = requestedRole === 'comment'
  const heading = isCommentRequest ? 'Ask to comment' : 'Request edit access'
  const description = isCommentRequest
    ? 'Send an access request to the owner or a full-access member to comment on this document.'
    : 'Send an access request to the owner or a full-access member to edit this document.'

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (submitting) return
    setSubmitting(true)
    setErrorMessage(null)

    const writeMyAccessRequest = (next: NonNullable<DocumentMetadata['myAccessRequest']>) => {
      const targetId = documentId ?? useStore.getState().settings.metadata?.documentId
      if (targetId) patchOpenPadMetadata(targetId, { myAccessRequest: next })
    }

    try {
      await submitDocumentAccessRequest({ slug, requestedRole, message })
      writeMyAccessRequest({
        status: 'pending',
        requestedRole,
        cooldownUntil: null
      })
      toast.Success('Access request sent')
      closeDialog()
    } catch (error) {
      const classified = classifyAccessRequestError(error)
      switch (classified.kind) {
        case 'already-pending':
          writeMyAccessRequest({
            status: 'pending',
            requestedRole,
            cooldownUntil: null
          })
          toast.Info('Your access request is already pending')
          closeDialog()
          return
        case 'already-has-access':
          toast.Info('You already have this access')
          closeDialog()
          return
        case 'cooldown':
          writeMyAccessRequest({
            status: 'declined',
            requestedRole,
            cooldownUntil: classified.cooldownUntil
          })
          setErrorMessage(
            classified.cooldownUntil
              ? `Your last request was declined. You can request access again after ${formatCooldownDate(classified.cooldownUntil)}.`
              : 'Your last request was declined. Try again later.'
          )
          return
        case 'error':
          setErrorMessage(classified.message)
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <ModalBody>
      <div className="flex flex-col gap-1">
        <ModalHeading>{heading}</ModalHeading>
        <ModalDescription>{description}</ModalDescription>
      </div>

      <form onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-3">
        <Textarea
          size="sm"
          label="Message (optional)"
          rows={2}
          maxLength={500}
          disabled={submitting}
          placeholder="Add a note for the owner…"
          value={message}
          onChange={(event) => setMessage(event.target.value)}
        />
        {errorMessage ? <Banner tone="error">{errorMessage}</Banner> : null}
        <DialogActions>
          <Button type="button" variant="cancel" disabled={submitting} onClick={closeDialog}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={submitting} disabled={submitting}>
            Send request
          </Button>
        </DialogActions>
      </form>
    </ModalBody>
  )
}

/** Opens the lightweight access-request dialog in GlobalDialog (reused by header, mobile substrip, and chat bar). */
export function openRequestAccessDialog(args: RequestAccessDialogBodyProps): void {
  useStore.getState().openDialog(createElement(RequestAccessDialogBody, args), { size: 'sm' })
}
