import Button from '@components/ui/Button'
import { Icons } from '@icons'
import { useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { headingChat } from '@services/headingChat'
import { isApplePlatform } from '@utils/platform'
import { resolveFlipDockTarget, resolveReturnDock } from '@utils/resolveDesktopPadGeometry'
import { twMerge } from '@utils/twMerge'

import { chatToolbarIconButtonClassName } from './ShareButton'

type Props = {
  className?: string
}

/**
 * Desktop chatroom layout switcher inside `ChatroomToolbar` (2-button VS Code pattern):
 * Button 1 flips dock side (`bottom <-> right`); Button 2 toggles Full Chat Mode with
 * an always-visible `"Back to doc"` label in Full mode.
 */
export const LayoutSwitcher = ({ className }: Props) => {
  const effectiveLayout = useDesktopPadGeometry((g) => g.effectiveLayout)
  const preferredDock = useDesktopPadGeometry((g) => g.preferredDock)
  const canDockRight = useDesktopPadGeometry((g) => g.canDockRight)

  const isFull = effectiveLayout === 'full'
  const flipTarget = resolveFlipDockTarget(effectiveLayout, preferredDock)
  const flipDisabled = flipTarget === 'right' && !canDockRight
  const returnDock = resolveReturnDock(preferredDock, canDockRight)

  const fullShortcutHint = isApplePlatform() ? '⌘⇧↵' : 'Ctrl+Shift+Enter'

  const handleFlipDock = () => {
    if (flipDisabled) return
    headingChat.setLayout('flip-dock')
  }

  const handleToggleFull = () => {
    headingChat.setLayout('toggle-full')
  }

  return (
    <div className={twMerge('bg-base-200 rounded-field flex items-center', className)}>
      <Button
        variant="ghost"
        shape="square"
        size="sm"
        aria-disabled={flipDisabled || undefined}
        data-testid="chat-layout-flip"
        startIcon={flipTarget === 'bottom' ? Icons.panelBottom : Icons.panelRight}
        iconSize={16}
        tooltip={
          flipTarget === 'bottom'
            ? 'Dock to bottom'
            : canDockRight
              ? 'Dock to right'
              : 'Widen window to dock right'
        }
        aria-label={flipTarget === 'bottom' ? 'Dock chat to bottom' : 'Dock chat to right'}
        onClick={handleFlipDock}
        className={twMerge(
          chatToolbarIconButtonClassName,
          'motion-safe:transition-colors [&_svg]:stroke-[1.75]',
          flipDisabled &&
            'text-base-content/40 hover:text-base-content/40 cursor-not-allowed hover:bg-transparent'
        )}
      />
      <Button
        variant="ghost"
        shape={isFull ? undefined : 'square'}
        size="sm"
        data-testid="chat-layout-full-toggle"
        data-chat-layout-full-toggle="true"
        startIcon={isFull ? Icons.minimize2 : Icons.maximize2}
        iconSize={16}
        tooltip={
          isFull
            ? returnDock === 'right'
              ? 'Return to right dock (Esc)'
              : 'Return to bottom dock (Esc)'
            : `Full chat mode (${fullShortcutHint})`
        }
        aria-label={isFull ? 'Back to document' : 'Expand to full chat mode'}
        onClick={handleToggleFull}
        className={twMerge(
          chatToolbarIconButtonClassName,
          'rounded-field motion-safe:transition-colors [&_svg]:stroke-[1.75]',
          isFull &&
            'text-base-content gap-1.5 px-2.5 font-medium whitespace-nowrap @max-[520px]/chat:px-1.5'
        )}>
        {isFull ? <span className="@max-[520px]/chat:hidden">Back to doc</span> : null}
      </Button>
    </div>
  )
}
