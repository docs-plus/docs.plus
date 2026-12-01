import {
  FloatingFocusManager,
  FloatingOverlay,
  FloatingPortal,
  useDismiss,
  useFloating,
  useInteractions,
  useRole
} from '@floating-ui/react'
import { type ReactNode, useId } from 'react'
import { LuX } from 'react-icons/lu'

interface DrawerProps {
  isOpen: boolean
  onClose: () => void
  title: string
  subtitle?: ReactNode
  headerActions?: ReactNode
  children: ReactNode
}

export function Drawer({ isOpen, onClose, title, subtitle, headerActions, children }: DrawerProps) {
  const titleId = useId()

  const { refs, context } = useFloating({
    open: isOpen,
    onOpenChange: (next) => {
      if (!next) onClose()
    }
  })

  const dismiss = useDismiss(context, { outsidePressEvent: 'mousedown' })
  const role = useRole(context, { role: 'dialog' })
  const { getFloatingProps } = useInteractions([dismiss, role])

  if (!isOpen) return null

  return (
    <FloatingPortal>
      <FloatingOverlay lockScroll className="z-50 flex justify-end bg-[var(--modal-scrim)]">
        <FloatingFocusManager context={context} modal>
          <aside
            ref={refs.setFloating}
            aria-labelledby={titleId}
            className="bg-base-100 border-base-300 flex h-full w-full max-w-xl flex-col border-l shadow-[var(--shadow-overlay)] outline-none"
            {...getFloatingProps()}>
            <div className="border-base-300 flex items-start justify-between gap-3 border-b px-5 py-4">
              <div className="min-w-0 flex-1">
                <h2 id={titleId} className="truncate text-base font-semibold">
                  {title}
                </h2>
                {subtitle && (
                  <div className="text-base-content/60 text-meta mt-0.5 truncate">{subtitle}</div>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {headerActions}
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close detail drawer"
                  className="btn btn-ghost btn-sm btn-square">
                  <LuX className="h-4 w-4" aria-hidden />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
          </aside>
        </FloatingFocusManager>
      </FloatingOverlay>
    </FloatingPortal>
  )
}
