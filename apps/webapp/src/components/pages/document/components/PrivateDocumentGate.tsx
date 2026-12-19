import { NEXT_HASH_PARAM, sanitizeNextHash } from '@components/auth/authLanding'
import { HomepageLink, PageCard } from '@components/PageCard'
import { replaceAppUrlThenNotifyHashChange } from '@components/pages/history/historyShareUrl'
import { Banner } from '@components/ui/Banner'
import Button, { quietActionClassName } from '@components/ui/Button'
import { GlobalDialog } from '@components/ui/GlobalDialog'
import Select, { type SelectOption } from '@components/ui/Select'
import Textarea from '@components/ui/Textarea'
import {
  classifyAccessRequestError,
  formatCooldownDate,
  isCooldownActive,
  submitDocumentAccessRequest
} from '@hooks/useDocumentPeople'
import type { DocumentAccessRequestRole } from '@utils/fetchDocument'
import { openInlineSignInDialog } from '@utils/openInlineSignInDialog'
import { supabaseClient } from '@utils/supabase'
import type { PrivateGateVariant } from '@utils/toPrivateGateVariant'
import Link from 'next/link'
import { useRouter } from 'next/router'
import { type FormEvent, useEffect, useRef, useState } from 'react'

const GATE_COPY: Record<PrivateGateVariant, { title: string; body: string }> = {
  'sign-in-required': {
    title: 'This document is Invite only',
    body: 'Sign in to open it or request access.'
  },
  'access-denied': {
    title: 'You don’t have access to this document',
    body: 'This document is Invite only. Request access from the owner or a full-access member.'
  },
  'check-unavailable': {
    title: 'We couldn’t check this document',
    body: 'The server could not verify your access right now. Try again in a moment.'
  }
}

const REQUEST_ROLE_OPTIONS: SelectOption[] = [
  { value: 'edit', label: 'Can edit' },
  { value: 'comment', label: 'Can comment' },
  { value: 'view', label: 'Can view' }
]

