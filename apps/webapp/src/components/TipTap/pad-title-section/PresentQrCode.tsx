import { ChunkLoadFallback } from '@components/ChunkLoadFallback'
import Button from '@components/ui/Button'
import CloseButton from '@components/ui/CloseButton'
import { QrVeil } from '@components/ui/QrVeil'
import { Icons } from '@icons'
import { browserFullscreen, PRESENT_THEMES } from '@services/desktopReadingMode'
import { usePadOverlay } from '@services/overlayRegistry'
import { type PadSurfacePayload, usePadSurfaceHost } from '@services/padSurfaceOpener'
import { padUrl } from '@services/padUrl'
import { isLightTheme, useStore, useThemeStore } from '@stores'
import { resolveGeneralAccess } from '@utils/documentAccessPolicy'
import { PAD_MAIN_ID } from '@utils/resolveDesktopPadGeometry'
import { plainTitle } from '@utils/titleWrite'
import dynamic from 'next/dynamic'
import {
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState
} from 'react'

const ICON_SIZE = 20

const QrCode = dynamic(() => import('@components/ui/QrCode'), {
  ssr: false,
  loading: (p) => (
    <ChunkLoadFallback
      {...p}
      skeleton={<div className="skeleton rounded-box aspect-square w-full" />}
    />
  )
})

interface InlineQrPreviewProps {
  value: string
  onPresent: () => void
  triggerRef?: RefObject<HTMLButtonElement | null>
}

/** Inline QR code using default `--qr-plate` with hover/focus Present veil trigger. */
export function InlineQrPreview({ value, onPresent, triggerRef }: InlineQrPreviewProps) {
  const displayUrl = value.replace(/^https?:\/\//, '')

  return (
    <div className="group/qr-box relative w-full">
      <QrCode value={value} quietZone={2} className="rounded-box w-full" />
      <button
        ref={triggerRef}
        type="button"
        onClick={onPresent}
        aria-label={`Present QR code for ${displayUrl}`}
        className="group/qr-veil rounded-box focus-visible:ring-primary absolute inset-0 cursor-pointer group-has-[[role=alert]]/qr-box:hidden focus-visible:ring-2 focus-visible:outline-none">
        <QrVeil icon={Icons.fullscreen} />
      </button>
    </div>
  )
}

interface PresentQrCodeDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  value: string
  title: string
  returnFocusRef?: RefObject<HTMLElement | null>
}

/**
 * Full-screen QR `<dialog>` hosted in PadTitle / ShareSheet so closing a popover or menu
 * never unmounts it. Uses `--qr-plate-dim` only on the dark full-screen presentation surface.
 */
