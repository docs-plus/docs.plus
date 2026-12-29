import Button from '@components/ui/Button'
import TextInput from '@components/ui/TextInput'
import { Icons } from '@icons'
import { RestApiError } from '@services/restApi'
import {
  MAX_SLUG_LENGTH,
  normalizeLinkNameInput,
  suggestAlternativeLinkName,
  validateLinkNameDraft
} from '@utils/sanitizeDocumentSlug'
import { twMerge } from '@utils/twMerge'
import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from 'react'

import type {
  RenameSlugResult,
  ShareSurfaceVariant,
  SlugAvailabilityResult,
  SlugAvailabilityStatus
} from '../types'

const CHECK_DEBOUNCE_MS = 500
const UNDO_WINDOW_MS = 6_000

type InlineStatus =
  | { kind: 'empty' | 'too-short' | 'trailing-dash' | 'same' | 'checking'; message: string }
  | { kind: 'free' | 'own'; message: string }
  | { kind: 'taken'; message: string; suggestion: string }
  | { kind: 'reserved' | 'error'; message: string }

function statusFromServer(name: string, status: SlugAvailabilityStatus): InlineStatus {
  switch (status) {
    case 'free':
      return { kind: 'free', message: 'This name is free.' }
    case 'own':
      return { kind: 'own', message: 'An earlier name of this document. You can use it again.' }
    case 'same':
      return { kind: 'same', message: 'This is the current name.' }
    case 'taken':
      return {
        kind: 'taken',
        message: 'This name is taken.',
        suggestion: suggestAlternativeLinkName(name)
      }
    case 'reserved':
      return { kind: 'reserved', message: 'docs.plus uses this word. Pick another.' }
  }
}

function statusFromSaveError(name: string, error: unknown): InlineStatus {
  if (error instanceof RestApiError) {
    if (error.status === 429 || error.code === 'RATE_LIMITED') {
      return { kind: 'error', message: 'Too many renames right now. Try again later.' }
    }
    switch (error.code) {
      case 'SLUG_TAKEN':
        return {
          kind: 'taken',
          message: 'This name is taken.',
          suggestion: suggestAlternativeLinkName(name)
        }
      case 'SLUG_RESERVED':
        return { kind: 'reserved', message: 'docs.plus uses this word. Pick another.' }
      case 'ALIAS_LIMIT':
        return { kind: 'error', message: 'This document has reached its old link name limit.' }
      case 'DOCUMENT_PRIVATE':
        return {
          kind: 'error',
          message: 'Switch General access to public before renaming this link.'
        }
    }
  }
  return {
    kind: 'error',
    message: error instanceof Error && error.message ? error.message : 'Couldn’t rename this link.'
  }
}

interface LinkNameEditorRowProps {
  variant: ShareSurfaceVariant
  currentSlug: string
  isRenaming: boolean
  checkAvailability: (name: string, signal?: AbortSignal) => Promise<SlugAvailabilityResult>
  onRename: (name: string) => Promise<RenameSlugResult | null>
}

