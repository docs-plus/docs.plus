import {
  type ConversionWarning,
  importCapsHint,
  importDocument,
  type ImportedDocument,
  importTooBigMessage
} from '@api'
import { isVisitor } from '@components/auth/isVisitor'
import { headingLabel } from '@components/TipTap/placeholders'
import { Banner } from '@components/ui/Banner'
import Button from '@components/ui/Button'
import CloseButton from '@components/ui/CloseButton'
import { ModalBody, ModalHeading } from '@components/ui/Dialog'
import { Icons } from '@icons'
import {
  canDesktopEditorBeEditable,
  selectIsDesktopViewingMode
} from '@services/desktopReadingMode'
import { useAuthStore, useChatStore, useStore } from '@stores'
import type { Editor } from '@tiptap/core'
import {
  isDocumentOwner,
  selectCallerUserId,
  selectDocumentEditingLocked
} from '@utils/documentAccessPolicy'
import { openInlineSignInDialog } from '@utils/openInlineSignInDialog'
import React, { createElement, useState } from 'react'

import { applyImportedContent, planImportedHeadingIds } from './applyImportedContent'

type ImportStage =
  | { step: 'idle' }
  | { step: 'converting'; filename: string }
  | { step: 'staged'; filename: string; result: ImportedDocument; chatLine: string | null }
  | { step: 'applying'; filename: string; result: ImportedDocument; chatLine: string | null }
  | { step: 'done'; filename: string; warnings: ConversionWarning[] }
  | { step: 'failed'; message: string }

// A malformed Word file can produce dozens of mammoth messages, and the panel is 28rem wide.
const WARNINGS_SHOWN = 5
const NAMES_SHOWN = 5

/**
 * Names only the headings whose chat holds messages and loses them. `null` when no heading
 * has one. The pad already holds every channel of the document, so this needs no request.
 */
const headingChatLine = (
  plan: ReturnType<typeof planImportedHeadingIds>,
  roomHeadingIds: Set<string>
): string | null => {
  const keep = plan.kept.filter((heading) => roomHeadingIds.has(heading.id)).length
  const lose = plan.dropped.filter((heading) => roomHeadingIds.has(heading.id))
  if (!lose.length) {
    if (!keep) return null
    return keep === 1
      ? 'The heading with a chat keeps it.'
      : `All ${keep} headings with a chat keep it.`
  }
  const names = lose.slice(0, NAMES_SHOWN).map(headingLabel)
  if (lose.length > NAMES_SHOWN) names.push(`and ${lose.length - NAMES_SHOWN} more`)
  const kept =
    keep === 1 ? '1 heading keeps its chat. ' : keep ? `${keep} headings keep their chat. ` : ''
  const lost = keep
    ? `${lose.length} ${lose.length === 1 ? 'loses' : 'lose'} it`
    : `${lose.length} ${lose.length === 1 ? 'heading loses its' : 'headings lose their'} chat`
  return `${kept}${lost}: ${names.join(', ')}.`
}

// Opening a chat creates its room, so only a room that holds a message has anything to lose.
const roomHeadingIds = () => {
  const ids = new Set<string>()
  for (const channel of useChatStore.getState().channels.values()) {
    const hasMessages = (channel?.count?.message_count ?? 0) > 0 || !!channel?.last_message_preview
    // The pad-wide room's heading_id is the documentId (workspace_id); no heading owns it.
    const padWide = channel?.heading_id === channel?.workspace_id
    if (channel?.heading_id && hasMessages && !padWide) ids.add(channel.heading_id)
  }
  return ids
}

const WarningList = ({
  heading,
  warnings,
  onDismiss
}: {
  heading: string
  warnings: ConversionWarning[]
  onDismiss?: () => void
}) => (
  <Banner
    tone="warning"
    title={heading}
    className="mt-3"
    actions={
      onDismiss ? (
        <Button variant="quiet" onClick={onDismiss}>
          Dismiss
        </Button>
      ) : null
    }>
    <ul className="text-meta list-disc space-y-1 pl-4">
      {warnings.slice(0, WARNINGS_SHOWN).map((warning, index) => (
        <li key={`${warning.code}-${index}`}>{warning.message}</li>
      ))}
      {warnings.length > WARNINGS_SHOWN ? <li>{warnings.length - WARNINGS_SHOWN} more.</li> : null}
    </ul>
  </Banner>
)

