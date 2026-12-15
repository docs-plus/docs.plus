import Button from '@components/ui/Button'
import { useShortcutPlatform } from '@hooks/useShortcutHint'
import { Icons } from '@icons'
import { useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { headingChat } from '@services/headingChat'
import { useChatWindowsStore } from '@stores'
import { resolveReturnDock } from '@utils/resolveDesktopPadGeometry'
import { ariaKeyShortcuts, formatShortcut, SHORTCUTS } from '@utils/shortcuts'
import { twMerge } from '@utils/twMerge'

type Props = {
  className?: string
}

/**
 * Right window/exit capsule inside `ChatroomToolbar` (pure shipped `bg-base-200 rounded-field`):
 * - Full Chat Mode: labeled `[ ← Doc ]` exit pill returning to the prior dock.
 * - Right / Bottom Dock: `[ ⤢  × ]` twin capsule (Open Full Chat + Close chat).
 */
export const LayoutSwitcher = ({ className }: Props) => {
  const effectiveLayout = useDesktopPadGeometry((g) => g.effectiveLayout)
  const preferredDock = useDesktopPadGeometry((g) => g.preferredDock)
  const canDockRight = useDesktopPadGeometry((g) => g.canDockRight)
  const parkedCount = useChatWindowsStore((s) => s.parkedTray?.length ?? 0)

  const isFull = effectiveLayout === 'full'
  const returnDock = resolveReturnDock(preferredDock, canDockRight)
  const platform = useShortcutPlatform()
  const fullShortcutHint = formatShortcut(SHORTCUTS.chatFull, platform)
  const fullShortcutAria = ariaKeyShortcuts(SHORTCUTS.chatFull, platform)

  const returnTip =
    parkedCount > 0
      ? `Back to doc · resume ${parkedCount} float${parkedCount === 1 ? '' : 's'} (Esc)`
      : returnDock === 'right'
        ? 'Return to Right Dock (Esc)'
        : 'Return to Bottom Dock (Esc)'

  const handleToggleFull = () => {
    headingChat.setLayout('toggle-full')
  }

  const handleClose = () => {
    headingChat.close('interactive')
  }

  return (
    <div
      role="group"
      aria-label="Window controls"
      className={twMerge(
        "bg-base-200 rounded-field [[data-theme='docsplus-dark-hc']_&]:border-base-300 flex shrink-0 items-center [[data-theme='docsplus-dark-hc']_&]:border",
        className
      )}>
      {isFull ? (
        <Button
          variant="ghost"
          size="sm"
          data-testid="chat-layout-full-toggle"
          data-chat-layout-full-toggle="true"
          startIcon={Icons.back}
          iconSize={15}
          tooltip={returnTip}
          aria-label="Back to document"
          onClick={handleToggleFull}
          className="text-base-content hover:text-base-content hover:bg-base-300 focus-visible:ring-primary text-meta rounded-field h-8 min-h-8 gap-1.5 pr-2.5 pl-2 font-semibold whitespace-nowrap focus-visible:ring-2 focus-visible:outline-none motion-safe:transition-colors pointer-coarse:h-9 pointer-coarse:min-h-9 pointer-coarse:pr-3 pointer-coarse:pl-2.5 [&_svg]:stroke-[1.75]">
          <span>Doc</span>
        </Button>
      ) : (
        <>
          <Button
            variant="ghost"
            shape="square"
            size="sm"
            data-testid="chat-layout-full-toggle"
            data-chat-layout-full-toggle="true"
            startIcon={Icons.maximize2}
            iconSize={16}
            tooltip={`Open Full Chat (${fullShortcutHint})`}
            aria-label="Open Full Chat"
            aria-keyshortcuts={fullShortcutAria}
            onClick={handleToggleFull}
            className="text-base-content/70 hover:text-base-content hover:bg-base-300 focus-visible:ring-primary rounded-field size-8 min-h-8 min-w-8 p-0 focus-visible:ring-2 focus-visible:outline-none motion-safe:transition-colors pointer-coarse:size-9 pointer-coarse:min-h-9 pointer-coarse:min-w-9 [&_svg]:stroke-[1.75]"
          />
          <Button
            variant="ghost"
            shape="square"
            size="sm"
            data-testid="chat-close-btn"
            startIcon={Icons.close}
            iconSize={16}
            tooltip="Close chat"
            aria-label="Close chat"
            onClick={handleClose}
            className="text-base-content/70 focus-visible:ring-primary rounded-field hover:bg-error/15 size-8 min-h-8 min-w-8 p-0 hover:text-[var(--error-ink)] focus-visible:ring-2 focus-visible:outline-none motion-safe:transition-colors pointer-coarse:size-9 pointer-coarse:min-h-9 pointer-coarse:min-w-9 [&_svg]:stroke-[1.75]"
          />
        </>
      )}
    </div>
  )
}
