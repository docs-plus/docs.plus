/**
 * Explains the value of notifications before triggering the browser's permission prompt.
 * Shares the bottom safe-area prompt-card pattern with PWAInstallPrompt.
 */
import { IOSInstructions } from '@components/pwa/IOSInstructions'
import { promptCardClassName, PromptHeader } from '@components/pwa/PromptHeader'
import * as toast from '@components/toast'
import Button from '@components/ui/Button'
import { useEntryExitTransition } from '@hooks/useEntryExitTransition'
import { usePlatformDetection } from '@hooks/usePlatformDetection'
import { usePushNotifications } from '@hooks/usePushNotifications'
import { useAuthStore } from '@stores'
import { getPermissionStatus } from '@utils/push-notifications'
import { twMerge } from '@utils/twMerge'
import { useCallback, useEffect, useRef, useState } from 'react'
import { LuBell, LuSmartphone } from 'react-icons/lu'

const STORAGE_KEY = 'notification-prompt-dismissed'
const PROMPT_COUNT_KEY = 'notification-prompt-count'
const SNOOZED_UNTIL_KEY = 'notification-prompt-snoozed-until'

const SNOOZE_DURATION_MS = 24 * 60 * 60 * 1000
const CLOSE_COOLDOWN_MS = 14 * 24 * 60 * 60 * 1000
const MAX_PROMPT_COUNT = 3
const SHOW_DELAY_MS = 2_000

const SHOW_PROMPT_EVENT = 'show-notification-prompt'

const TITLE_ID = 'notification-prompt-title'
const DESC_ID = 'notification-prompt-desc'

function safeGetStorage(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function safeSetStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    // Blocked in restricted privacy modes — degrade cleanly without throwing.
  }
}

/** Call after the user performs a valuable action, so the ask lands on an invested user. */
export function showNotificationPrompt() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(SHOW_PROMPT_EVENT))
  }
}

interface NotificationPromptCardProps {
  className?: string
}