interface ReplaceDocumentFlowProps {
  editor: Editor | null | undefined
  documentId: string
  editingLocked: boolean
  isOwner: boolean
  userId?: string
}

/** The replace-with-a-file stages inside `ReplaceDocumentModal`. */
function ReplaceDocumentFlow({
  editor,
  documentId,
  editingLocked,
  isOwner,
  userId
}: ReplaceDocumentFlowProps) {
  const [stage, setStage] = useState<ImportStage>({ step: 'idle' })
  const isViewing = useStore((state) => selectIsDesktopViewingMode(state.settings, userId))
  const canReplace = !editingLocked && !isViewing
  const isMobile = useStore((state) => state.settings.editor.isMobile)
  const touchHeight = isMobile ? 'min-h-11' : ''

  const convert = async (file: File) => {
    setStage({ step: 'converting', filename: file.name })
    try {
      // Refused before the upload, so a person never waits on a file the server will reject.
      const tooBig = await importTooBigMessage(file, isOwner)
      if (tooBig) {
        setStage({ step: 'failed', message: tooBig })
        return
      }
      const result = await importDocument(documentId, file)
      // Read once at staging. The replace picks again on the pad as it is then.
      const chatLine = editor
        ? headingChatLine(planImportedHeadingIds(editor, result.content), roomHeadingIds())
        : null
      setStage({ step: 'staged', filename: file.name, result, chatLine })
    } catch (error) {
      setStage({
        step: 'failed',
        message: error instanceof Error ? error.message : 'Import failed.'
      })
    }
  }

  // Synchronous to the click: iOS Safari revokes the gesture across an await, and
  // the picker then silently refuses to open.
  const pickFile = () => {
    if (!canDesktopEditorBeEditable()) return
    if (isVisitor()) {
      // The phone signs in from a sheet, which this dialog would block.
      useStore.getState().closeDialog()
      openInlineSignInDialog()
      return
    }
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.docx,.md'
    input.style.display = 'none'
    document.body.appendChild(input)
    input.addEventListener('change', () => {
      const file = input.files?.[0]
      input.remove()
      if (file) void convert(file)
    })
    input.addEventListener('cancel', () => input.remove())
    input.click()
  }

  const applyStagedContent = async (
    target: Editor,
    staged: Extract<ImportStage, { step: 'staged' }>
  ) => {
    try {
      await applyImportedContent(target, staged.result.content)
      setStage({ step: 'done', filename: staged.filename, warnings: staged.result.warnings })
    } catch {
      setStage({
        step: 'failed',
        message: 'The file was read, but the editor couldn’t accept it. Nothing changed.'
      })
    }
  }

  const applyStaged = (staged: Extract<ImportStage, { step: 'staged' }>) => {
    if (!editor || !canDesktopEditorBeEditable()) return
    setStage({ ...staged, step: 'applying' })
    void applyStagedContent(editor, staged)
  }

  return (
    <div>
      {editingLocked ? (
        <p className="text-base-content/60 text-meta mt-2">
          This document is read-only, so it can’t be replaced.
        </p>
      ) : !canReplace ? (
        <p className="text-base-content/60 text-meta mt-2">
          Viewing mode is on. Switch to Editing to replace this document.
        </p>
      ) : null}

      {/* `done` stays here too, or a warning-free import leaves no way to import again. */}
      {canReplace && ['idle', 'failed', 'done'].includes(stage.step) ? (
        <>
          <p className="text-base-content/60 text-meta mt-2">
            Word (.docx) or Markdown (.md). You’ll see what changes before anything is replaced.
          </p>
          <p className="text-base-content/60 text-meta mt-1">{importCapsHint(isOwner)}</p>
          <Button
            variant="cancel"
            size="sm"
            disabled={!editor}
            startIcon={Icons.upload}
            className={`mt-2 w-full ${touchHeight}`}
            onClick={pickFile}>
            Choose file…
          </Button>
        </>
      ) : null}

      {stage.step === 'converting' ? (
        <div
          role="status"
          className="rounded-box border-base-300 mt-2 flex items-center gap-2.5 border p-3">
          <span className="loading loading-spinner loading-xs" aria-hidden />
          <span className="text-base-content min-w-0 flex-1 truncate text-sm">
            Reading {stage.filename}…
          </span>
        </div>
      ) : null}

      {stage.step === 'staged' || stage.step === 'applying' ? (
        <div className="rounded-box border-base-300 mt-2 border p-3 motion-safe:animate-[doc-content-in_180ms_ease-out_both]">
          <div className="flex items-start gap-2.5">
            <Icons.fileText size={16} className="text-base-content/70 mt-0.5 shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="text-base-content truncate text-sm font-medium">{stage.filename}</p>
              <p className="text-base-content/60 text-meta mt-0.5">
                Title will be “{stage.result.title}”.
              </p>
            </div>
            {stage.step === 'staged' ? (
              <CloseButton onClick={() => setStage({ step: 'idle' })} size="xs" />
            ) : null}
          </div>

          {stage.result.warnings.length ? (
            <WarningList
              heading="Some things won’t survive the conversion:"
              warnings={stage.result.warnings}
            />
          ) : null}

          <p className="text-base-content/70 mt-3 text-sm">
            This replaces the whole document for everyone in it, right now. Undo can’t reverse it,
            but Version history keeps earlier versions, and you can restore one. Edits from the last
            minute may not be in Version history yet.
          </p>
          {stage.chatLine ? (
            <p className="text-base-content/70 mt-2 text-sm">{stage.chatLine}</p>
          ) : null}

          <div className="mt-3 flex flex-wrap justify-end gap-2">
            <Button
              variant="cancel"
              size="sm"
              disabled={stage.step === 'applying'}
              className={touchHeight}
              onClick={() => setStage({ step: 'idle' })}>
              Discard
            </Button>
            <Button
              variant="error"
              size="sm"
              disabled={!canReplace}
              loading={stage.step === 'applying'}
              className={touchHeight}
              onClick={() => stage.step === 'staged' && applyStaged(stage)}>
              Replace document
            </Button>
          </div>
        </div>
      ) : null}

      {stage.step === 'done' ? (
        <>
          <p className="text-meta mt-2 text-[var(--success-ink)]">
            Replaced with {stage.filename}.
          </p>
          {stage.warnings.length ? (
            <WarningList
              heading="Some things didn’t survive the conversion:"
              warnings={stage.warnings}
              onDismiss={() => setStage({ step: 'idle' })}
            />
          ) : null}
        </>
      ) : null}

      {stage.step === 'failed' ? (
        <Banner tone="error" className="mt-2">
          {stage.message}
        </Banner>
      ) : null}
    </div>
  )
}

export function ReplaceDocumentModal() {
  const closeDialog = useStore((state) => state.closeDialog)
  const callerUserId = useAuthStore(selectCallerUserId)
  const editor = useStore((state) => state.settings.editor.instance)
  const documentId = useStore((state) => state.settings.metadata?.documentId ?? '')
  const editingLocked = useStore((state) =>
    selectDocumentEditingLocked(state.settings, callerUserId)
  )
  const isOwner = useStore((state) => isDocumentOwner(state.settings.metadata, callerUserId))

  return (
    <ModalBody>
      <div className="flex items-center justify-between gap-2">
        <ModalHeading>Replace with a file</ModalHeading>
        <CloseButton onClick={closeDialog} size="xs" aria-label="Close" />
      </div>
      <ReplaceDocumentFlow
        editor={editor}
        documentId={documentId}
        editingLocked={editingLocked}
        isOwner={isOwner}
        userId={callerUserId}
      />
    </ModalBody>
  )
}

/** Opens `ReplaceDocumentModal` inside `GlobalDialog` when the pad editor is editable. */
export function openReplaceDocumentModal(): void {
  if (!canDesktopEditorBeEditable()) return
  useStore.getState().openDialog(createElement(ReplaceDocumentModal), { size: 'md' })
}
