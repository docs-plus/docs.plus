import type { ExportFormat } from '@api'
import useDuplicateDocument from '@components/settings/hooks/useDuplicateDocument'
import { Banner } from '@components/ui/Banner'
import { Icons } from '@icons'
import { documentOperations, EXPORT_FORMATS } from '@services/documentOperations'
import type { Editor } from '@tiptap/core'
import React, { useEffect, useRef, useState } from 'react'
import type { IconType } from 'react-icons'

import { ReplaceDocumentFlow } from './ReplaceDocumentModal'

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
  exportBlocked?: boolean
  userId?: string
  isSheet: boolean
  onPrint: () => void
}

const EXPORT_ROWS = [
  ...EXPORT_FORMATS.map(({ format, icon, label, hint }) => ({
    id: format,
    icon,
    name: label,
    hint
  })),
  {
    id: 'print' as const,
    icon: Icons.print,
    name: 'Print / Save as PDF',
    hint: 'Opens your browser’s print dialog'
  }
] as const

type RowId = (typeof EXPORT_ROWS)[number]['id']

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

const ImportExportSection = ({
  editor,
  documentId,
  documentSlug,
  documentTitle,
  editingLocked,
  isOwner,
  canDuplicate,
  exportBlocked = false,
  userId,
  isSheet,
  onPrint
}: ImportExportSectionProps) => {
  const [busyFormat, setBusyFormat] = useState<ExportFormat | null>(null)
  const [savedFormat, setSavedFormat] = useState<ExportFormat | null>(null)
  const [exportError, setExportError] = useState<string | null>(null)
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

  const handleDuplicate = () => {
    if (!allowDuplicate) return
    duplicate({ documentId, name: duplicateName })
  }

  const runExport = async (format: ExportFormat) => {
    setExportError(null)
    try {
      const outcome = await documentOperations.exportDocument({
        documentId,
        documentTitle,
        format,
        feedback: 'inline',
        onStart: () => setBusyFormat(format)
      })
      if (outcome.status === 'blocked' || outcome.status === 'cancelled') return
      if (outcome.status === 'error') {
        setExportError(outcome.message)
        return
      }
      setSavedFormat(format)
      if (savedFormatTimerRef.current !== null) clearTimeout(savedFormatTimerRef.current)
      savedFormatTimerRef.current = setTimeout(() => {
        savedFormatTimerRef.current = null
        setSavedFormat(null)
      }, 2000)
    } finally {
      setBusyFormat(null)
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

      {!exportBlocked ? (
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
      ) : null}

      <div
        className={allowDuplicate || !exportBlocked ? 'border-base-300 border-t pt-4' : undefined}>
        <p className="text-base-content/70 text-meta font-semibold">Replace with a file</p>
        <ReplaceDocumentFlow
          editor={editor}
          documentId={documentId}
          editingLocked={editingLocked}
          isOwner={isOwner}
          userId={userId}
          isSheet={isSheet}
        />
      </div>
    </div>
  )
}

export default ImportExportSection
