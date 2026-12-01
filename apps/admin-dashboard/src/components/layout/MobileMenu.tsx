import {
  FloatingFocusManager,
  FloatingOverlay,
  FloatingPortal,
  useDismiss,
  useFloating,
  useInteractions,
  useRole
} from '@floating-ui/react'
import { LuX } from 'react-icons/lu'

import { NavBrand, NavFooter, NavLinks } from './NavRow'

interface MobileMenuProps {
  isOpen: boolean
  onClose: () => void
}

export function MobileMenu({ isOpen, onClose }: MobileMenuProps) {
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
      <FloatingOverlay lockScroll className="z-50 flex bg-[var(--modal-scrim)] lg:hidden">
        <FloatingFocusManager context={context} modal>
          <aside
            ref={refs.setFloating}
            aria-label="Navigation menu"
            className="bg-base-100 border-base-300 flex h-full w-64 flex-col border-r shadow-[var(--shadow-overlay)] outline-none"
            {...getFloatingProps()}>
            <div className="border-base-300 flex items-center justify-between border-b px-4 py-3">
              <NavBrand onNavigate={onClose} />
              <button
                type="button"
                onClick={onClose}
                className="btn btn-ghost btn-square min-h-11 min-w-11"
                aria-label="Close navigation menu">
                <LuX className="h-5 w-5" aria-hidden />
              </button>
            </div>

            <NavLinks onNavigate={onClose} />

            {/* Theme toggle lives in the mobile top bar, so do not duplicate it here. */}
            <NavFooter hideThemeToggle />
          </aside>
        </FloatingFocusManager>
      </FloatingOverlay>
    </FloatingPortal>
  )
}
