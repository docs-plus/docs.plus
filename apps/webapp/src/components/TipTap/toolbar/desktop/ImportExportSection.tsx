import {
  type ConversionWarning,
  exportDocument,
  type ExportFormat,
  importCapsHint,
  importDocument,
  type ImportedDocument,
  importTooBigMessage,
  pickExportTarget
} from '@api'
import { isVisitor } from '@components/auth/isVisitor'
import useDuplicateDocument from '@components/settings/hooks/useDuplicateDocument'
import { headingLabel } from '@components/TipTap/placeholders'
import * as toast from '@components/toast'
import { Banner } from '@components/ui/Banner'
import Button from '@components/ui/Button'
import CloseButton from '@components/ui/CloseButton'
import { Icons } from '@icons'
import { useChatStore } from '@stores'
import type { Editor } from '@tiptap/core'
import { openInlineSignInDialog } from '@utils/openInlineSignInDialog'
import React, { useEffect, useRef, useState } from 'react'
import type { IconType } from 'react-icons'

import { applyImportedContent, planImportedHeadingIds } from './applyImportedContent'

interface ImportExportSectionProps {
  editor: Editor | null | undefined
  documentId: string
  documentSlug?: string
  documentTitle: string
  /** The read-only lock and the owner gate, already resolved by the panel. */
  editingLocked: boolean
  /** Picks the cap copy only. The server decides who owns the document. */
  isOwner: boolean
  canDuplicate: boolean
  userId?: string
  isSheet: boolean
  onPrint: () => void
}

const EXPORT_ROWS = [
  { id: 'docx', icon: Icons.fileText, name: 'Word', hint: '.docx' },
  { id: 'md', icon: Icons.code, name: 'Markdown', hint: '.md' },
  // Word and OpenDocument share a glyph on purpose — the registry has no per-format
  // icon, and the label plus extension already separates them.
  { id: 'odt', icon: Icons.fileText, name: 'OpenDocument', hint: '.odt' },
  {
    id: 'print',
    icon: Icons.print,
    name: 'Print / Save as PDF',
    hint: 'Opens your browser’s print dialog'
  }
] as const

type RowId = (typeof EXPORT_ROWS)[number]['id']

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

const ActionRow = ({
  icon: Icon,
  title,
  hint,
  trailing,
  disabled,
  onClick
}: {
  icon: IconType
  title: string
  hint: string
  trailing: React.ReactNode
  disabled?: boolean
  onClick: () => void
}) => (
  <button
    type="button"
    disabled={disabled}
    onClick={onClick}
    className="hover:bg-base-200 focus-visible:ring-primary flex min-h-11 w-full items-center gap-3 px-3 py-2.5 text-left transition-colors focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset disabled:opacity-40 disabled:hover:bg-transparent">
    <span className="bg-base-300/40 text-base-content/70 rounded-field flex size-8 shrink-0 items-center justify-center">
      <Icon size={16} />
    </span>
    <span className="min-w-0 flex-1">
      <span className="text-base-content block text-sm font-medium">{title}</span>
      <span className="text-base-content/60 text-meta block truncate">{hint}</span>
    </span>
    {trailing}
  </button>
)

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

