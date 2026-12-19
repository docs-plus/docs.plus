import { signOut } from '@api'
import { isEmbeddedWebView } from '@components/auth/authLanding'
import { forgetSignedInAccount } from '@components/auth/lastSignedInAccount'
import { PageCard } from '@components/PageCard'
import { Banner } from '@components/ui/Banner'
import Button, { quietActionClassName } from '@components/ui/Button'
import { Loading } from '@components/ui/Loading'
import { clearMediaSession } from '@hooks/mediaSession'
import { Icons } from '@icons'
import { padUrl } from '@services/padUrl'
import { useAuthStore } from '@stores'
import { copyToClipboard } from '@utils/clipboard'
import { formatAccessRoleLabel } from '@utils/documentAccessPolicy'
import {
  clearStashedInviteToken,
  extractInviteTokenFromHash,
  hasInviteFragmentPrefix,
  mirrorInviteTokenForEmailSignIn,
  readStashedInviteToken,
  stashInviteToken
} from '@utils/inviteTokenStorage'
import { supabaseClient } from '@utils/supabase'
import Head from 'next/head'
import Link from 'next/link'
import { useRouter } from 'next/router'
import { type ReactNode, useEffect, useRef, useState } from 'react'

import { canClaimEmailMismatch, InviteEmailMismatchCard, InviteReadyCard } from './InviteCards'
import type { InvitePreviewData, InviteView } from './types'
import { declineInviteToken, previewInviteToken, redeemInviteToken } from './utils/inviteApi'

const hasTokenHashFragment = (hash: string): boolean =>
  new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash).has('token_hash')

const stripInviteFragmentFromUrl = (): string => {
  const cleanUrl = `${window.location.pathname}${window.location.search}`
  const currentState = window.history.state
  const sanitizedState =
    currentState && typeof currentState === 'object'
      ? {
          ...(currentState as Record<string, unknown>),
          ...('as' in currentState && typeof currentState.as === 'string' ? { as: cleanUrl } : {}),
          ...('url' in currentState && typeof currentState.url === 'string'
            ? { url: cleanUrl }
            : {})
        }
      : null
  window.history.replaceState(sanitizedState, '', cleanUrl)
  return cleanUrl
}

