import { signInWithOAuth } from '@api'
import { PageCardIdentity, PageCardIdentityRow } from '@components/PageCard'
import * as toast from '@components/toast'
import { Avatar } from '@components/ui/Avatar'
import { Banner } from '@components/ui/Banner'
import Button from '@components/ui/Button'
import { FieldHelp } from '@components/ui/FieldHelp'
import TextInput from '@components/ui/TextInput'
import { TextLink } from '@components/ui/TextLink'
import { supabaseClient } from '@utils/supabase'
import { twMerge } from '@utils/twMerge'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { FcGoogle } from 'react-icons/fc'

import { encodeNextHashRedirect, isEmbeddedWebView } from './authLanding'
import {
  forgetSignedInAccount,
  type LastSignedInAccount,
  readSignedInAccount
} from './lastSignedInAccount'
import { describeEmailLinkError, LINK_LIFETIME } from './signInErrors'

/** Sits below the sign-in actions on both hosts. Notification mail is on by default for new accounts. */
function SignInLegalNote() {
  return (
    <p className="text-meta text-base-content/60">
      By continuing you accept the <TextLink href="/terms">Terms</TextLink> and{' '}
      <TextLink href="/privacy">Privacy</TextLink>. Emails about documents you take part in can be
      changed in Settings or turned off in one click.
    </p>
  )
}

/** Production Auth refuses a second link to one address inside this window. */
const RESEND_COOLDOWN_S = 60

/** Seconds left until `until` (epoch ms), ticking once a second while above zero. */
function useSecondsLeft(until: number) {
  // The clock is read at render, so a new `until` counts from the real now.
  const [, setTick] = useState(0)
  const left = Math.max(0, Math.ceil((until - Date.now()) / 1000))
  useEffect(() => {
    if (until <= Date.now()) return
    const id = window.setInterval(() => {
      setTick((n) => n + 1)
      if (Date.now() >= until) window.clearInterval(id)
    }, 1000)
    return () => window.clearInterval(id)
  }, [until])
  return left
}

/** What a host frames: the dialog puts `back` in its footer strip, the sheet in its body. */
interface SignInParts {
  sent: boolean
  title: string
  description?: ReactNode
  body?: ReactNode
  back?: ReactNode
}

interface SignInFormProps {
  /** Post-auth return URL (pathname+search+hash); the OAuth and email-link sign-ins land here. */
  returnTo?: string
  /** Sheet host: taller touch targets for the buttons and the field. */
  touch?: boolean
  /** Pre-filled email address and OAuth `login_hint` (e.g. direct email invites). */
  initialEmail?: string
  /** Pass `prompt=select_account` on Google OAuth (e.g. after switching accounts). */
  promptSelectAccount?: boolean
  /** Omit the remembered last-signed-in account card and its `login_hint`. */
  hideRememberedAccount?: boolean
  /** Runs right before `signInWithOtp` (e.g. cross-tab invite token mirroring). */
  onBeforeEmailSignIn?: () => void
  /** Overrides the second bullet in the post-send checklist. */
  sentFollowUpText?: string
  children: (parts: SignInParts) => ReactNode
}