const ImportExportSection = ({
  editor,
  documentId,
  documentSlug,
  documentTitle,
  editingLocked,
  isOwner,
  canDuplicate,
  userId,
  isSheet,
  onPrint
}: ImportExportSectionProps) => {
  const [busyFormat, setBusyFormat] = useState<ExportFormat | null>(null)
  const [savedFormat, setSavedFormat] = useState<ExportFormat | null>(null)
  const [exportError, setExportError] = useState<string | null>(null)
  const [stage, setStage] = useState<ImportStage>({ step: 'idle' })
  const savedFormatTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const { duplicate, isPending: isDuplicating } = useDuplicateDocument(userId)

  useEffect(
    () => () => {
      if (savedFormatTimerRef.current !== null) {
        clearTimeout(savedFormatTimerRef.current)
        savedFormatTimerRef.current = null
      }
    },
    []
  )

  const allowDuplicate = Boolean(documentId) && canDuplicate
  const duplicateName = documentTitle.trim() || documentSlug || 'Untitled'
  const canExport = Boolean(editor) && Boolean(documentTitle || !editor?.isEmpty)
  const touchHeight = isSheet ? 'min-h-11' : ''

  const handleDuplicate = () => {
    if (isVisitor()) {
      openInlineSignInDialog()
      return
    }
    if (!allowDuplicate) return
    duplicate({ documentId, name: duplicateName })
  }

  const runExport = async (format: ExportFormat) => {
    if (isVisitor()) {
      openInlineSignInDialog()
      return
    }
    setExportError(null)
    // The save picker needs the click's user activation, so it opens before any await.
    const target = await pickExportTarget(format, documentTitle)
    if (!target) return
    setBusyFormat(format)
    try {
      const result = await exportDocument(documentId, format, target)
      if (result === 'cancelled') return
      if (result === 'shared') toast.Success('Shared')
      setSavedFormat(format)
      if (savedFormatTimerRef.current !== null) clearTimeout(savedFormatTimerRef.current)
      savedFormatTimerRef.current = setTimeout(() => {
        savedFormatTimerRef.current = null
        setSavedFormat(null)
      }, 2000)
    } catch (error) {
      setExportError(error instanceof Error ? error.message : 'Export failed.')
    } finally {
      setBusyFormat(null)
    }
  }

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
    if (isVisitor()) {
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

  const applyStaged = (staged: Extract<ImportStage, { step: 'staged' }>) => {
    if (!editor) return
    setStage({ ...staged, step: 'applying' })
    void applyStagedContent(editor, staged)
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

  const rowTrailing = (id: RowId) => {
    if (id === 'print') return <Icons.print size={14} className="text-base-content/40 shrink-0" />
    if (busyFormat === id)
      return <span className="loading loading-spinner loading-xs" aria-hidden />
    if (savedFormat === id) return <Icons.check size={14} className="text-success shrink-0" />
    return <Icons.download size={14} className="text-base-content/40 shrink-0" />
  }

  return (
    <div className="flex flex-col gap-4">
      {allowDuplicate ? (
        <div className="rounded-field border-base-300 overflow-hidden border">
          <ActionRow
            icon={Icons.copy}
            title="Duplicate"
            hint="Save an editable copy to your documents"
            disabled={isDuplicating}
            onClick={handleDuplicate}
            trailing={
              isDuplicating ? (
                <span className="loading loading-spinner loading-xs" aria-hidden />
              ) : (
                <Icons.copy size={14} className="text-base-content/40 shrink-0" />
              )
            }
          />
        </div>
      ) : null}

      <div className={allowDuplicate ? 'border-base-300 border-t pt-4' : undefined}>
        <p className="text-base-content/70 text-meta font-semibold">Export a copy</p>
        <div className="rounded-field border-base-300 divide-base-300 mt-2 divide-y overflow-hidden border">
          {EXPORT_ROWS.map((row) => (
            <ActionRow
              key={row.id}
              icon={row.icon}
              title={row.name}
              hint={row.hint}
              disabled={row.id === 'print' ? !editor : !canExport || busyFormat !== null}
              onClick={() => (row.id === 'print' ? onPrint() : void runExport(row.id))}
              trailing={rowTrailing(row.id)}
            />
          ))}
        </div>
        <p className="text-base-content/60 text-meta mt-2">
          {canExport
            ? 'Exports use the last saved version, so something you typed a moment ago may not be in the file yet.'
            : 'Nothing to export yet — write something first and it’ll save on its own.'}
        </p>
        {exportError ? (
          <Banner tone="error" className="mt-2">
            {exportError}
          </Banner>
        ) : null}
      </div>

      <div className="border-base-300 border-t pt-4">
        <p className="text-base-content/70 text-meta font-semibold">Replace with a file</p>

        {editingLocked ? (
          <p className="text-base-content/60 text-meta mt-2">
            This document is read-only, so it can’t be replaced.
          </p>
        ) : null}

        {/* `done` stays here too, or a warning-free import leaves no way to import again. */}
        {!editingLocked && ['idle', 'failed', 'done'].includes(stage.step) ? (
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
              but History keeps earlier versions, and you can restore one. Edits from the last
              minute may not be in History yet.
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
    </div>
  )
}

export default ImportExportSection
