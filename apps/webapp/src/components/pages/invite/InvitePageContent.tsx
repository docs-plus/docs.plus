import { signOut } from '@api'
import { forgetSignedInAccount } from '@components/auth/lastSignedInAccount'
import { PageCard, PageCardIdentity, PageCardIdentityRow } from '@components/PageCard'
import { Avatar } from '@components/ui/Avatar'
import { Banner } from '@components/ui/Banner'
import Button, { quietActionClassName } from '@components/ui/Button'
import { Loading } from '@components/ui/Loading'
import { clearMediaSession } from '@hooks/mediaSession'
import { Icons } from '@icons'
import { padUrl } from '@services/padUrl'
import { useAuthStore } from '@stores'
import { copyToClipboard } from '@utils/clipboard'
import {
  clearStashedInviteToken,
  extractInviteTokenFromHash,
  hasInviteFragmentPrefix,
  mirrorInviteTokenForEmailSignIn,
  readStashedInviteToken,
  stashInviteToken
} from '@utils/inviteTokenStorage'
import { formatAccessRoleLabel } from '@utils/isDocumentOwner'
import { supabaseClient } from '@utils/supabase'
import Head from 'next/head'
import Link from 'next/link'
import { useRouter } from 'next/router'
import { type ReactNode, useEffect, useRef, useState } from 'react'

