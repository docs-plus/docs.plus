import { announcePolite } from '@components/ui/AppLiveAnnouncer'
import { popoverPanelClassName } from '@components/ui/Popover'
import { Tooltip } from '@components/ui/Tooltip'
import { useOverlayTransition } from '@components/ui/useOverlayTransition'
import {
  autoUpdate,
  flip,
  FloatingPortal,
  offset,
  safePolygon,
  shift,
  useDismiss,
  useFloating,
  useFocus,
  useHover,
  useInteractions,
  useRole
} from '@floating-ui/react'
import { Icons } from '@icons'
import { usePadOverlay } from '@services/overlayRegistry'
import { useStore } from '@stores'
import type { ProviderStatus } from '@types'
import { openInlineSignInDialog } from '@utils/openInlineSignInDialog'
import { getNeedsAuthCopy, isProviderDisconnected } from '@utils/providerCollabStatus'
import { twMerge } from '@utils/twMerge'
import { type ReactNode, useEffect, useRef, useState } from 'react'

type StatusPresentation = {
  icon: ReactNode
  text: string
  ariaLabel: string
  cardTitle: string
  cardBody: string | null
  cardFooter: string
  className: string
  // The mirror warning renders beside the save state, never in its place.
  mirrorWarning: boolean
}

type PresentationOptions = {
  contentForkError?: boolean
  mirrorWriteFailed?: boolean
  lastSavedAt?: number | null
  now?: number
}

const MIRROR_WARNING_TEXT = 'No offline copy'
const MIRROR_WARNING_TOOLTIP =
  'This browser stopped saving an offline copy of this document. Your changes still save to the server.'
const RELATIVE_TIME_TICK_MS = 15_000

function formatSavedAgo(savedAt: number, now: number): string {
  const diffSec = Math.max(0, Math.floor((now - savedAt) / 1000))
  if (diffSec < 60) return 'Saved just now'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `Saved ${diffMin}m ago`
  const diffHours = Math.floor(diffMin / 60)
  if (diffHours < 24) return `Saved ${diffHours}h ago`
  const diffDays = Math.floor(diffHours / 24)
  return `Saved ${diffDays}d ago`
}

function statusPresentation(
  status: ProviderStatus,
  {
    contentForkError,
    mirrorWriteFailed,
    lastSavedAt = null,
    now = Date.now()
  }: PresentationOptions = {}
): StatusPresentation {
  const mirrorWarning = Boolean(mirrorWriteFailed)

  switch (status) {
    case 'saving':
      return {
        icon: <Icons.sync className="animate-spin" size={18} aria-hidden />,
        text: 'Saving…',
        ariaLabel: 'Saving your changes. Open version history',
        cardTitle: 'Saving your changes…',
        cardBody: 'Some changes are not saved yet.',
        cardFooter: 'Click to open version history',
        className: 'text-base-content/60',
        mirrorWarning
      }
    case 'synced':
      return {
        icon: <Icons.cloudUpload size={18} aria-hidden />,
        text: 'Saving…',
        ariaLabel: 'Saving your changes. Open version history',
        cardTitle: 'Saving your changes…',
        cardBody: 'Synced with collaborators. Finishing save…',
        cardFooter: 'Click to open version history',
        className: 'text-base-content/60',
        mirrorWarning
      }
    case 'saved':
      return {
        icon: <Icons.cloudCheck size={18} aria-hidden />,
        text: '',
        ariaLabel: 'All changes saved. Open version history',
        cardTitle: 'All changes saved',
        cardBody: lastSavedAt !== null ? formatSavedAgo(lastSavedAt, now) : null,
        cardFooter: 'Click to open version history',
        className: 'text-base-content/60',
        mirrorWarning
      }
    case 'offline':
      return {
        icon: <Icons.wifiOff size={18} aria-hidden />,
        text: 'Offline',
        ariaLabel: 'Offline. Open version history',
        cardTitle: 'Offline',
        cardBody: mirrorWriteFailed
          ? 'This browser cannot save an offline copy. Keep this tab open until you reconnect.'
          : 'Changes stay in this browser and will sync when you reconnect.',
        cardFooter: 'Click to open version history',
        className: 'text-[var(--warning-ink)]',
        mirrorWarning
      }
    case 'error':
      // Content-fork freeze is terminal (schema/version mismatch) and only a
      // reload recovers it — never tell the user their changes will still sync.
      if (contentForkError) {
        return {
          icon: <Icons.cloudOff size={18} aria-hidden />,
          text: 'Reload',
          ariaLabel: 'Tab out of date. Reload the page to keep editing',
          cardTitle: 'Tab out of date',
          cardBody:
            'This tab stopped syncing to protect your work. Reload the page to keep editing.',
          cardFooter: 'Click to reload the page',
          className: 'text-[var(--error-ink)]',
          mirrorWarning
        }
      }
      return {
        icon: <Icons.cloudOff size={18} aria-hidden />,
        text: 'Error',
        ariaLabel: 'Connection error. Open version history',
        cardTitle: 'Connection error',
        cardBody: "Changes will sync when the connection is restored — don't close the tab.",
        cardFooter: 'Click to open version history',
        className: 'text-[var(--error-ink)]',
        mirrorWarning
      }
    case 'unauthenticated': {
      const { chip, title, body } = getNeedsAuthCopy()
      return {
        icon: <Icons.cloudOff size={18} aria-hidden />,
        text: chip,
        ariaLabel: `${title}. Sign in to keep editing`,
        cardTitle: title,
        cardBody: body,
        cardFooter: 'Click to sign in',
        className: 'text-[var(--warning-ink)]',
        mirrorWarning
      }
    }
    default: {
      const _exhaustive: never = status
      return _exhaustive
    }
  }
}

