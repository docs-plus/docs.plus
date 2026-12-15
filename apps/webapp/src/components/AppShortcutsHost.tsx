import { announcePolite } from '@components/ui/AppLiveAnnouncer'
import { Modal, ModalContent } from '@components/ui/Dialog'
import {
  isShortcutsHelpDialogOpen,
  openShortcutsHelpDialog,
  ShortcutsHelpDialog
} from '@components/ui/dialogs/ShortcutsHelpDialog'
import { isGlobalDialogMounted } from '@components/ui/GlobalDialog'
import { overlayRegistry } from '@services/overlayRegistry'
import {
  flipThemeFamily,
  THEME_LABELS,
  THEME_TO_PREFERENCE,
  useStore,
  useThemeStore
} from '@stores'
import { matchesShortcut, SHORTCUTS } from '@utils/shortcuts'
import { useRouter } from 'next/router'
import { useEffect, useRef, useState } from 'react'

/**
 * Global keyboard shortcuts mounted once in `AppProviders` (`_app.tsx`):
 * - `Mod+Shift+L`: flip light / dark within the active theme family and announce politely.
 * - `Mod+/`: open or toggle-close the Keyboard shortcuts help dialog.
 */
export function AppShortcutsHost() {
  const router = useRouter()
  const [standaloneOpen, setStandaloneOpen] = useState(false)
  const standaloneOpenRef = useRef(false)
  standaloneOpenRef.current = standaloneOpen

  useEffect(() => {
    setStandaloneOpen(false)
  }, [router.asPath])

  useEffect(() => {
    const onKeyDownCapture = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return

      if (matchesShortcut(event, SHORTCUTS.help)) {
        if (isShortcutsHelpDialogOpen()) {
          event.preventDefault()
          event.stopPropagation()
          useStore.getState().closeDialog()
          return
        }

        if (standaloneOpenRef.current) {
          event.preventDefault()
          event.stopPropagation()
          setStandaloneOpen(false)
          return
        }

        if (overlayRegistry.hasActiveModal()) return

        event.preventDefault()
        event.stopPropagation()
        if (isGlobalDialogMounted()) {
          openShortcutsHelpDialog()
        } else {
          setStandaloneOpen(true)
        }
        return
      }

      if (matchesShortcut(event, SHORTCUTS.flipTheme)) {
        if (overlayRegistry.hasActiveModal()) return

        event.preventDefault()
        event.stopPropagation()

        const currentTheme = useThemeStore.getState().resolvedTheme
        const nextTheme = flipThemeFamily(currentTheme)
        useThemeStore.getState().setPreference(THEME_TO_PREFERENCE[nextTheme])
        announcePolite(`Theme set to ${THEME_LABELS[nextTheme]}.`)
      }
    }

    window.addEventListener('keydown', onKeyDownCapture, true)
    return () => {
      window.removeEventListener('keydown', onKeyDownCapture, true)
    }
  }, [])

  if (!standaloneOpen) return null

  return (
    <Modal open={standaloneOpen} onOpenChange={setStandaloneOpen}>
      <ModalContent size="2xl">
        <ShortcutsHelpDialog />
      </ModalContent>
    </Modal>
  )
}