import { InviteSignInSection } from './components/InviteSignInSection'
import type { InvitePreviewData, InviteView } from './types'
import { isInAppBrowser } from './utils/inAppBrowser'
import { previewInviteToken, redeemInviteToken } from './utils/inviteApi'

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
  const [switchBusy, setSwitchBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [selectAccount, setSelectAccount] = useState(false)
  const [previewAttempt, setPreviewAttempt] = useState(0)

  const skipNextAnonPreviewRef = useRef(false)
  const copyTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
    }
  }, [])

  useEffect(() => {
    const captureFromLocation = () => {
      setInAppBrowser(isInAppBrowser())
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
    if (ok) {
      setLinkCopied(true)
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
      copyTimerRef.current = window.setTimeout(() => setLinkCopied(false), 2500)
    }
  }

  const handleRedeem = async (confirmMismatch: boolean) => {
    if (!token || redeemBusy || switchBusy) return
    setRedeemBusy(true)
    setActionError(null)

    const { data } = await supabaseClient.auth.getSession()
    const accessToken = data.session?.access_token
    if (!accessToken) {
      setActionError('Your sign-in has ended. Sign in again to join this document.')
      setRedeemBusy(false)
      return
    }

    const outcome = await redeemInviteToken({ token, accessToken, confirmMismatch })

    if (outcome.kind === 'ok') {
      if (outcome.data.status === 'granted' || outcome.data.status === 'already-granted') {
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
          allowMismatchClaim:
            outcome.data.allowMismatchClaim !== false && prev.preview.role !== 'full'
        }
        return { kind: 'ready', preview: nextPreview }
      })
      setRedeemBusy(false)
      return
    }

    if (outcome.kind === 'document-unavailable') {
      clearStashedInviteToken()
      setView({ kind: 'document-unavailable' })
      setRedeemBusy(false)
      return
    }

    if (outcome.kind === 'invalid') {
      clearStashedInviteToken()
      setView({ kind: 'invalid' })
      setRedeemBusy(false)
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
      setRedeemBusy(false)
      return
    }

    if (outcome.kind === 'unauthorized') {
      setActionError('Your session expired. Sign in again to join this document.')
      setRedeemBusy(false)
      return
    }

    setActionError(outcome.message)
    setRedeemBusy(false)
  }

  const handleSwitchAccount = async () => {
    if (switchBusy || redeemBusy) return
    setSwitchBusy(true)
    setActionError(null)

    if (token) stashInviteToken(token)
    forgetSignedInAccount()
    skipNextAnonPreviewRef.current = true

    const { error } = await signOut()
    if (error) {
      const { data } = await supabaseClient.auth.getSession()
      if (data.session) {
        skipNextAnonPreviewRef.current = false
        setActionError("Couldn't sign out. Try again.")
        setSwitchBusy(false)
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

    setSelectAccount(true)
    setView((prev) =>
      prev.kind === 'ready'
        ? { kind: 'ready', preview: { ...prev.preview, emailMismatch: false } }
        : prev
    )
    useAuthStore.getState().setSession(null)
    useAuthStore.getState().setProfile(null)
    setSwitchBusy(false)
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

  let card: ReactNode

  if (showWebViewGate) {
    card = (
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
  } else if (view.kind === 'invalid') {
    card = (
      <PageCard
        title="This invite link is no longer valid."
        description="The link may have expired, been reset, or already been used. Ask the document owner or a full-access member for a new invite."
        actions={footerActions}
      />
    )
  } else if (view.kind === 'document-unavailable') {
    card = (
      <PageCard
        title="This document is no longer available."
        description="The document may have been moved to Trash or permanently deleted."
        actions={footerActions}
      />
    )
  } else if (view.kind === 'unavailable') {
    card = (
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
  } else if (!tokenChecked || waitingForAuthLanding || authLoading || view.kind === 'loading') {
    card = (
      <PageCard title="Document invitation" actions={footerActions}>
        <Loading
          size="sm"
          label="Checking invitation"
          className="text-base-content/70 justify-start"
        />
      </PageCard>
    )
  } else {
    const { preview } = view
    const roleLabel = formatAccessRoleLabel(preview.role)
    const noteBlock = preview.note?.trim() ? (
      <p className="border-base-300 text-base-content/70 border-l-2 pl-3 text-sm [overflow-wrap:anywhere]">
        {preview.note}
      </p>
    ) : null

    if (!isSignedInAccount) {
      card = (
        <PageCard
          title={
            <span className="[overflow-wrap:anywhere]">
              {preview.inviterName} invited you to {preview.title}
            </span>
          }
          description={`Role: ${roleLabel}`}
          actions={footerActions}>
          {noteBlock}
          <InviteSignInSection
            invitedEmail={preview.kind === 'email' ? preview.email : undefined}
            selectAccount={selectAccount}
            inAppBrowser={inAppBrowser}
            onBeforeEmailSignIn={() => {
              if (token) mirrorInviteTokenForEmailSignIn(token)
            }}
          />
        </PageCard>
      )
    } else if (preview.kind === 'email' && preview.emailMismatch) {
      const invitedEmail = preview.email ?? ''
      const canClaimWithMismatch = preview.allowMismatchClaim !== false && preview.role !== 'full'

      card = (
        <PageCard
          title={
            canClaimWithMismatch
              ? 'Accept with a different account?'
              : 'Sign in with the invited email'
          }
          description={
            canClaimWithMismatch ? (
              <>
                This invite was sent to{' '}
                <b className="text-base-content font-semibold [overflow-wrap:anywhere]">
                  {invitedEmail}
                </b>
                , but you&apos;re signed in as{' '}
                <b className="text-base-content font-semibold [overflow-wrap:anywhere]">
                  {currentEmail}
                </b>
                .
              </>
            ) : (
              <>
                This Full access invite was sent to{' '}
                <b className="text-base-content font-semibold [overflow-wrap:anywhere]">
                  {invitedEmail}
                </b>
                , but you&apos;re signed in as{' '}
                <b className="text-base-content font-semibold [overflow-wrap:anywhere]">
                  {currentEmail}
                </b>
                . Sign in as{' '}
                <b className="text-base-content font-semibold [overflow-wrap:anywhere]">
                  {invitedEmail}
                </b>{' '}
                to accept.
              </>
            )
          }
          actions={footerActions}>
          <PageCardIdentity>
            <PageCardIdentityRow
              name={<span className="[overflow-wrap:anywhere]">{preview.title}</span>}
              meta={`Role: ${roleLabel} · Invited by ${preview.inviterName}`}
            />
          </PageCardIdentity>
          {noteBlock}
          {actionError ? <Banner tone="error">{actionError}</Banner> : null}
          <div className="flex flex-col gap-2">
            <Button
              type="button"
              variant="primary"
              shape="block"
              loading={switchBusy}
              disabled={switchBusy || redeemBusy}
              onClick={handleSwitchAccount}>
              Switch account
            </Button>
            {canClaimWithMismatch ? (
              <Button
                type="button"
                variant="cancel"
                shape="block"
                loading={redeemBusy}
                disabled={switchBusy || redeemBusy}
                onClick={() => handleRedeem(true)}>
                Continue as {currentEmail}
              </Button>
            ) : null}
          </div>
        </PageCard>
      )
    } else {
      card = (
        <PageCard
          title={
            <span className="[overflow-wrap:anywhere]">
              {preview.inviterName} invited you to {preview.title}
            </span>
          }
          description={`You're invited as ${roleLabel}`}
          actions={footerActions}>
          <PageCardIdentity>
            <PageCardIdentityRow
              leading={<Avatar face={profile} size="md" clickable={false} edge="none" />}
              name={profile?.display_name || profile?.username || currentEmail}
              meta={currentEmail || undefined}
            />
          </PageCardIdentity>
          {noteBlock}
          {actionError ? <Banner tone="error">{actionError}</Banner> : null}
          <Button
            type="button"
            variant="primary"
            shape="block"
            loading={redeemBusy}
            disabled={redeemBusy}
            onClick={() => handleRedeem(false)}>
            Join document
          </Button>
        </PageCard>
      )
    }
  }

  return (
    <>
      <Head>
        <title>Document invitation — docs.plus</title>
        <meta name="robots" content="noindex, nofollow" />
      </Head>
      {card}
    </>
  )
}