export function NotificationPromptCard({ className }: NotificationPromptCardProps) {
  const { mounted, shown, show, hide: hideCard, nodeRef } = useEntryExitTransition()
  const [showIOSSteps, setShowIOSSteps] = useState(false)
  const profile = useAuthStore((state) => state.profile)
  const { isSubscribed, subscribe, getLastError } = usePushNotifications()
  const { platform, isPWAInstalled, iosSupportsWebPush } = usePlatformDetection()

  const isIOSBrowser = platform === 'ios' && !isPWAInstalled
  const mountedRef = useRef(mounted)
  const showTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    mountedRef.current = mounted
  }, [mounted])

  const clearPendingShowTimer = useCallback(() => {
    if (showTimerRef.current !== null) {
      clearTimeout(showTimerRef.current)
      showTimerRef.current = null
    }
  }, [])

  const isEligible = useCallback((): boolean => {
    if (!profile) return false
    if (isSubscribed) return false

    if (platform === 'ios') {
      if (!iosSupportsWebPush) return false
    } else if (getPermissionStatus() !== 'default') {
      return false
    }

    if (safeGetStorage(STORAGE_KEY) === 'permanent') return false

    const snoozedUntil = safeGetStorage(SNOOZED_UNTIL_KEY)
    if (snoozedUntil && Date.now() < parseInt(snoozedUntil, 10)) return false

    const count = parseInt(safeGetStorage(PROMPT_COUNT_KEY) || '0', 10)
    if (count >= MAX_PROMPT_COUNT) return false

    return true
  }, [profile, isSubscribed, platform, iosSupportsWebPush])

  const hide = useCallback(
    (mode: 'permanent' | 'close-cooldown' | 'later' | 'plain' = 'plain') => {
      clearPendingShowTimer()
      // Persist before the exit transition so a re-show can't race the write.
      if (mode === 'permanent') {
        safeSetStorage(STORAGE_KEY, 'permanent')
      } else if (mode === 'close-cooldown') {
        safeSetStorage(SNOOZED_UNTIL_KEY, String(Date.now() + CLOSE_COOLDOWN_MS))
      } else if (mode === 'later') {
        safeSetStorage(SNOOZED_UNTIL_KEY, String(Date.now() + SNOOZE_DURATION_MS))
      }
      hideCard()
    },
    [clearPendingShowTimer, hideCard]
  )

  // Reset the iOS drill-in view only after the exit transition unmounts the card.
  useEffect(() => {
    if (!mounted) setShowIOSSteps(false)
  }, [mounted])

  // Escape closes the card with the 14-day close cooldown.
  useEffect(() => {
    if (!mounted) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      hide('close-cooldown')
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [mounted, hide])

  // Clear any pending reveal timer on unmount.
  useEffect(() => clearPendingShowTimer, [clearPendingShowTimer])

  const handleEnable = async () => {
    if (isIOSBrowser) {
      setShowIOSSteps(true)
      return
    }

    // Call subscribe() synchronously inside the click handler BEFORE hiding so Safari
    // preserves user activation for Notification.requestPermission().
    const subscribePromise = subscribe()
    hide('plain')

    const result = await subscribePromise

    switch (result) {
      case 'success':
        toast.Success("Notifications enabled! You'll never miss a reply.")
        safeSetStorage(STORAGE_KEY, 'permanent')
        break
      case 'denied':
        toast.Warning('Notifications blocked. You can enable them in browser settings.')
        safeSetStorage(STORAGE_KEY, 'permanent')
        break
      case 'dismissed':
        break
      case 'error':
        toast.Error(getLastError() || 'Failed to enable notifications.')
        break
    }
  }

  const handleLater = () => hide('later')

  const handleClose = () => hide('close-cooldown')

  useEffect(() => {
    const handler = () => {
      // Dedupe burst triggers: never stack timers or burn prompt count before display.
      if (mountedRef.current || showTimerRef.current !== null) return
      if (!isEligible()) return

      showTimerRef.current = setTimeout(() => {
        showTimerRef.current = null
        if (mountedRef.current || !isEligible()) return
        const count = parseInt(safeGetStorage(PROMPT_COUNT_KEY) || '0', 10)
        safeSetStorage(PROMPT_COUNT_KEY, String(count + 1))
        show()
      }, SHOW_DELAY_MS)
    }

    window.addEventListener(SHOW_PROMPT_EVENT, handler)
    return () => {
      window.removeEventListener(SHOW_PROMPT_EVENT, handler)
      clearPendingShowTimer()
    }
  }, [isEligible, show, clearPendingShowTimer])

  if (!mounted) return null

  return (
    <div
      ref={nodeRef}
      role="dialog"
      aria-labelledby={TITLE_ID}
      aria-describedby={DESC_ID}
      className={twMerge(
        // Bottom safe-area slot matching PWAInstallPrompt (`design-system.md:1112`).
        'fixed right-4 bottom-[calc(1.5rem+env(safe-area-inset-bottom,0px))] left-4 z-[60] mx-auto max-w-md',
        'motion-safe:transition-[opacity,transform] motion-safe:duration-200 motion-safe:ease-out',
        shown ? 'translate-y-0 opacity-100' : 'translate-y-2 opacity-0',
        className
      )}>
      <div className={promptCardClassName}>
        {showIOSSteps ? (
          <IOSInstructions
            titleId={TITLE_ID}
            descId={DESC_ID}
            onBack={() => setShowIOSSteps(false)}
            onClose={handleClose}
          />
        ) : (
          <>
            <PromptHeader
              icon={isIOSBrowser ? LuSmartphone : LuBell}
              title={isIOSBrowser ? 'Add to Home Screen for alerts' : 'Never miss a reply'}
              subtitle={isIOSBrowser ? 'Required on iOS Safari' : 'Stay in the loop'}
              titleId={TITLE_ID}
              closeLabel="Dismiss notification prompt"
              onClose={handleClose}
            />

            <p id={DESC_ID} className="text-sm leading-relaxed opacity-75">
              {isIOSBrowser
                ? 'On iOS, push notifications work once docs.plus is added to your Home Screen.'
                : 'Get instant notifications when someone mentions you or replies to your messages.'}
            </p>

            {/* Actions — secondary left, primary right (matches PWA prompt) */}
            <div className="flex items-center justify-end gap-2 pt-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={handleLater}
                className="text-current opacity-75 hover:bg-current/10 hover:text-current hover:opacity-100 focus-visible:ring-2 focus-visible:ring-current focus-visible:outline-none">
                Later
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={() => void handleEnable()}
                className="focus-visible:ring-2 focus-visible:ring-current focus-visible:outline-none">
                {isIOSBrowser ? 'Show steps' : 'Enable'}
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

export default NotificationPromptCard
