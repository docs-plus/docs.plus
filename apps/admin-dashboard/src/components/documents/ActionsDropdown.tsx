import {
  autoUpdate,
  flip,
  FloatingPortal,
  offset,
  shift,
  useClick,
  useDismiss,
  useFloating,
  useInteractions,
  useRole
} from '@floating-ui/react'
import { clsx } from 'clsx'
import { type ReactNode, useState } from 'react'
import type { IconType } from 'react-icons'
import {
  LuEllipsisVertical,
  LuExternalLink,
  LuEye,
  LuEyeOff,
  LuLock,
  LuLockOpen,
  LuTrash2
} from 'react-icons/lu'

import { APP_URL } from '@/constants/config'
import type { Document } from '@/types'

interface ActionsDropdownProps {
  doc: Document
  onTogglePrivate: () => void
  onToggleReadOnly: () => void
  onDelete: () => void
  isUpdating: boolean
}

export function ActionsDropdown({
  doc,
  onTogglePrivate,
  onToggleReadOnly,
  onDelete,
  isUpdating
}: ActionsDropdownProps) {
  const [isOpen, setIsOpen] = useState(false)
  const open = isOpen && !isUpdating

  const { refs, floatingStyles, context } = useFloating({
    open,
    onOpenChange: setIsOpen,
    placement: 'bottom-end',
    strategy: 'fixed',
    whileElementsMounted: autoUpdate,
    middleware: [offset(4), flip({ padding: 8 }), shift({ padding: 8 })]
  })

  const click = useClick(context, { enabled: !isUpdating })
  const dismiss = useDismiss(context)
  const role = useRole(context, { role: 'menu' })
  const { getReferenceProps, getFloatingProps } = useInteractions([click, dismiss, role])

  const openDocument = () => window.open(`${APP_URL}/${doc.docId}`, '_blank', 'noopener,noreferrer')
  const act = (fn: () => void) => () => {
    setIsOpen(false)
    fn()
  }

  return (
    <>
      <button
        ref={refs.setReference}
        type="button"
        className="btn btn-ghost btn-sm btn-square"
        disabled={isUpdating}
        aria-label="Document actions"
        {...getReferenceProps()}>
        {isUpdating ? (
          <span className="loading loading-spinner loading-xs" />
        ) : (
          <LuEllipsisVertical className="h-4 w-4" aria-hidden />
        )}
      </button>
      {open && (
        <FloatingPortal>
          <ul
            ref={refs.setFloating}
            style={floatingStyles}
            className="bg-base-100 border-base-300 rounded-box z-50 m-0 flex w-56 list-none flex-col border p-1.5 shadow-xl"
            {...getFloatingProps()}>
            <MenuRow icon={LuExternalLink} onClick={act(openDocument)}>
              Open in new tab
            </MenuRow>
            <MenuDivider />
            <MenuRow icon={doc.isPrivate ? LuLockOpen : LuLock} onClick={act(onTogglePrivate)}>
              {doc.isPrivate ? 'Make public' : 'Make private'}
            </MenuRow>
            <MenuRow icon={doc.readOnly ? LuEyeOff : LuEye} onClick={act(onToggleReadOnly)}>
              {doc.readOnly ? 'Remove read-only' : 'Make read-only'}
            </MenuRow>
            <MenuDivider />
            <MenuRow icon={LuTrash2} danger onClick={act(onDelete)}>
              Delete document
            </MenuRow>
          </ul>
        </FloatingPortal>
      )}
    </>
  )
}

interface MenuRowProps {
  icon: IconType
  onClick: () => void
  danger?: boolean
  children: ReactNode
}

/** Mirrors the webapp `ContextMenuRow`: `base-200` hover, `text-error` danger, dimmed idle icon. */
function MenuRow({ icon: Icon, onClick, danger = false, children }: MenuRowProps) {
  return (
    <li role="none">
      <button
        type="button"
        role="menuitem"
        onClick={onClick}
        className={clsx(
          'rounded-field hover:bg-base-200 focus-visible:bg-base-200 focus-visible:ring-primary active:bg-base-300 flex w-full cursor-pointer items-center gap-2.5 px-2.5 py-2 text-left text-sm font-medium transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-inset',
          danger && 'text-error'
        )}>
        <Icon className={clsx('h-4 w-4 shrink-0', !danger && 'opacity-70')} aria-hidden />
        {children}
      </button>
    </li>
  )
}

function MenuDivider() {
  return <li role="separator" aria-hidden className="bg-base-300 my-1 h-px shrink-0" />
}
