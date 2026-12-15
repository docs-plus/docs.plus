import { Banner } from '@components/ui/Banner'
import Button from '@components/ui/Button'
import CloseButton from '@components/ui/CloseButton'
import { useDesktopPadGeometry } from '@services/desktopPadGeometry'
import { selectDocumentId, selectIsSignedIn, useAuthStore, useStore } from '@stores'
import { resolveGeneralAccess } from '@utils/documentAccessPolicy'
import { openInlineSignInDialog } from '@utils/openInlineSignInDialog'
import { isSessionExpired, shouldShowSyncErrorWhileLoading } from '@utils/providerCollabStatus'
import { useEffect, useState } from 'react'

export const FIRST_VISIT_BANNER_STORAGE_KEY = 'docsy:first-visit-banner-dismissed'

const readDismissed = (): boolean => {
  if (typeof window === 'undefined') return false
  try {
    return window.localStorage.getItem(FIRST_VISIT_BANNER_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

const writeDismissed = (): void => {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(FIRST_VISIT_BANNER_STORAGE_KEY, '1')
  } catch {
    // Private mode / quota — stays dismissed in memory for this session.
  }
}

/**
 * Quiet one-line onboarding notice mounted above `.tiptap__editor` on desktop for
 * signed-out visitors on public `edit` pads (#625). Suppressed on `comment` / `view` / `invite`
 * pads (which already show `DocumentAccessIndicator`) and whenever sync/auth banners appear.
 */
export function FirstVisitBanner() {
  const authLoading = useAuthStore((state) => state.loading)
  const isSignedIn = useAuthStore(selectIsSignedIn)
  const isAuthServiceAvailable = useStore((state) => state.settings.isAuthServiceAvailable)
  const documentId = useStore(selectDocumentId)
  const loading = useStore((state) => state.settings.editor.loading)
  const providerSyncing = useStore((state) => state.settings.editor.providerSyncing)
  const editorReady = useStore((state) => Boolean(state.settings.editor.instance))
  const providerStatus = useStore((state) => state.settings.providerStatus)
  const hocuspocusProvider = useStore((state) => state.settings.hocuspocusProvider)
  const generalAccess = useStore((state) => resolveGeneralAccess(state.settings.metadata))
  const isPrivate = useStore((state) => Boolean(state.settings.metadata?.isPrivate))
  const fullRead = useStore((state) => state.settings.fullRead)
  const isFullChat = useDesktopPadGeometry((g) => g.effectiveLayout === 'full')

  const [dismissed, setDismissed] = useState(readDismissed)
  const [isDraft, setIsDraft] = useState(false)

  useEffect(() => {
    const meta = hocuspocusProvider?.configuration?.document?.getMap?.('metadata')
    if (!meta || providerSyncing) {
      setIsDraft(false)
      return
    }

    const syncDraft = () => setIsDraft(Boolean(meta.get('isDraft')))
    syncDraft()
    meta.observe(syncDraft)
    return () => {
      meta.unobserve(syncDraft)
    }
  }, [hocuspocusProvider, documentId, providerSyncing])

  const shouldShow =
    !dismissed &&
    !authLoading &&
    !isSignedIn &&
    Boolean(isAuthServiceAvailable) &&
    Boolean(documentId) &&
    !loading &&
    !providerSyncing &&
    editorReady &&
    generalAccess === 'edit' &&
    !isPrivate &&
    !fullRead &&
    !isFullChat &&
    !isSessionExpired(providerStatus) &&
    !shouldShowSyncErrorWhileLoading(providerStatus)

  if (!shouldShow) return null

  const copy = isDraft
    ? 'Anyone with the link can edit. Sign in first to own this document and control access.'
    : 'Anyone with the link can edit. No sign-in needed — sign in to put your name on edits.'

  const handleDismiss = () => {
    writeDismissed()
    setDismissed(true)
  }

  return (
    <Banner
      tone="info"
      role="note"
      className="mb-3 w-full max-w-[var(--pad-sheet-max-width,56rem)] shrink-0 print:hidden"
      actions={
        <div className="flex items-center gap-2">
          <Button variant="quiet" onClick={() => openInlineSignInDialog()}>
            Sign in
          </Button>
          <CloseButton size="xs" aria-label="Dismiss notice" onClick={handleDismiss} />
        </div>
      }>
      <span>{copy}</span>
    </Banner>
  )
}

export default FirstVisitBanner