export function PresentQrCodeDialog({
  open,
  onOpenChange,
  value,
  title,
  returnFocusRef
}: PresentQrCodeDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const displayUrl = value.replace(/^https?:\/\//, '')
  const appIsLight = useThemeStore((state) => isLightTheme(state.resolvedTheme))
  const [isDark, setIsDark] = useState(!appIsLight)

  usePadOverlay(open, { layer: 'modal' })

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    if (open) {
      if (!dialog.open) {
        dialog.showModal?.()
        void browserFullscreen.acquire('present-qr', stageRef.current)
      }
    } else if (dialog.open) {
      dialog.close?.()
    }
  }, [open])

  useEffect(() => {
    const dialog = dialogRef.current
    // In browser full screen the first Esc never reaches the page; close Present with it.
    // Works both when Present entered fullscreen itself AND when opened atop Read full screen
    // (Read full screen stays open because Present is a registered modal overlay).
    const onFullscreenChange = () => {
      if (!browserFullscreen.isActive() && dialog?.open) {
        void browserFullscreen.release('present-qr', { skipBrowserExit: true })
        dialog.close()
      }
    }
    document.addEventListener('fullscreenchange', onFullscreenChange)
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange)
      void browserFullscreen.release('present-qr')
    }
  }, [])

  const close = () => {
    if (dialogRef.current?.open) {
      dialogRef.current.close()
    } else {
      onOpenChange(false)
    }
  }

  // Leaving full screen drops focus to <body>, so restore it after the exit settles.
  const handleClosed = () => {
    onOpenChange(false)
    const restoreFocus = () => returnFocusRef?.current?.focus()
    if (browserFullscreen.owns('present-qr') && browserFullscreen.isActive()) {
      void browserFullscreen.release('present-qr').then(restoreFocus, restoreFocus)
    } else {
      void browserFullscreen.release('present-qr')
      restoreFocus()
    }
  }

  // Esc closes Present only; any parent overlay must not see it.
  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') event.stopPropagation()
  }

  const handleStageClick = (event: MouseEvent) => {
    if (event.target === event.currentTarget) close()
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="share-present-title"
      data-theme={isDark ? PRESENT_THEMES.dark : PRESENT_THEMES.light}
      onClose={handleClosed}
      onKeyDown={handleKeyDown}
      className={`bg-base-100 text-base-content backdrop:bg-base-100 m-0 h-dvh max-h-none w-dvw max-w-none border-0 p-0 open:motion-safe:animate-[doc-content-in_180ms_ease-out_both] ${isDark ? '[--qr-plate:var(--qr-plate-dim)]' : ''}`}>
      <div
        ref={stageRef}
        onClick={handleStageClick}
        className="bg-base-100 relative grid h-full w-full items-center justify-items-center gap-[5vh] px-[5vw] py-[5vh] text-center md:grid-cols-[auto_minmax(0,1fr)] md:justify-items-start md:gap-[5vw] md:text-left">
        <div className="w-[min(80vw,55vh)] md:w-[min(86vh,52vw)]">
          <QrCode value={value} className="rounded-box w-full" />
        </div>
        <div className="grid min-w-0 gap-[2.4vh]">
          <p className="text-base-content/60 text-[clamp(0.75rem,1.6vh,1.25rem)] font-semibold tracking-wide uppercase">
            Scan to open on your phone
          </p>
          <h2
            id="share-present-title"
            className="text-[clamp(1.5rem,5vh,4rem)] leading-tight font-bold text-balance">
            {title}
          </h2>
          <p className="text-base-content text-[clamp(1.25rem,4.6vh,3.5rem)] leading-tight font-bold break-all">
            {displayUrl}
          </p>
          <p className="text-base-content/70 text-[clamp(0.875rem,1.8vh,1.375rem)]">
            Point your camera at the code, or type the link.
          </p>
        </div>
        {/* One recipe for both controls: CloseButton's ghost square, 20px glyphs. */}
        <div className="absolute top-4 right-4 flex items-center gap-2">
          <Button
            variant="ghost"
            size="md"
            shape="square"
            onClick={() => setIsDark((dark) => !dark)}
            aria-label={isDark ? 'Use a light background' : 'Use a dark background'}
            className="text-base-content/70 hover:text-base-content focus-visible:ring-primary focus-visible:ring-2 focus-visible:outline-none">
            <span className={`swap swap-rotate ${isDark ? 'swap-active' : ''}`} aria-hidden>
              <Icons.sun size={ICON_SIZE} className="swap-on" />
              <Icons.moon size={ICON_SIZE} className="swap-off" />
            </span>
          </Button>
          <CloseButton
            onClick={close}
            size="md"
            iconSize={ICON_SIZE}
            aria-label="Close Present view"
          />
        </div>
      </div>
    </dialog>
  )
}

/**
 * Pad-level desktop host for `PresentQrCodeDialog`, mounted directly in `DesktopLayout`
 * outside `<header>` so `ShareSplitButton`, `CommandJump`, and `FullReadBar` share one dialog
 * even while `PadTitle` is hidden during Read full screen (#614).
 */
export function DesktopPresentQrHost() {
  const isPublic = useStore((state) => resolveGeneralAccess(state.settings.metadata) !== 'invite')
  const rawTitle = useStore((state) => state.settings.metadata?.title || '')
  const [open, setOpen] = useState(false)
  const returnFocusRef = useRef<HTMLElement | null>(null)

  const handleRequest = useCallback((payload?: PadSurfacePayload<'presentQr'>) => {
    const requestedEl = payload?.returnEl ?? null
    const fallbackEl =
      useStore.getState().settings.fullRead && typeof document !== 'undefined'
        ? document.getElementById(PAD_MAIN_ID)
        : typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null
    returnFocusRef.current = requestedEl ?? fallbackEl
    setOpen(true)
  }, [])

  usePadSurfaceHost('presentQr', handleRequest)

  useEffect(() => {
    if (!isPublic && open) setOpen(false)
  }, [isPublic, open])

  if (!isPublic) return null

  const shareUrl = padUrl.link({ kind: 'document' })
  const documentTitle = plainTitle(rawTitle) || 'Untitled'

  return (
    <PresentQrCodeDialog
      open={open}
      onOpenChange={setOpen}
      value={shareUrl}
      title={documentTitle}
      returnFocusRef={returnFocusRef}
    />
  )
}