const SignInForm = ({
  returnTo,
  touch = false,
  initialEmail,
  promptSelectAccount = false,
  hideRememberedAccount = false,
  onBeforeEmailSignIn,
  sentFollowUpText = 'It signs you in wherever it opens, even inside your mail app.',
  children
}: SignInFormProps) => {
  const [magicLinkEmail, setMagicLinkEmail] = useState(initialEmail ?? '')
  const [emailError, setEmailError] = useState('')
  const [googleBusy, setGoogleBusy] = useState(false)
  const [emailBusy, setEmailBusy] = useState(false)
  const [emailSent, setEmailSent] = useState(false)
  const [focusEmail, setFocusEmail] = useState(false)
  // Set when Auth refused a send because a link to this address just left.
  const [sentNotice, setSentNotice] = useState('')
  const [resendAt, setResendAt] = useState(0)
  // A busy button drops focus, so a resend hands it here instead of to `body`.
  const backRef = useRef<HTMLButtonElement>(null)
  const resendIn = useSecondsLeft(resendAt)
  // Read after mount, never during render: localStorage and navigator.userAgent differ on SSR.
  const [lastAccount, setLastAccount] = useState<LastSignedInAccount | null>(null)
  const [inEmbeddedWebView, setInEmbeddedWebView] = useState(false)
  useEffect(() => {
    setLastAccount(hideRememberedAccount ? null : readSignedInAccount())
    setInEmbeddedWebView(isEmbeddedWebView())
  }, [hideRememberedAccount])

  useEffect(() => {
    if (initialEmail) {
      setMagicLinkEmail((prev) => (prev ? prev : initialEmail))
    }
  }, [initialEmail])

  const useAnotherAccount = () => {
    forgetSignedInAccount()
    setLastAccount(null)
  }

  const returnToEmailStep = () => {
    // A resend in flight would land after this and mark the new address as sent.
    if (emailBusy) return
    setFocusEmail(true)
    setEmailSent(false)
    setSentNotice('')
    setEmailError('')
  }

  const isAnyLoading = googleBusy || emailBusy

  const resolveReturnTarget = () =>
    returnTo ?? `${window.location.pathname}${window.location.search}${window.location.hash}`

  const handleGoogleSignIn = async () => {
    // Full-tab only. Never `prompt: 'consent'` — that forces Google's
    // passkey challenge on every click.
    setGoogleBusy(true)

    try {
      const authCallbackURL = encodeNextHashRedirect(resolveReturnTarget(), window.location.origin)
      const queryParams: Record<string, string> = {}
      const loginHint = initialEmail ?? (!hideRememberedAccount ? lastAccount?.email : undefined)
      if (loginHint) queryParams.login_hint = loginHint
      if (promptSelectAccount) queryParams.prompt = 'select_account'

      const { error } = await signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: authCallbackURL.href,
          ...(Object.keys(queryParams).length > 0 ? { queryParams } : {}),
          scopes:
            'https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile'
        }
      })
      if (error) {
        toast.Error('Could not start Google sign-in. Please try again.')
        setGoogleBusy(false)
      }
    } catch (error) {
      console.error('Authentication error:', error)
      toast.Error("Couldn't start Google sign-in. Check your connection and try again.")
      setGoogleBusy(false)
    }
  }

  /** One send for the first link and every resend; it owns the result state. True when a new link left. */
  const sendLink = async (email: string): Promise<boolean> => {
    onBeforeEmailSignIn?.()
    // Preserve deep-link params and target `#hash` via `next_hash` because the mail appends `#token_hash=`.
    const redirectBase =
      process.env.NEXT_PUBLIC_SUPABASE_OTP_EMAIL_REDIRECT || window.location.origin
    const target = encodeNextHashRedirect(resolveReturnTarget(), redirectBase)

    let error: unknown
    try {
      ;({ error } = await supabaseClient.auth.signInWithOtp({
        email,
        options: { emailRedirectTo: target.href }
      }))
    } catch (thrown) {
      error = thrown
    }
    if (!error) {
      setEmailError('')
      setSentNotice('')
      setResendAt(Date.now() + RESEND_COOLDOWN_S * 1000)
      setEmailSent(true)
      return true
    }

    console.warn('Sign-in link send failed:', error)
    const problem = describeEmailLinkError(error)
    if (problem.retryInSeconds) {
      // A link to this address left moments ago: show it as sent and count down.
      setEmailError('')
      setSentNotice(problem.message)
      setResendAt(Date.now() + problem.retryInSeconds * 1000)
      setEmailSent(true)
      return false
    }
    setEmailError(problem.message)
    return false
  }

  /** The house regex and an MX check; a failed check never blocks sign-in. */
  const looksDeliverable = async (email: string): Promise<boolean> => {
    const apiBase = process.env.NEXT_PUBLIC_RESTAPI_URL?.replace(/\/+$/, '')
    if (!apiBase) return true
    try {
      const res = await fetch(`${apiBase}/email/validate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email })
      })
      if (!res.ok) return true
      const data = (await res.json()) as { isValid?: boolean }
      return data.isValid !== false
    } catch (error) {
      console.warn('Email check failed:', error)
      return true
    }
  }

  const handleSignInWithEmail = async (e: React.FormEvent) => {
    e.preventDefault()

    const email = magicLinkEmail.trim()
    if (email.length === 0) {
      setEmailError('Enter your email.')
      return
    }

    setEmailBusy(true)
    try {
      if (!(await looksDeliverable(email))) {
        setEmailError('Enter a valid email. Check the spelling after the @.')
        return
      }
      await sendLink(email)
    } finally {
      setEmailBusy(false)
    }
  }

  const handleResend = async () => {
    setEmailBusy(true)
    try {
      if (await sendLink(magicLinkEmail.trim())) toast.Success('New link sent. Check your inbox.')
    } finally {
      setEmailBusy(false)
      backRef.current?.focus()
    }
  }

  const buttonHeight = touch ? 'min-h-12' : undefined

  if (emailSent) {
    return children({
      sent: true,
      title: 'Check your email',
      description: (
        <>
          We sent a sign-in link to{' '}
          <span className="text-base-content font-semibold [overflow-wrap:anywhere]">
            {magicLinkEmail.trim()}
          </span>
          .
        </>
      ),
      body: (
        <>
          {sentNotice ? <Banner tone="info">{sentNotice}</Banner> : null}
          <ul className="text-base-content/70 flex list-disc flex-col gap-1 ps-5 text-sm">
            <li>The link works once, for {LINK_LIFETIME}.</li>
            <li>{sentFollowUpText}</li>
            <li>No email after a minute? Check your spam folder.</li>
          </ul>
          {emailError ? (
            <FieldHelp error role="alert">
              {emailError}
            </FieldHelp>
          ) : null}
          <Button
            shape="block"
            className={buttonHeight}
            onClick={handleResend}
            loading={emailBusy}
            disabled={emailBusy || resendIn > 0}>
            {resendIn > 0 ? `Send a new link in ${resendIn} s` : 'Send a new link'}
          </Button>
        </>
      ),
      // The pressed Send button unmounts here; without this, focus falls to `body`.
      back: (
        <Button
          ref={backRef}
          variant="quiet"
          onClick={returnToEmailStep}
          aria-disabled={emailBusy || undefined}
          autoFocus>
          Use a different email
        </Button>
      )
    })
  }

  // Google's own colours ride daisyUI's `--btn-*` vars, so its hover and disabled
  // states still apply; a `bg-*` utility would beat both.
  const googleSignInButton = (
    <Button
      shape="block"
      className={twMerge(
        'border-google-stroke focus-visible:outline-primary font-medium [--btn-color:var(--color-google-fill)] [--btn-fg:var(--color-google-ink)]',
        buttonHeight
      )}
      onClick={handleGoogleSignIn}
      loading={googleBusy}
      disabled={isAnyLoading}
      startIcon={<FcGoogle className="size-[18px]" aria-hidden />}>
      Continue with Google
    </Button>
  )

  const magicLinkForm = (
    <form onSubmit={handleSignInWithEmail} className="flex flex-col gap-4">
      <TextInput
        label="Email"
        labelPosition="above"
        type="email"
        inputMode="email"
        enterKeyHint="send"
        name="email"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        placeholder="mail@site.com"
        autoComplete="username"
        autoFocus={focusEmail}
        // 16px text stops iOS Safari zooming on focus; iPadOS gets this dialog too.
        className={twMerge('text-base', touch && 'min-h-11')}
        value={magicLinkEmail}
        onChange={(e) => setMagicLinkEmail(e.target.value)}
        disabled={isAnyLoading}
        error={Boolean(emailError)}
        helperText={emailError || 'We will email you a sign-in link. No password.'}
      />

      <Button
        variant="primary"
        shape="block"
        className={buttonHeight}
        loading={emailBusy}
        disabled={isAnyLoading}
        type="submit">
        Send magic link
      </Button>
    </form>
  )

  return children({
    sent: false,
    title: 'Sign in',
    body: (
      <>
        {!hideRememberedAccount && lastAccount ? (
          <PageCardIdentity>
            <PageCardIdentityRow
              leading={
                <Avatar
                  face={{
                    id: lastAccount.id,
                    avatar_url: lastAccount.avatarUrl,
                    avatar_updated_at: lastAccount.avatarUpdatedAt,
                    display_name: lastAccount.name
                  }}
                  alt=""
                  size="md"
                  edge="none"
                  clickable={false}
                  className="shrink-0"
                />
              }
              name={<bdi>{lastAccount.name}</bdi>}
              meta={lastAccount.email}
              action={
                <Button variant="quiet" onClick={useAnotherAccount} disabled={isAnyLoading}>
                  Not you?
                </Button>
              }
            />
          </PageCardIdentity>
        ) : null}

        {inEmbeddedWebView ? (
          <>
            <Banner tone="info" role="note">
              Use the email link below — Google blocks sign-in inside in-app browsers.
            </Banner>
            {magicLinkForm}
            <hr className="border-base-300" />
            {googleSignInButton}
          </>
        ) : (
          <>
            {googleSignInButton}
            <hr className="border-base-300" />
            {magicLinkForm}
          </>
        )}
        <SignInLegalNote />
      </>
    )
  })
}

export default SignInForm