// One primary in the body; address and ways out in the strip. Mounts GlobalDialog because
// DocumentPage never loads.
const PrivateDocumentGate = ({
  variant,
  slug,
  title,
  hasPendingRequest = false,
  cooldownUntil = null
}: {
  variant: PrivateGateVariant
  slug: string
  title?: string | null
  hasPendingRequest?: boolean
  cooldownUntil?: string | null
}) => {
  const router = useRouter()
  const copy = GATE_COPY[variant]
  const context = title ? `${title} · docs.plus/${slug}` : `docs.plus/${slug}`
  const goHome = () => router.push('/')
  const reaskedRef = useRef(false)

  const [requestedRole, setRequestedRole] = useState<DocumentAccessRequestRole>('edit')
  const [message, setMessage] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [requestSent, setRequestSent] = useState(hasPendingRequest)
  const [activeCooldownUntil, setActiveCooldownUntil] = useState<string | null>(cooldownUntil)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  useEffect(() => {
    setRequestSent(hasPendingRequest)
  }, [hasPendingRequest])

  useEffect(() => {
    setActiveCooldownUntil(cooldownUntil)
  }, [cooldownUntil])

  // OAuth and the magic link return through a full page load, so
  // getServerSideProps ran before the browser exchanged `?code=`. The Google
  // popup hydrates this tab on SIGNED_IN with no reload. Either way this prop
  // can be stale. Re-ask the server — never decide access here (SR-1).
  useEffect(() => {
    if (variant !== 'sign-in-required') return

    const { data } = supabaseClient.auth.onAuthStateChange((event, session) => {
      if ((event !== 'INITIAL_SESSION' && event !== 'SIGNED_IN') || !session?.user) return
      if (reaskedRef.current) return
      reaskedRef.current = true

      const url = new URL(window.location.href)
      const safeNextHash = sanitizeNextHash(url.searchParams.get(NEXT_HASH_PARAM))
      if (url.searchParams.has(NEXT_HASH_PARAM)) {
        url.searchParams.delete(NEXT_HASH_PARAM)
      }
      const savedHash = sanitizeNextHash(url.hash)
        ? url.hash
        : safeNextHash
          ? `#${safeNextHash}`
          : ''
      const basePath = `${url.pathname}${url.search}`

      // Non-shallow, so getServerSideProps re-runs with the new auth cookie.
      // `shallow: true` would skip it and silently do nothing. Strip the fragment
      // for the replace so `onlyAHashChange` cannot swallow `#history`, then restore it.
      void router.replace(basePath, undefined, { scroll: false }).then(() => {
        if (savedHash && window.location.hash !== savedHash) {
          replaceAppUrlThenNotifyHashChange(
            `${window.location.pathname}${window.location.search}${savedHash}`
          )
        }
      })
    })

    return () => data.subscription.unsubscribe()
  }, [variant, router])

  const handleSignInClick = () => {
    const returnTo =
      typeof window !== 'undefined'
        ? `${window.location.pathname}${window.location.search}${window.location.hash}`
        : router.asPath
    openInlineSignInDialog({ returnTo })
  }

  const handleRequestSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (!slug || submitting) return
    setSubmitting(true)
    setErrorMessage(null)

    try {
      await submitDocumentAccessRequest({ slug, requestedRole, message })
      setRequestSent(true)
      setMessage('')
    } catch (error) {
      const classified = classifyAccessRequestError(error)
      if (classified.kind === 'already-pending') {
        setRequestSent(true)
        return
      }
      if (classified.kind === 'already-has-access') {
        router.reload()
        return
      }
      if (classified.kind === 'cooldown' && classified.cooldownUntil) {
        setActiveCooldownUntil(classified.cooldownUntil)
        return
      }
      const fallback = error instanceof Error ? error.message : 'Couldn’t send access request'
      setErrorMessage(classified.kind === 'error' ? classified.message : fallback)
    } finally {
      setSubmitting(false)
    }
  }

  const cooldownActive = !requestSent && isCooldownActive(activeCooldownUntil)
  const showFooterCreateLink =
    variant === 'sign-in-required' ||
    (variant === 'access-denied' && !requestSent && !cooldownActive)

  return (
    <>
      <PageCard
        title={copy.title}
        description={copy.body}
        meta={context}
        actions={
          <>
            {showFooterCreateLink && (
              <Link href="/" className={quietActionClassName}>
                Create a document
              </Link>
            )}
            <HomepageLink />
          </>
        }>
        {variant === 'sign-in-required' ? (
          <Button type="button" variant="primary" shape="block" onClick={handleSignInClick}>
            Sign in
          </Button>
        ) : variant === 'check-unavailable' ? (
          // The server never decided access, so retrying the same URL is the only
          // gesture that can help. Signing in would not change the answer.
          <Button type="button" variant="primary" shape="block" onClick={() => router.reload()}>
            Try again
          </Button>
        ) : requestSent ? (
          <div className="flex flex-col gap-3">
            <Banner tone="info" role="status">
              Request sent. You&apos;ll be notified when the owner responds.
            </Banner>
            <Button type="button" variant="primary" shape="block" onClick={goHome}>
              Create a document
            </Button>
          </div>
        ) : cooldownActive && activeCooldownUntil ? (
          <div className="flex flex-col gap-3">
            <Banner tone="warning" role="status">
              Your last request was declined. You can request access again after{' '}
              {formatCooldownDate(activeCooldownUntil)}.
            </Banner>
            <Button type="button" variant="primary" shape="block" onClick={goHome}>
              Create a document
            </Button>
          </div>
        ) : (
          <form
            onSubmit={(event) => void handleRequestSubmit(event)}
            className="flex flex-col gap-3">
            <Select
              size="sm"
              label="Access level"
              aria-label="Requested access level"
              value={requestedRole}
              disabled={submitting}
              onChange={(val) => setRequestedRole(val as DocumentAccessRequestRole)}
              options={REQUEST_ROLE_OPTIONS}
            />
            <Textarea
              size="sm"
              label="Message (optional)"
              rows={2}
              maxLength={500}
              disabled={submitting}
              placeholder="Add a note for the owner…"
              value={message}
              onChange={(event) => setMessage(event.target.value)}
            />
            {errorMessage ? <Banner tone="error">{errorMessage}</Banner> : null}
            <Button
              type="submit"
              variant="primary"
              shape="block"
              loading={submitting}
              disabled={submitting}>
              Request access
            </Button>
          </form>
        )}
      </PageCard>
      <GlobalDialog />
    </>
  )
}

export default PrivateDocumentGate