// Tooltips never open on touch, so the warning keeps its text when it stands alone.
const MirrorWarning = ({ withText, className }: { withText: boolean; className: string }) => (
  <Tooltip title={MIRROR_WARNING_TOOLTIP} placement="bottom">
    <div
      role="img"
      aria-label={MIRROR_WARNING_TEXT}
      className={twMerge(
        'rounded-field flex shrink-0 cursor-default items-center gap-1.5 py-1 text-sm font-medium whitespace-nowrap text-[var(--warning-ink)]',
        withText ? 'hover:bg-base-200 px-3 transition-colors' : 'px-1',
        className
      )}>
      <Icons.alert size={18} aria-hidden />
      {withText && <span>{MIRROR_WARNING_TEXT}</span>}
    </div>
  </Tooltip>
)

// compact: surfaces with little room (mobile header) hide the healthy save state
// and only raise the chip on error/offline/unauthenticated or a failed mirror.
const ProviderSyncStatus = ({
  compact = false,
  onSignIn = openInlineSignInDialog
}: {
  compact?: boolean
  onSignIn?: () => void
}) => {
  const providerStatus = useStore((state) => state.settings.providerStatus)
  const providerSyncing = useStore((state) => state.settings.editor.providerSyncing)
  const contentForkError = useStore((state) => state.settings.contentForkError)
  const mirrorWriteFailed = useStore((state) => state.settings.mirrorWriteFailed)
  const lastSavedAt = useStore((state) => state.settings.lastSavedAt)

  const [cardOpen, setCardOpen] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  const disconnected = isProviderDisconnected(providerStatus)
  const showInteractiveTrigger =
    !(compact && !disconnected) && !(providerSyncing && !disconnected && !compact)
  const effectiveOpen = showInteractiveTrigger && cardOpen

  useEffect(() => {
    if (!showInteractiveTrigger) setCardOpen(false)
  }, [showInteractiveTrigger])

  // Refresh the relative timestamp only while the L1 card is open and a save has been recorded.
  useEffect(() => {
    if (!effectiveOpen || lastSavedAt === null) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), RELATIVE_TIME_TICK_MS)
    return () => clearInterval(timer)
  }, [effectiveOpen, lastSavedAt])

  // Announce only meaningful connection/recovery transitions through the single app live region.
  const prevRef = useRef({
    status: providerStatus,
    contentForkError: Boolean(contentForkError),
    needsRecoveryAnnounce:
      providerStatus === 'offline' || (providerStatus === 'error' && !contentForkError)
  })

  useEffect(() => {
    const prev = prevRef.current
    const isFork = Boolean(contentForkError)

    if (isFork && !prev.contentForkError) {
      announcePolite('This tab stopped syncing. Reload the page to keep editing.')
      prev.needsRecoveryAnnounce = false
    } else if (providerStatus === 'offline' && prev.status !== 'offline') {
      announcePolite('Offline. Changes stay in this browser until you reconnect.')
      prev.needsRecoveryAnnounce = true
    } else if (providerStatus === 'error' && !isFork) {
      prev.needsRecoveryAnnounce = true
    } else if (providerStatus === 'saved' && prev.needsRecoveryAnnounce && !providerSyncing) {
      announcePolite('Back online.')
      prev.needsRecoveryAnnounce = false
    } else if (providerStatus === 'unauthenticated') {
      prev.needsRecoveryAnnounce = false
    }

    prev.status = providerStatus
    prev.contentForkError = isFork
  }, [providerStatus, contentForkError, providerSyncing])

  const { refs, floatingStyles, context } = useFloating({
    placement: 'bottom-start',
    strategy: 'fixed',
    open: effectiveOpen,
    onOpenChange: setCardOpen,
    whileElementsMounted: autoUpdate,
    transform: false,
    middleware: [offset(6), flip({ padding: 8 }), shift({ padding: 8 })]
  })

  const hover = useHover(context, {
    enabled: showInteractiveTrigger,
    mouseOnly: true,
    delay: { open: 150, close: 100 },
    handleClose: safePolygon({ buffer: 8 })
  })
  const focus = useFocus(context, {
    enabled: showInteractiveTrigger,
    visibleOnly: true
  })
  const dismiss = useDismiss(context, {
    enabled: showInteractiveTrigger,
    referencePress: true
  })
  const role = useRole(context, { role: 'tooltip' })

  const { getReferenceProps, getFloatingProps } = useInteractions([hover, focus, dismiss, role])

  usePadOverlay(effectiveOpen, {
    layer: 'passive',
    dismissOnLayoutSwitch: true,
    dismiss: () => setCardOpen(false)
  })

  const { isMounted, styles: transitionStyles } = useOverlayTransition(context)

  const config = statusPresentation(providerStatus, {
    contentForkError,
    mirrorWriteFailed,
    lastSavedAt,
    now
  })

  if (compact && !disconnected && !config.mirrorWarning) return null

  // Opacity-only entry tier: the mobile chip lives in the sticky header, which
  // rides the visualViewport machinery — never use transform-based animations here.
  const entryClassName = compact ? 'motion-safe:animate-[doc-content-in_120ms_ease-out_both]' : ''

  if (compact && !disconnected) {
    return <MirrorWarning withText className={entryClassName} />
  }

  const warning = config.mirrorWarning ? (
    <MirrorWarning withText={false} className={entryClassName} />
  ) : null

  // First-sync window (S1–S2): the shell is real but the document hasn't arrived yet.
  if (providerSyncing && !disconnected && !compact) {
    return (
      <>
        <Tooltip title="Loading the latest version of this document…" placement="bottom">
          <div className="text-base-content/70 hover:bg-base-200 rounded-field flex h-7 shrink-0 cursor-default items-center gap-1.5 px-3 py-1 text-sm font-medium whitespace-nowrap transition-colors max-md:min-w-7 max-md:justify-center max-md:px-1.5">
            <Icons.sync className="animate-spin" size={18} aria-hidden />
            <span className="max-md:sr-only">Connecting</span>
          </div>
        </Tooltip>
        {warning}
      </>
    )
  }

  const handleClick = () => {
    setCardOpen(false)
    if (providerStatus === 'unauthenticated') {
      onSignIn()
      return
    }
    if (providerStatus === 'error' && contentForkError) {
      window.location.reload()
      return
    }
    window.location.hash = 'history'
  }

  const triggerClassName = twMerge(
    'rounded-field hover:bg-base-200 focus-visible:ring-primary flex h-7 shrink-0 cursor-pointer items-center gap-1.5 py-1 text-sm font-medium whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:outline-none',
    config.text ? 'px-2.5' : 'min-w-7 justify-center px-1.5',
    // The folded desktop header shows the icon only; `aria-label` keeps the full name.
    config.text && !compact && 'max-md:min-w-7 max-md:justify-center max-md:px-1.5',
    config.className,
    entryClassName
  )

  return (
    <>
      <button
        ref={refs.setReference}
        type="button"
        aria-label={config.ariaLabel}
        className={triggerClassName}
        {...getReferenceProps({ onClick: handleClick })}>
        {config.icon}
        {config.text && (
          <span className={compact ? undefined : 'max-md:hidden'}>{config.text}</span>
        )}
      </button>
      {isMounted && (
        <FloatingPortal>
          <div
            ref={refs.setFloating}
            style={{ ...floatingStyles, ...transitionStyles }}
            className={twMerge(
              popoverPanelClassName,
              'w-64 max-w-[calc(100vw-1rem)] p-3 text-left'
            )}
            {...getFloatingProps()}>
            <p className="text-base-content text-sm font-semibold">{config.cardTitle}</p>
            {config.cardBody && (
              <p className="text-base-content/70 text-meta mt-1">{config.cardBody}</p>
            )}
            <p className="text-base-content/60 text-meta border-base-300 mt-2 border-t pt-2">
              {config.cardFooter}
            </p>
          </div>
        </FloatingPortal>
      )}
      {warning}
    </>
  )
}

export default ProviderSyncStatus
