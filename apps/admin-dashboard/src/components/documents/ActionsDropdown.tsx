import {
  autoUpdate,
  flip,
  FloatingFocusManager,
  FloatingPortal,
  offset,
  shift,
  useClick,
  useDismiss,
  useFloating,
  useInteractions,
  useListNavigation,
  useRole
} from '@floating-ui/react'
import { clsx } from 'clsx'
import { type ReactNode, useRef, useState } from 'react'
import type { IconType } from 'react-icons'
import {
  LuEllipsisVertical,
  LuExternalLink,
  LuEye,
  LuEyeOff,
  LuInfo,
  LuLock,
  LuLockOpen,
  LuTrash2
} from 'react-icons/lu'

import { APP_URL } from '@/constants/config'
import type { Document } from '@/types'

interface ActionsDropdownProps {
  doc: Document
  onInspect: () => void
  onTogglePrivate: () => void
  onToggleReadOnly: () => void
  onDelete: () => void
  isUpdating: boolean
}

export function ActionsDropdown({
  doc,
  onInspect,
  onTogglePrivate,
  onToggleReadOnly,
  onDelete,
  isUpdating
}: ActionsDropdownProps) {
  const [isOpen, setIsOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState<number | null>(null)
  const listRef = useRef<Array<HTMLButtonElement | null>>([])

  const open = isOpen && !isUpdating
  const isTrashed = doc.deletedAt !== null
  const isOwnerless = doc.ownerId === null
  const canLock = !isTrashed && !isOwnerless
  const labelTitle = doc.title || doc.docId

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
  const listNavigation = useListNavigation(context, {
    listRef,
    activeIndex,
    onNavigate: setActiveIndex,
    loop: true
  })

  const { getReferenceProps, getFloatingProps, getItemProps } = useInteractions([
    click,
    dismiss,
    role,
    listNavigation
  ])

  const openDocument = () =>
    window.open(`${APP_URL}/${encodeURIComponent(doc.docId)}`, '_blank', 'noopener,noreferrer')

  const act = (fn: () => void) => () => {
    setIsOpen(false)
    fn()
  }

  let idx = 0

  return (
    <div onClick={(e) => e.stopPropagation()}>
      <button
        ref={refs.setReference}
        type="button"
        className="btn btn-ghost btn-sm btn-square"
        disabled={isUpdating}
        aria-label={`Actions for ${labelTitle}`}
        {...getReferenceProps()}>
        {isUpdating ? (
          <span className="loading loading-spinner loading-xs" />
        ) : (
          <LuEllipsisVertical className="h-4 w-4" aria-hidden />
        )}
      </button>

      {open && (
        <FloatingPortal>
          <FloatingFocusManager context={context} modal={false}>
            <ul
              ref={refs.setFloating}
              style={floatingStyles}
              className="bg-base-100 border-base-300 rounded-box z-50 m-0 flex w-56 list-none flex-col border p-1.5 shadow-[var(--shadow-overlay)] outline-none"
              {...getFloatingProps()}>
              <MenuRow
                ref={(el) => {
                  listRef.current[0] = el
                }}
                icon={LuInfo}
                onClick={act(onInspect)}
                itemProps={getItemProps()}>
                Inspect pad
              </MenuRow>
              {!isTrashed && (
                <MenuRow
                  ref={(el) => {
                    listRef.current[++idx] = el
                  }}
                  icon={LuExternalLink}
                  onClick={act(openDocument)}
                  itemProps={getItemProps()}>
                  Open pad
                </MenuRow>
              )}
              <MenuDivider />
              <MenuRow
                ref={(el) => {
                  listRef.current[++idx] = el
                }}
                icon={doc.isPrivate ? LuLockOpen : LuLock}
                disabled={!doc.isPrivate && !canLock}
                onClick={act(onTogglePrivate)}
                itemProps={getItemProps()}>
                {doc.isPrivate ? 'Make public' : 'Set invite only'}
              </MenuRow>
              <MenuRow
                ref={(el) => {
                  listRef.current[++idx] = el
                }}
                icon={doc.readOnly ? LuEyeOff : LuEye}
                disabled={(!doc.readOnly && !canLock) || doc.isPrivate}
                onClick={act(onToggleReadOnly)}
                itemProps={getItemProps()}>
                {doc.readOnly ? 'Allow editing' : 'Set read-only'}
              </MenuRow>
              {!canLock && (
                <li className="text-base-content/55 px-2.5 py-1 text-xs">
                  {isTrashed
                    ? 'Trashed pads cannot change access.'
                    : 'Assign an owner before locking.'}
                </li>
              )}
              <MenuDivider />
              <MenuRow
                ref={(el) => {
                  listRef.current[++idx] = el
                }}
                icon={LuTrash2}
                danger
                onClick={act(onDelete)}
                itemProps={getItemProps()}>
                Purge permanently
              </MenuRow>
            </ul>
          </FloatingFocusManager>
        </FloatingPortal>
      )}
    </div>
  )
}

interface MenuRowProps {
  ref?: React.Ref<HTMLButtonElement>
  icon: IconType
  onClick: () => void
  danger?: boolean
  disabled?: boolean
  itemProps: Record<string, unknown>
  children: ReactNode
}

function MenuRow({
  ref,
  icon: Icon,
  onClick,
  danger = false,
  disabled = false,
  itemProps,
  children
}: MenuRowProps) {
  return (
    <li role="none">
      <button
        ref={ref}
        type="button"
        role="menuitem"
        disabled={disabled}
        onClick={onClick}
        className={clsx(
          'rounded-field hover:bg-base-200 focus-visible:bg-base-200 focus-visible:ring-primary active:bg-base-300 flex w-full cursor-pointer items-center gap-2.5 px-2.5 py-2 text-left text-sm font-medium transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-45',
          danger && 'text-[var(--error-ink)]'
        )}
        {...itemProps}>
        <Icon className={clsx('h-4 w-4 shrink-0', !danger && 'opacity-70')} aria-hidden />
        {children}
      </button>
    </li>
  )
}

function MenuDivider() {
  return <li role="separator" aria-hidden className="bg-base-300 my-1 h-px shrink-0" />
}