/** Full-page `/invite` onboarding card: strips secret fragments, warns webviews, previews, and redeems. */
export function InvitePageContent() {
  const router = useRouter()
  const authLoading = useAuthStore((state) => state.loading)
  const session = useAuthStore((state) => state.session)
  const profile = useAuthStore((state) => state.profile)

  const isSignedInAccount = Boolean(session && !session.is_anonymous)
  const signedInUserId = isSignedInAccount ? (session?.id ?? null) : null
  const currentEmail = session?.email ?? ''

  const [token, setToken] = useState<string | null>(null)
  const [tokenChecked, setTokenChecked] = useState(false)
  const [waitingForAuthLanding, setWaitingForAuthLanding] = useState(false)
  const [inAppBrowser, setInAppBrowser] = useState(false)
  const [dismissedWebViewNotice, setDismissedWebViewNotice] = useState(false)
  const [linkCopied, setLinkCopied] = useState(false)
  const [view, setView] = useState<InviteView>({ kind: 'loading' })
  const [redeemBusy, setRedeemBusy] = useState(false)
  const [declineBusy, setDeclineBusy] = useState(false)
  const [switchBusy, setSwitchBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [selectAccount, setSelectAccount] = useState(false)
  const [previewAttempt, setPreviewAttempt] = useState(0)

  const skipNextAnonPreviewRef = useRef(false)
  const copyTimerRef = useRef<number | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
    }
  }, [])

  useEffect(() => {
    const captureFromLocation = () => {
      setInAppBrowser(isEmbeddedWebView())
      const rawHash = window.location.hash

      // Keep `#token_hash=` intact for `handleAuthLanding` to verify OTP and reload.
      if (hasTokenHashFragment(rawHash)) {
        setWaitingForAuthLanding(true)
        setToken(readStashedInviteToken())
        setTokenChecked(true)
        return
      }

      setWaitingForAuthLanding(false)

      if (hasInviteFragmentPrefix(rawHash)) {
        stripInviteFragmentFromUrl()
        const extracted = extractInviteTokenFromHash(rawHash)
        if (extracted) {
          stashInviteToken(extracted)
          setToken(extracted)
          setActionError(null)
          setView({ kind: 'loading' })
        } else {
          clearStashedInviteToken()
          setToken(null)
          setView({ kind: 'invalid' })
        }
        setTokenChecked(true)
        return
      }

      const stashed = readStashedInviteToken()
      setToken(stashed)
      if (!stashed) setView({ kind: 'invalid' })
      setTokenChecked(true)
    }

    captureFromLocation()
    window.addEventListener('hashchange', captureFromLocation)
    return () => window.removeEventListener('hashchange', captureFromLocation)
  }, [])

  // Next.js Pages Router replays initial `asPath` after async `matchesMiddleware` resolves,
  // which can restore `#dpi_`/`#dpe_` right after mount. Strip again once router init settles.
  useEffect(() => {
    if (!router.isReady) return
    const asHash = router.asPath.includes('#') ? `#${router.asPath.split('#')[1] ?? ''}` : ''
    if (!hasInviteFragmentPrefix(window.location.hash) && !hasInviteFragmentPrefix(asHash)) return
    const cleanUrl = stripInviteFragmentFromUrl()
    void router.replace(cleanUrl, undefined, { shallow: true })
  }, [router, router.isReady, router.asPath])

  const showWebViewGate = Boolean(tokenChecked && token && inAppBrowser && !dismissedWebViewNotice)

  useEffect(() => {
    if (!tokenChecked || waitingForAuthLanding || showWebViewGate || authLoading) return
    if (!token) {
      setView({ kind: 'invalid' })
      return
    }
    if (skipNextAnonPreviewRef.current && !signedInUserId) {
      skipNextAnonPreviewRef.current = false
      return
    }

    const controller = new AbortController()
    let active = true
    setView({ kind: 'loading' })
    setActionError(null)

    const loadPreview = async () => {
      let accessToken: string | null = null
      if (signedInUserId) {
        const { data } = await supabaseClient.auth.getSession()
        accessToken = data.session?.access_token ?? null
      }
      if (!active) return

      const outcome = await previewInviteToken(token, accessToken, controller.signal)
      if (!active) return

      switch (outcome.kind) {
        case 'ok':
          setView({ kind: 'ready', preview: outcome.data })
          break
        case 'invalid':
          clearStashedInviteToken()
          setView({ kind: 'invalid' })
          break
        case 'rate-limited':
          setView({ kind: 'unavailable', rateLimited: true })
          break
        case 'unavailable':
          setView({ kind: 'unavailable' })
          break
      }
    }

    loadPreview().catch(() => {
      if (active) setView({ kind: 'unavailable' })
    })

    return () => {
      active = false
      controller.abort()
    }
  }, [
    tokenChecked,
    waitingForAuthLanding,
    showWebViewGate,
    authLoading,
    token,
    signedInUserId,
    previewAttempt
  ])

  const handleCopyInviteLink = async () => {
    if (!token) return
    const inviteUrl = `${window.location.origin}/invite#${token}`
    const ok = await copyToClipboard(inviteUrl)
    if (!mountedRef.current || !ok) return
    setLinkCopied(true)
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
    copyTimerRef.current = window.setTimeout(() => setLinkCopied(false), 2500)
  }

  const runAuthenticatedInviteAction = async <
    TOutcome extends { kind: string; message?: string }
  >(args: {
    setBusy: (busy: boolean) => void
    fallbackError: string
    run: (accessToken: string, activeToken: string) => Promise<TOutcome>
    onOutcome: (outcome: TOutcome) => Promise<void> | void
  }) => {
    if (!token || redeemBusy || declineBusy || switchBusy) return
    args.setBusy(true)
    setActionError(null)

    try {
      const { data } = await supabaseClient.auth.getSession()
      if (!mountedRef.current) return
      const accessToken = data.session?.access_token
      if (!accessToken) {
        setActionError('Your sign-in has ended. Sign in again to continue.')
        return
      }

      const outcome = await args.run(accessToken, token)
      if (!mountedRef.current) return

      if (outcome.kind === 'document-unavailable') {
        clearStashedInviteToken()
        setView({ kind: 'document-unavailable' })
        return
      }
      if (outcome.kind === 'invalid') {
        clearStashedInviteToken()
        setView({ kind: 'invalid' })
        return
      }
      if (outcome.kind === 'unauthorized') {
        setActionError('Your session expired. Sign in again to continue.')
        return
      }
      if (outcome.kind === 'error' && outcome.message) {
        setActionError(outcome.message)
        return
      }

      await args.onOutcome(outcome)
    } catch {
      if (mountedRef.current) setActionError(args.fallbackError)
    } finally {
      if (mountedRef.current) args.setBusy(false)
    }
  }

  const handleRedeem = (confirmMismatch: boolean) =>
    runAuthenticatedInviteAction({
      setBusy: setRedeemBusy,
      fallbackError: 'Could not accept this invitation right now. Try again shortly.',
      run: (accessToken, activeToken) =>
        redeemInviteToken({ token: activeToken, accessToken, confirmMismatch }),
      onOutcome: async (outcome) => {
        if (outcome.kind === 'ok') {
          if (
            outcome.data.status === 'granted' ||
            outcome.data.status === 'already-granted' ||
            outcome.data.status === 'transferred'
          ) {
            clearStashedInviteToken()
            const target = padUrl.link({ kind: 'document', slug: outcome.data.slug }, 'path')
            await router.replace(target)
            return
          }

          setView((prev) => {
            if (prev.kind !== 'ready') return prev
            const nextPreview: InvitePreviewData = {
              ...prev.preview,
              email: outcome.data.invitedEmail ?? prev.preview.email,
              emailMismatch: true,
              allowMismatchClaim: canClaimEmailMismatch({
                ...prev.preview,
                allowMismatchClaim: outcome.data.allowMismatchClaim
              })
            }
            return { kind: 'ready', preview: nextPreview }
          })
          return
        }

        if (outcome.kind === 'email-mismatch-forbidden') {
          setView((prev) =>
            prev.kind === 'ready'
              ? {
                  kind: 'ready',
                  preview: { ...prev.preview, emailMismatch: true, allowMismatchClaim: false }
                }
              : prev
          )
        }
      }
    })

  const handleDecline = () => {
    const docTitle = view.kind === 'ready' ? view.preview.title : undefined
    return runAuthenticatedInviteAction({
      setBusy: setDeclineBusy,
      fallbackError: 'Could not decline this ownership transfer right now. Try again shortly.',
      run: (accessToken, activeToken) => declineInviteToken({ token: activeToken, accessToken }),
      onOutcome: (outcome) => {
        if (outcome.kind === 'ok') {
          clearStashedInviteToken()
          setView({ kind: 'declined', title: docTitle })
        }
      }
    })
  }

  const handleSwitchAccount = async () => {
    if (switchBusy || redeemBusy || declineBusy) return
    setSwitchBusy(true)
    setActionError(null)
    setSelectAccount(true)

    if (token) stashInviteToken(token)
    forgetSignedInAccount()
    skipNextAnonPreviewRef.current = true

    try {
      const { error } = await signOut()
      if (error) {
        const { data } = await supabaseClient.auth.getSession()
        if (data.session) {
          skipNextAnonPreviewRef.current = false
          if (mountedRef.current) {
            setSelectAccount(false)
            setActionError("Couldn't sign out. Try again.")
          }
          return
        }
      }

      try {
        const signal =
          typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
            ? AbortSignal.timeout(3000)
            : undefined
        await clearMediaSession(signal)
      } catch {
        // Best-effort cookie cleanup; never block switching accounts.
      }

      if (!mountedRef.current) return
      setView((prev) =>
        prev.kind === 'ready'
          ? { kind: 'ready', preview: { ...prev.preview, emailMismatch: false } }
          : prev
      )
      useAuthStore.getState().setSession(null)
      useAuthStore.getState().setProfile(null)
    } catch {
      skipNextAnonPreviewRef.current = false
      if (mountedRef.current) {
        setSelectAccount(false)
        setActionError("Couldn't sign out. Try again.")
      }
    } finally {
      if (mountedRef.current) setSwitchBusy(false)
    }
  }

  const footerActions = (
    <>
      <Link href="/" className={quietActionClassName}>
        Go to homepage
      </Link>
      <Link href="/#settings?tab=documents" className={quietActionClassName}>
        Go to my documents
      </Link>
    </>
  )

  const renderCard = (): ReactNode => {
    if (showWebViewGate) {
      return (
        <PageCard
          title="Open this link in your browser"
          description="In-app browsers can block sign-in. Copy this link and open it in Safari or Chrome."
          actions={footerActions}>
          <Banner tone="info" role="note">
            Tap Copy invite link, then paste it into your browser address bar to accept this
            invitation.
          </Banner>
          <div className="flex flex-col gap-2">
            <Button
              type="button"
              variant="primary"
              shape="block"
              startIcon={linkCopied ? Icons.check : Icons.copy}
              onClick={handleCopyInviteLink}>
              {linkCopied ? 'Link copied' : 'Copy invite link'}
            </Button>
            <Button
              type="button"
              variant="cancel"
              shape="block"
              onClick={() => setDismissedWebViewNotice(true)}>
              Continue here instead
            </Button>
          </div>
        </PageCard>
      )
    }

    if (view.kind === 'declined') {
      return (
        <PageCard
          title="Ownership transfer declined."
          description={
            view.title
              ? `You declined ownership of “${view.title}”. The current owner keeps ownership.`
              : 'The current owner keeps ownership.'
          }
          actions={footerActions}
        />
      )
    }

    if (view.kind === 'invalid') {
      return (
        <PageCard
          title="This invite link is no longer valid."
          description="The link may have expired, been reset, or already been used. Ask the document owner or a full-access member for a new invite."
          actions={footerActions}
        />
      )
    }

    if (view.kind === 'document-unavailable') {
      return (
        <PageCard
          title="This document is no longer available."
          description="The document may have been moved to Trash or permanently deleted."
          actions={footerActions}
        />
      )
    }

    if (view.kind === 'unavailable') {
      return (
        <PageCard
          title={view.rateLimited ? 'Too many requests' : "We couldn't load this invitation"}
          description={
            view.rateLimited
              ? 'Wait a moment and try again.'
              : 'docs.plus could not check this invitation right now. Try again in a moment.'
          }
          actions={footerActions}>
          <Button
            type="button"
            variant="primary"
            shape="block"
            onClick={() => {
              setView({ kind: 'loading' })
              setPreviewAttempt((n) => n + 1)
            }}>
            Try again
          </Button>
        </PageCard>
      )
    }

    if (!tokenChecked || waitingForAuthLanding || authLoading || view.kind === 'loading') {
      return (
        <PageCard title="Document invitation" actions={footerActions}>
          <Loading
            size="sm"
            label="Checking invitation"
            className="text-base-content/70 justify-start"
          />
        </PageCard>
      )
    }

    const { preview } = view
    const roleLabel = formatAccessRoleLabel(preview.role)

    if (
      isSignedInAccount &&
      (preview.kind === 'email' || preview.kind === 'transfer') &&
      preview.emailMismatch
    ) {
      return (
        <InviteEmailMismatchCard
          preview={preview}
          roleLabel={roleLabel}
          currentEmail={currentEmail}
          actionError={actionError}
          switchBusy={switchBusy}
          redeemBusy={redeemBusy}
          onSwitchAccount={handleSwitchAccount}
          onContinue={() => handleRedeem(true)}
          actions={footerActions}
        />
      )
    }

    return (
      <InviteReadyCard
        preview={preview}
        roleLabel={roleLabel}
        isSignedInAccount={isSignedInAccount}
        selectAccount={selectAccount}
        profile={profile}
        currentEmail={currentEmail}
        actionError={actionError}
        redeemBusy={redeemBusy}
        declineBusy={declineBusy}
        onBeforeEmailSignIn={() => {
          if (token) mirrorInviteTokenForEmailSignIn(token)
        }}
        onJoin={() => handleRedeem(false)}
        onDecline={() => void handleDecline()}
        actions={footerActions}
      />
    )
  }

  const pageTitle =
    view.kind === 'ready' && view.preview.kind === 'transfer'
      ? 'Ownership transfer — docs.plus'
      : 'Document invitation — docs.plus'

  return (
    <>
      <Head>
        <title>{pageTitle}</title>
        <meta name="robots" content="noindex, nofollow" />
      </Head>
      {renderCard()}
    </>
  )
}
