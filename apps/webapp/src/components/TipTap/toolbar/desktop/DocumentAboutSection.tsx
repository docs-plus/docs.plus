import Button from '@components/ui/Button'
import Textarea from '@components/ui/Textarea'
import useUpdateDocMetadata from '@hooks/useUpdateDocMetadata'
import { Icons } from '@icons'
import { type FaceSource, resolveDisplayName } from '@utils/avatarFace'
import { useCallback, useEffect, useRef, useState } from 'react'

import { KeywordTagsField } from './KeywordTagsField'

type SaveState = 'idle' | 'saving' | 'saved' | 'error'
type AboutPatch = { description?: string; keywords?: string[] }

interface DocumentAboutSectionProps {
  documentId: string
  slug: string
  description: string
  keywords: string[]
  ownerProfile?: FaceSource | null
  createdAt?: string
  canEdit: boolean
}

const arraysEqual = (a: string[], b: string[]): boolean =>
  a.length === b.length && a.every((item, idx) => item === b[idx])

const formatCreatedDate = (iso?: string): string | null => {
  if (!iso) return null
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return null
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

/** About section with inline Edit/Done toggle, field-level autosave, and Owner/Created facts. */
export function DocumentAboutSection({
  documentId,
  slug,
  description,
  keywords,
  ownerProfile,
  createdAt,
  canEdit
}: DocumentAboutSectionProps) {
  const [isEditing, setIsEditing] = useState(false)
  const [docDescription, setDocDescription] = useState(description)
  const [tags, setTags] = useState<string[]>(keywords)
  const [saveState, setSaveState] = useState<SaveState>('idle')
  const { isPaused, isPending, mutate } = useUpdateDocMetadata({ silentOfflineToast: true })

  // Track server-confirmed values, in-flight submissions, per-field sequences, and failed fields.
  const savedRef = useRef({ description, keywords })
  const submittedRef = useRef({ description, keywords })
  const draftRef = useRef({ description, keywords })
  const failedFieldsRef = useRef({ description: false, keywords: false })
  const fieldSeqRef = useRef({ description: 0, keywords: 0 })
  const pendingCountRef = useRef(0)
  const contextRef = useRef({ documentId, slug, canEdit })
  const mutateRef = useRef(mutate)
  const mountedRef = useRef(true)

  useEffect(() => {
    contextRef.current = { documentId, slug, canEdit }
  }, [documentId, slug, canEdit])

  useEffect(() => {
    mutateRef.current = mutate
  }, [mutate])

  // Reset local draft state when switching documents.
  useEffect(() => {
    setIsEditing(false)
    setDocDescription(description)
    setTags(keywords)
    setSaveState('idle')
    savedRef.current = { description, keywords }
    submittedRef.current = { description, keywords }
    draftRef.current = { description, keywords }
    failedFieldsRef.current = { description: false, keywords: false }
    fieldSeqRef.current = { description: 0, keywords: 0 }
    pendingCountRef.current = 0
    // Only reset on document switch so in-progress local edits are not overwritten.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documentId])

  // Keep read view in sync with remote/store metadata refreshes while not actively editing.
  useEffect(() => {
    if (
      isEditing ||
      pendingCountRef.current > 0 ||
      failedFieldsRef.current.description ||
      failedFieldsRef.current.keywords
    ) {
      return
    }
    savedRef.current = { description, keywords }
    submittedRef.current = { description, keywords }
    draftRef.current = { description, keywords }
    setDocDescription((prev) => (prev === description ? prev : description))
    setTags((prev) => (arraysEqual(prev, keywords) ? prev : keywords))
  }, [description, keywords, isEditing])

  const hasAnyFailedField = () =>
    failedFieldsRef.current.description || failedFieldsRef.current.keywords

  const sendPatch = useCallback((patch: AboutPatch) => {
    const { documentId: id, slug: docSlug, canEdit: editable } = contextRef.current
    if (!editable || !id) return
    if (patch.description === undefined && patch.keywords === undefined) return

    const descSeq = patch.description !== undefined ? ++fieldSeqRef.current.description : undefined
    const kwSeq = patch.keywords !== undefined ? ++fieldSeqRef.current.keywords : undefined

    submittedRef.current = {
      description: patch.description ?? submittedRef.current.description,
      keywords: patch.keywords ?? submittedRef.current.keywords
    }
    pendingCountRef.current += 1
    if (mountedRef.current) setSaveState('saving')

    mutateRef.current(
      { documentId: id, slug: docSlug, ...patch },
      {
        onSuccess: () => {
          pendingCountRef.current = Math.max(0, pendingCountRef.current - 1)
          if (descSeq !== undefined && fieldSeqRef.current.description === descSeq) {
            savedRef.current.description = patch.description!
            failedFieldsRef.current.description = false
          }
          if (kwSeq !== undefined && fieldSeqRef.current.keywords === kwSeq) {
            savedRef.current.keywords = patch.keywords!
            failedFieldsRef.current.keywords = false
          }
          if (!mountedRef.current) return
          if (hasAnyFailedField()) {
            setSaveState('error')
          } else if (pendingCountRef.current === 0) {
            setSaveState('saved')
          }
        },
        onError: () => {
          pendingCountRef.current = Math.max(0, pendingCountRef.current - 1)
          if (descSeq !== undefined && fieldSeqRef.current.description === descSeq) {
            submittedRef.current.description = savedRef.current.description
            failedFieldsRef.current.description = true
          }
          if (kwSeq !== undefined && fieldSeqRef.current.keywords === kwSeq) {
            submittedRef.current.keywords = savedRef.current.keywords
            failedFieldsRef.current.keywords = true
          }
          if (mountedRef.current && hasAnyFailedField()) {
            setSaveState('error')
          }
        }
      }
    )
  }, [])

  const flushChanges = useCallback(
    (nextDescription: string, nextKeywords: string[]) => {
      const patch: AboutPatch = {}
      if (nextDescription !== submittedRef.current.description) {
        patch.description = nextDescription
      }
      if (!arraysEqual(nextKeywords, submittedRef.current.keywords)) {
        patch.keywords = nextKeywords
      }
      sendPatch(patch)
    },
    [sendPatch]
  )

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      flushChanges(draftRef.current.description, draftRef.current.keywords)
    }
  }, [flushChanges])

  const handleDescriptionChange = (next: string) => {
    setDocDescription(next)
    draftRef.current.description = next
    if (saveState === 'saved') setSaveState('idle')
  }

  const handleDescriptionBlur = () => {
    const nextDescription = draftRef.current.description
    if (nextDescription === submittedRef.current.description) {
      if (failedFieldsRef.current.description && nextDescription === savedRef.current.description) {
        failedFieldsRef.current.description = false
        if (!hasAnyFailedField() && pendingCountRef.current === 0) setSaveState('idle')
      }
      return
    }
    sendPatch({ description: nextDescription })
  }

  const handleTagsChange = (nextTags: string[]) => {
    setTags(nextTags)
    draftRef.current.keywords = nextTags
    if (saveState === 'saved') setSaveState('idle')

    if (arraysEqual(nextTags, submittedRef.current.keywords)) {
      if (failedFieldsRef.current.keywords && arraysEqual(nextTags, savedRef.current.keywords)) {
        failedFieldsRef.current.keywords = false
        if (!hasAnyFailedField() && pendingCountRef.current === 0) setSaveState('idle')
      }
      return
    }
    sendPatch({ keywords: nextTags })
  }

  const handleToggleEdit = () => {
    if (isEditing) {
      flushChanges(draftRef.current.description, draftRef.current.keywords)
      setIsEditing(false)
      return
    }
    setIsEditing(true)
  }

  const handleRetry = () => {
    flushChanges(draftRef.current.description, draftRef.current.keywords)
  }

  const ownerName = resolveDisplayName(ownerProfile)
  const createdLabel = formatCreatedDate(createdAt)
  const effectiveStatus = isPaused
    ? 'paused'
    : saveState === 'error'
      ? 'error'
      : saveState === 'saving' || isPending
        ? 'saving'
        : saveState

  return (
    <section className="rounded-box border-base-300 bg-base-100 flex flex-col gap-3 border p-4">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Icons.info size={16} aria-hidden className="text-base-content/50 shrink-0" />
          <h3 className="text-base-content text-sm font-semibold">About</h3>
          <span
            aria-live="polite"
            className="text-meta inline-flex flex-wrap items-center gap-2 empty:hidden">
            {effectiveStatus === 'paused' ? (
              <span className="text-base-content/60">Saves when you are back online.</span>
            ) : effectiveStatus === 'saving' ? (
              <span className="text-base-content/60">Saving…</span>
            ) : effectiveStatus === 'saved' ? (
              <span className="text-[var(--success-ink)]">Saved</span>
            ) : effectiveStatus === 'error' ? (
              <>
                <span className="text-[var(--error-ink)]">Couldn’t save.</span>
                <Button variant="quiet" onClick={handleRetry}>
                  Try again
                </Button>
              </>
            ) : null}
          </span>
        </div>

        {canEdit ? (
          <Button variant="quiet" onClick={handleToggleEdit}>
            {isEditing ? 'Done' : 'Edit'}
          </Button>
        ) : null}
      </div>

      {canEdit && isEditing ? (
        <div className="flex flex-col gap-4">
          <Textarea
            id="docDescription"
            label="Description"
            labelPosition="above"
            value={docDescription}
            onChange={(event) => handleDescriptionChange(event.target.value)}
            onBlur={handleDescriptionBlur}
            placeholder="Add a short description…"
            rows={3}
          />
          <KeywordTagsField
            value={tags}
            onChange={handleTagsChange}
            placeholder="Type a keyword…"
          />
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {docDescription.trim() ? (
            <p className="text-base-content text-sm break-words whitespace-pre-wrap">
              {docDescription}
            </p>
          ) : (
            <p className="text-base-content/60 text-meta">No description yet.</p>
          )}
          {tags.length > 0 ? (
            <ul className="flex flex-wrap gap-1.5" aria-label="Keywords">
              {tags.map((tag) => (
                <li key={tag}>
                  <span className="badge badge-sm">{tag}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      )}

      {ownerName || createdLabel ? (
        <dl className="border-base-300 grid grid-cols-2 gap-3 border-t pt-3">
          {ownerName ? (
            <div className="min-w-0">
              <dt className="text-meta text-base-content/60">Owner</dt>
              <dd className="text-meta text-base-content truncate font-medium">
                <bdi>{ownerName}</bdi>
              </dd>
            </div>
          ) : null}
          {createdLabel ? (
            <div className="min-w-0">
              <dt className="text-meta text-base-content/60">Created</dt>
              <dd className="text-meta text-base-content truncate font-medium">{createdLabel}</dd>
            </div>
          ) : null}
        </dl>
      ) : null}
    </section>
  )
}
