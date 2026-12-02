import {
  autoUpdate,
  flip,
  FloatingFocusManager,
  FloatingList,
  FloatingPortal,
  offset,
  shift,
  useClick,
  useDismiss,
  useFloating,
  useInteractions,
  useListItem,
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
}

export function ActionsDropdown({
  doc,
  onInspect,
  onTogglePrivate,
  onToggleReadOnly,
  onDelete
}: ActionsDropdownProps) {
  const [isOpen, setIsOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState<number | null>(null)
  const listRef = useRef<Array<HTMLElement | null>>([])

  const isTrashed = doc.deletedAt !== null
  const isOwnerless = doc.ownerId === null
  const canLock = !isTrashed && !isOwnerless
  const labelTitle = doc.title || doc.docId

  const { refs, floatingStyles, context } = useFloating({
    open: isOpen,
    onOpenChange: setIsOpen,
    placement: 'bottom-end',
    strategy: 'fixed',
    whileElementsMounted: autoUpdate,
    middleware: [offset(4), flip({ padding: 8 }), shift({ padding: 8 })]
  })

  const click = useClick(context)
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

  return (
    <div onClick={(e) => e.stopPropagation()}>
      <button
        ref={refs.setReference}
        type="button"
        className="btn btn-ghost btn-sm btn-square"
        aria-label={`Actions for ${labelTitle}`}
        {...getReferenceProps()}>
        <LuEllipsisVertical className="h-4 w-4" aria-hidden />
      </button>

      {isOpen && (
        <FloatingPortal>
          <FloatingFocusManager context={context} modal={false} initialFocus={refs.floating}>
            <ul
              ref={refs.setFloating}
              style={floatingStyles}
              className="bg-base-100 border-base-300 rounded-box z-50 m-0 flex w-56 list-none flex-col border p-1.5 shadow-[var(--shadow-overlay)] outline-none"
              {...getFloatingProps()}>
              <FloatingList elementsRef={listRef}>
                <MenuRow
                  icon={LuInfo}
                  activeIndex={activeIndex}
                  getItemProps={getItemProps}
                  onClick={act(onInspect)}>
                  Inspect pad
                </MenuRow>
                {!isTrashed && (
                  <MenuRow
                    icon={LuExternalLink}
                    activeIndex={activeIndex}
                    getItemProps={getItemProps}
                    onClick={act(openDocument)}>
                    Open pad
                  </MenuRow>
                )}
                <MenuDivider />
                <MenuRow
                  icon={doc.isPrivate ? LuLockOpen : LuLock}
                  activeIndex={activeIndex}
                  getItemProps={getItemProps}
                  disabled={isTrashed || (!doc.isPrivate && isOwnerless)}
                  onClick={act(onTogglePrivate)}>
                  {doc.isPrivate ? 'Make public' : 'Set invite only'}
                </MenuRow>
                <MenuRow
                  icon={doc.readOnly ? LuEyeOff : LuEye}
                  activeIndex={activeIndex}
                  getItemProps={getItemProps}
                  disabled={isTrashed || doc.isPrivate || (!doc.readOnly && isOwnerless)}
                  onClick={act(onToggleReadOnly)}>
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
                  icon={LuTrash2}
                  activeIndex={activeIndex}
                  getItemProps={getItemProps}
                  danger
                  onClick={act(onDelete)}>
                  Purge permanently
                </MenuRow>
              </FloatingList>
            </ul>
          </FloatingFocusManager>
        </FloatingPortal>
      )}
    </div>
  )
}

interface MenuRowProps {
  icon: IconType
  onClick: () => void
  activeIndex: number | null
  getItemProps: ReturnType<typeof useInteractions>['getItemProps']
  danger?: boolean
  disabled?: boolean
  children: ReactNode
}

function MenuRow({
  icon: Icon,
  onClick,
  activeIndex,
  getItemProps,
  danger = false,
  disabled = false,
  children
}: MenuRowProps) {
  const { ref, index } = useListItem()

  return (
    <li role="none">
      <button
        ref={ref}
        type="button"
        role="menuitem"
        disabled={disabled}
        tabIndex={activeIndex === index ? 0 : -1}
        className={clsx(
          'rounded-field focus-visible:bg-base-200 focus-visible:ring-primary enabled:hover:bg-base-200 enabled:active:bg-base-300 flex w-full cursor-pointer items-center gap-2.5 px-2.5 py-2 text-left text-sm font-medium transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-45',
          danger && 'text-[var(--error-ink)]'
        )}
        {...getItemProps({ onClick })}>
        <Icon className={clsx('h-4 w-4 shrink-0', !danger && 'opacity-70')} aria-hidden />
        {children}
      </button>
    </li>
  )
}

function MenuDivider() {
  return <li role="separator" aria-hidden className="bg-base-300 my-1 h-px shrink-0" />
}
