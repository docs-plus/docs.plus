import { SheetLayout } from '@components/SheetLayout'
import Button from '@components/ui/Button'
import { ContextMenuDivider } from '@components/ui/ContextMenu'
import { ContextMenuRowButton } from '@components/ui/ContextMenuRowButton'
import { RenameDialog } from '@components/ui/dialogs/RenameDialog'
import { openOverlayHash } from '@hooks/useHashOverlay'
import useUpdateDocMetadata from '@hooks/useUpdateDocMetadata'
import { Icons } from '@icons'
import { useSheetStore, useStore } from '@stores'
import { onlineManager } from '@tanstack/react-query'
import { plainTitle } from '@utils/titleWrite'
import { createElement, Fragment, useEffect, useRef, useState } from 'react'

import type { DocumentActionItem } from './documentActions'
import { useDocumentActions } from './hooks/useDocumentActions'

const TitleEditContent = () => {
  const metadata = useStore((state) => state.settings.metadata)
  const closeDialog = useStore((state) => state.closeDialog)
  const { isPending, mutate } = useUpdateDocMetadata()

  const handleSave = (draft: string) => {
    const trimmed = plainTitle(draft.trim())
    if (!trimmed || trimmed === plainTitle(metadata?.title ?? '')) {
      closeDialog()
      return
    }

    // The hook updates the header and relays the title, even after this dialog unmounts.
    mutate(
      { title: trimmed, documentId: metadata.documentId, slug: metadata.slug },
      { onSuccess: () => closeDialog() }
    )
    // Offline, the save is queued; do not leave the dialog on a busy Rename button.
    if (!onlineManager.isOnline()) closeDialog()
  }

  return (
    <RenameDialog
      initialValue={plainTitle(metadata?.title || '')}
      onSave={handleSave}
      busy={isPending}
      maxLength={200}
    />
  )
}

const openRenameDialog = () =>
  useStore
    .getState()
    .openDialog(createElement(TitleEditContent), { size: 'md', align: 'top', className: 'mt-14' })

/** Phone sheet behind the pad title. It shares its rows with the desktop `Title ▾` menu. */
export default function DocumentActionsSheet() {
  const closeSheet = useSheetStore((state) => state.closeSheet)
  const closeSheetThen = useSheetStore((state) => state.closeSheetThen)
  const metadata = useStore((state) => state.settings.metadata)
  const { actions } = useDocumentActions({
    surface: 'titleMenu',
    isMobile: true,
    headerCollapsed: true,
    onRename: openRenameDialog
  })

  // The action whose `children` the sheet shows, such as the Download formats.
  const [openId, setOpenId] = useState<string | null>(null)
  const submenu = actions.find((action) => action.id === openId)
  const backRef = useRef<HTMLButtonElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const returnToRef = useRef<string | null>(null)

  // The tapped row unmounts on a step, so focus moves to Back, or back to that row.
  useEffect(() => {
    if (openId) {
      backRef.current?.focus()
      return
    }
    const rowId = returnToRef.current
    if (rowId) bodyRef.current?.querySelector<HTMLElement>(`[data-action="${rowId}"]`)?.focus()
  }, [openId])

  const pick = (action: DocumentActionItem) => {
    if (action.children) {
      returnToRef.current = action.id
      setOpenId(action.id)
      return
    }
    // A toggle keeps the sheet, so its check shows the result. Details switches sheets itself.
    if (action.checked !== undefined || action.id === 'details') {
      action.run?.()
      return
    }
    if (action.needsTap) {
      action.run?.()
      closeSheet()
      return
    }
    closeSheetThen(() => action.run?.())
  }

  const renderRow = (action: DocumentActionItem) => {
    const Icon = action.icon
    const isFavoriteRow = action.id === 'favorite' && action.checked
    return (
      <ContextMenuRowButton
        data-action={action.id}
        aria-pressed={action.checked}
        icon={
          <Icon
            size={16}
            aria-hidden
            className={isFavoriteRow ? 'text-accent fill-accent' : undefined}
          />
        }
        variant={action.variant}
        disabled={action.disabled}
        rowClassName="min-h-12"
        trailing={
          action.checked ? (
            <Icons.check size={16} className="text-primary" aria-hidden />
          ) : action.children ? (
            <Icons.chevronRight size={14} className="text-base-content/60" aria-hidden />
          ) : action.hint ? (
            <span aria-hidden className="text-base-content/60 font-mono text-xs">
              {action.hint}
            </span>
          ) : undefined
        }
        onClick={() => pick(action)}>
        {action.label}
      </ContextMenuRowButton>
    )
  }

  const rows = submenu?.children ?? actions

  return (
    <SheetLayout
      title={submenu?.label ?? (plainTitle(metadata?.title || '') || 'Untitled')}
      onClose={closeSheet}
      leading={
        submenu ? (
          <Button
            ref={backRef}
            variant="ghost"
            size="sm"
            shape="square"
            aria-label="Back"
            onClick={() => setOpenId(null)}
            className="text-base-content/70 hover:text-base-content min-h-11 min-w-11"
            startIcon={Icons.back}
          />
        ) : null
      }
      bodyClassName="px-2 pt-1.5">
      <div ref={bodyRef} data-testid="document-actions-sheet">
        {rows.map((action, index) => (
          <Fragment key={action.id}>
            {index > 0 && rows[index - 1].group !== action.group && <ContextMenuDivider as="div" />}
            {renderRow(action)}
            {action.id === 'follow' && (
              <ContextMenuRowButton
                icon={<Icons.settings size={16} aria-hidden />}
                rowClassName="min-h-12"
                onClick={() => closeSheetThen(() => openOverlayHash('settings', 'notifications'))}>
                Notification settings
              </ContextMenuRowButton>
            )}
          </Fragment>
        ))}
      </div>
    </SheetLayout>
  )
}