/** Owner-only Publish-tab editor for a public document's link name. */
export function LinkNameEditorRow({
  variant,
  currentSlug,
  isRenaming,
  checkAvailability,
  onRename
}: LinkNameEditorRowProps) {
  const isSheet = variant === 'sheet'
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(currentSlug)
  const [serverStatus, setServerStatus] = useState<InlineStatus | null>(null)
  const [undoPreviousSlug, setUndoPreviousSlug] = useState<string | null>(null)
  const [undoError, setUndoError] = useState<string | null>(null)
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const checkAvailabilityRef = useRef(checkAvailability)
  checkAvailabilityRef.current = checkAvailability

  const clearUndoTimer = () => {
    if (undoTimerRef.current !== null) {
      clearTimeout(undoTimerRef.current)
      undoTimerRef.current = null
    }
  }

  useEffect(() => clearUndoTimer, [])

  const localValidation = validateLinkNameDraft(draft, currentSlug)

  useEffect(() => {
    if (!editing) return
    if (localValidation.status !== 'checkable') {
      setServerStatus(null)
      return
    }

    const candidate = draft
    setServerStatus({ kind: 'checking', message: 'Checking…' })
    const controller = new AbortController()
    const timer = setTimeout(() => {
      void checkAvailabilityRef
        .current(candidate, controller.signal)
        .then((res) => {
          if (controller.signal.aborted) return
          setServerStatus(statusFromServer(res.name || candidate, res.status))
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) return
          if (
            error instanceof RestApiError &&
            (error.status === 429 || error.code === 'RATE_LIMITED')
          ) {
            setServerStatus({
              kind: 'error',
              message: 'Too many checks. Wait a moment and try again.'
            })
            return
          }
          setServerStatus({ kind: 'error', message: 'Couldn’t check this name right now.' })
        })
    }, CHECK_DEBOUNCE_MS)

    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [editing, draft, localValidation.status])

  const activeStatus: InlineStatus =
    localValidation.status !== 'checkable'
      ? { kind: localValidation.status, message: localValidation.message }
      : (serverStatus ?? { kind: 'checking', message: 'Checking…' })

  const canSave = !isRenaming && (activeStatus.kind === 'free' || activeStatus.kind === 'own')

  const openEditor = () => {
    clearUndoTimer()
    setUndoPreviousSlug(null)
    setUndoError(null)
    setDraft(currentSlug)
    setServerStatus(null)
    setEditing(true)
  }

  const closeEditor = () => {
    setEditing(false)
    setServerStatus(null)
    setDraft(currentSlug)
  }

  const submitRename = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canSave) return
    try {
      const res = await onRename(draft)
      if (!res) return
      setEditing(false)
      setServerStatus(null)
      setDraft(res.slug)
      setUndoError(null)
      setUndoPreviousSlug(res.previousSlug)
      clearUndoTimer()
      undoTimerRef.current = setTimeout(() => {
        undoTimerRef.current = null
        setUndoPreviousSlug(null)
      }, UNDO_WINDOW_MS)
    } catch (error: unknown) {
      setServerStatus(statusFromSaveError(draft, error))
    }
  }

  const handleUndo = async () => {
    if (!undoPreviousSlug || isRenaming) return
    const target = undoPreviousSlug
    clearUndoTimer()
    setUndoError(null)
    try {
      const res = await onRename(target)
      if (!res) return
      setUndoPreviousSlug(null)
      setDraft(res.slug)
    } catch {
      setUndoError('Couldn’t undo the link rename.')
    }
  }

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeEditor()
    }
  }

  const statusToneClass =
    activeStatus.kind === 'free' || activeStatus.kind === 'own'
      ? 'text-[var(--success-ink)]'
      : activeStatus.kind === 'taken' ||
          activeStatus.kind === 'reserved' ||
          activeStatus.kind === 'error'
        ? 'text-[var(--error-ink)]'
        : 'text-base-content/60'

  return (
    <div className="border-base-300 bg-base-100 flex flex-col gap-1.5 border-t px-3.5 py-2.5">
      {!editing ? (
        <>
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <Icons.link size={14} className="text-base-content/50 shrink-0" aria-hidden />
              <p
                title={`docs.plus/${currentSlug}`}
                className="text-base-content min-w-0 flex-1 truncate font-mono text-xs select-all">
                docs.plus/{currentSlug}
              </p>
            </div>
            <Button
              variant="quiet"
              aria-label="Edit link name"
              className={twMerge('shrink-0', isSheet && 'min-h-11 px-1')}
              onClick={openEditor}>
              Edit
            </Button>
          </div>
          <p className="text-base-content/60 text-meta">Old links keep working if you rename it.</p>
        </>
      ) : (
        <form onSubmit={(e) => void submitRename(e)} className="flex flex-col gap-2">
          <TextInput
            size={isSheet ? 'md' : 'sm'}
            label="docs.plus/"
            labelClassName="shrink-0 font-mono text-xs text-base-content/60"
            aria-label="Link name"
            type="text"
            value={draft}
            maxLength={MAX_SLUG_LENGTH}
            autoCapitalize="none"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            autoFocus
            disabled={isRenaming}
            onChange={(e) => setDraft(normalizeLinkNameInput(e.target.value))}
            onKeyDown={handleInputKeyDown}
            containerClassName="w-full"
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <p role="status" className={twMerge('text-meta min-w-0 flex-1', statusToneClass)}>
              {activeStatus.message}
            </p>
            {activeStatus.kind === 'taken' ? (
              <Button
                type="button"
                variant="quiet"
                size="xs"
                onClick={() => setDraft(activeStatus.suggestion)}>
                Use {activeStatus.suggestion}
              </Button>
            ) : null}
          </div>

          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="cancel"
              size="sm"
              className={isSheet ? 'min-h-11' : undefined}
              disabled={isRenaming}
              onClick={closeEditor}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="neutral"
              size="sm"
              className={isSheet ? 'min-h-11' : undefined}
              disabled={!canSave}
              loading={isRenaming}>
              Save
            </Button>
          </div>
        </form>
      )}

      {!editing && undoPreviousSlug ? (
        <div className="bg-base-200 rounded-field mt-1 flex items-center justify-between gap-2 px-3 py-2">
          <p role="status" className="text-meta text-base-content min-w-0 flex-1">
            Renamed. docs.plus/{undoPreviousSlug} still opens it.
          </p>
          <Button
            type="button"
            variant="quiet"
            size="xs"
            loading={isRenaming}
            className={isSheet ? 'min-h-11 shrink-0' : 'shrink-0'}
            onClick={() => void handleUndo()}>
            Undo
          </Button>
        </div>
      ) : null}

      {undoError ? (
        <p role="status" className="text-meta text-[var(--error-ink)]">
          {undoError}
        </p>
      ) : null}
    </div>
  )
}
