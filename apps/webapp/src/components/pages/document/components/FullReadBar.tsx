import Button from '@components/ui/Button'
import { useShortcutPlatform } from '@hooks/useShortcutHint'
import { Icons } from '@icons'
import type { FullReadSectionState, FullReadThemeChoice } from '@services/desktopReadingMode'
import { canOpenPadSurface, openPadSurface } from '@services/padSurfaceOpener'
import { useStore } from '@stores'
import { ariaKeyShortcuts, formatShortcut, SHORTCUTS } from '@utils/shortcuts'
import { plainTitle } from '@utils/titleWrite'
import { useRef } from 'react'

const ICON_SIZE = 18

const THEME_META: Record<
  FullReadThemeChoice,
  { label: string; nextHint: string; icon: typeof Icons.monitor }
> = {
  app: { label: 'App theme', nextHint: 'Switch to Dark high contrast', icon: Icons.monitor },
  dark: { label: 'Dark high contrast', nextHint: 'Switch to Light', icon: Icons.moon },
  light: { label: 'Light', nextHint: 'Switch to App theme', icon: Icons.sun }
}

interface FullReadBarProps {
  sectionState: FullReadSectionState
  onPrev: () => void
  onNext: () => void
  canDecreaseScale: boolean
  canIncreaseScale: boolean
  onDecreaseScale: () => void
  onIncreaseScale: () => void
  themeChoice: FullReadThemeChoice
  onCycleTheme: () => void
  onExit: () => void
}

/**
 * Quiet anchored top control strip for desktop Read full screen (#614).
 * Uses `text-base-content/70` minimum for 7-theme AA contrast and delegates Present QR
 * to `padSurfaceOpener` (`DesktopPresentQrHost`).
 */
export function FullReadBar({
  sectionState,
  onPrev,
  onNext,
  canDecreaseScale,
  canIncreaseScale,
  onDecreaseScale,
  onIncreaseScale,
  themeChoice,
  onCycleTheme,
  onExit
}: FullReadBarProps) {
  const platform = useShortcutPlatform()
  const rawTitle = useStore((state) => state.settings.metadata?.title || '')
  // Subscribe to access metadata so live General access flips re-evaluate `canOpenPadSurface`.
  useStore((state) => state.settings.metadata?.generalAccess)
  useStore((state) => state.settings.metadata?.isPrivate)
  const canShowQr = canOpenPadSurface('presentQr')
  const qrButtonRef = useRef<HTMLButtonElement>(null)
  const [prevStepKey, nextStepKey] = SHORTCUTS.fullReadStep

  const documentTitle = plainTitle(rawTitle).trim() || 'Untitled'
  const theme = THEME_META[themeChoice]
  const ThemeIcon = theme.icon
  const sectionCounter =
    sectionState.count > 0
      ? `Section ${sectionState.index + 1} / ${sectionState.count}`
      : 'Full screen'

  return (
    <header
      role="region"
      aria-label="Full screen reading controls"
      data-testid="full-read-bar"
      className="border-base-300 bg-base-100 text-base-content relative z-30 flex h-12 w-full shrink-0 items-center justify-between gap-3 border-b px-4 print:hidden">
      <div className="min-w-0 flex-1">
        <span className="text-base-content/70 block truncate text-sm font-medium">
          {documentTitle}
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        <Button
          variant="ghost"
          size="sm"
          shape="square"
          disabled={!sectionState.hasPrev}
          onClick={onPrev}
          tooltip={`Previous section (${formatShortcut(prevStepKey, platform)})`}
          tooltipPlacement="bottom"
          aria-label="Previous section"
          aria-keyshortcuts={ariaKeyShortcuts([prevStepKey, 'PageUp'], platform)}
          className="text-base-content/70 hover:text-base-content">
          <Icons.chevronLeft size={ICON_SIZE} aria-hidden />
        </Button>

        <span
          data-testid="full-read-section-counter"
          className="text-meta text-base-content/70 min-w-[6.5rem] px-2 text-center font-medium tabular-nums">
          {sectionCounter}
        </span>

        <Button
          variant="ghost"
          size="sm"
          shape="square"
          disabled={!sectionState.hasNext}
          onClick={onNext}
          tooltip={`Next section (${formatShortcut(nextStepKey, platform)})`}
          tooltipPlacement="bottom"
          aria-label="Next section"
          aria-keyshortcuts={ariaKeyShortcuts([nextStepKey, 'PageDown', 'Space'], platform)}
          className="text-base-content/70 hover:text-base-content">
          <Icons.chevronRight size={ICON_SIZE} aria-hidden />
        </Button>
      </div>

      <div className="flex flex-1 shrink-0 items-center justify-end gap-1">
        <Button
          variant="ghost"
          size="sm"
          shape="square"
          disabled={!canDecreaseScale}
          onClick={onDecreaseScale}
          tooltip="Smaller text"
          tooltipPlacement="bottom"
          aria-label="Smaller text"
          className="text-base-content/70 hover:text-base-content">
          <Icons.minus size={16} aria-hidden />
        </Button>

        <Button
          variant="ghost"
          size="sm"
          shape="square"
          disabled={!canIncreaseScale}
          onClick={onIncreaseScale}
          tooltip="Larger text"
          tooltipPlacement="bottom"
          aria-label="Larger text"
          className="text-base-content/70 hover:text-base-content">
          <Icons.plus size={16} aria-hidden />
        </Button>

        <Button
          variant="ghost"
          size="sm"
          shape="square"
          onClick={onCycleTheme}
          tooltip={`${theme.label} · ${theme.nextHint}`}
          tooltipPlacement="bottom"
          aria-label={`${theme.label}. ${theme.nextHint}`}
          className="text-base-content/70 hover:text-base-content">
          <ThemeIcon size={ICON_SIZE} aria-hidden />
        </Button>

        {canShowQr && (
          <>
            <span aria-hidden className="bg-base-300 mx-1 h-4 w-px shrink-0" />
            <Button
              ref={qrButtonRef}
              variant="ghost"
              size="sm"
              shape="square"
              onClick={() => openPadSurface('presentQr', { returnEl: qrButtonRef.current })}
              tooltip="Show QR code"
              tooltipPlacement="bottom"
              aria-label="Show QR code"
              className="text-base-content/70 hover:text-base-content">
              <Icons.qrCode size={ICON_SIZE} aria-hidden />
            </Button>
          </>
        )}

        <span aria-hidden className="bg-base-300 mx-1 h-4 w-px shrink-0" />

        <Button
          variant="ghost"
          size="sm"
          onClick={onExit}
          tooltip={`Exit full screen (${formatShortcut(SHORTCUTS.escape, platform)})`}
          tooltipPlacement="bottom"
          aria-label="Exit full screen"
          aria-keyshortcuts={ariaKeyShortcuts(SHORTCUTS.escape, platform)}
          className="text-base-content/80 hover:text-base-content gap-1.5 px-2.5">
          <Icons.minimize2 size={16} aria-hidden />
          <span>Exit</span>
        </Button>
      </div>
    </header>
  )
}

export default FullReadBar
