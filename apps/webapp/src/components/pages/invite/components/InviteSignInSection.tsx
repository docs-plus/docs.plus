import { signInWithOAuth } from '@api'
import { describeEmailLinkError, LINK_LIFETIME } from '@components/auth/signInErrors'
import * as toast from '@components/toast'
import { Banner } from '@components/ui/Banner'
import Button from '@components/ui/Button'
import { FieldHelp } from '@components/ui/FieldHelp'
import TextInput from '@components/ui/TextInput'
import { TextLink } from '@components/ui/TextLink'
import { supabaseClient } from '@utils/supabase'
import { type FormEvent, useEffect, useRef, useState } from 'react'
import { FcGoogle } from 'react-icons/fc'

const INVITE_RETURN_PATH = '/invite'
const RESEND_COOLDOWN_S = 60

function useSecondsLeft(until: number): number {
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

interface InviteSignInSectionProps {
  invitedEmail?: string
  selectAccount?: boolean
  inAppBrowser?: boolean
  /** Mirrors the stashed invite token for cross-tab magic-link returns right before OTP send. */
  onBeforeEmailSignIn: () => void
}

/** Inline Google + email magic-link controls for signed-out invite acceptance (at most one primary CTA). */
export function InviteSignInSection({
  invitedEmail,
  selectAccount = false,
  inAppBrowser = false,
  onBeforeEmailSignIn
}: InviteSignInSectionProps) {
  const [emailInput, setEmailInput] = useState(invitedEmail ?? '')
  const [emailError, setEmailError] = useState('')
  const [googleBusy, setGoogleBusy] = useState(false)
  const [emailBusy, setEmailBusy] = useState(false)
  const [emailSent, setEmailSent] = useState(false)
  const [sentNotice, setSentNotice] = useState('')
  const [resendAt, setResendAt] = useState(0)
  const backRef = useRef<HTMLButtonElement>(null)
  const resendIn = useSecondsLeft(resendAt)

  useEffect(() => {
    if (invitedEmail) {
      setEmailInput((prev) => (prev ? prev : invitedEmail))
    }
  }, [invitedEmail])

  const isAnyLoading = googleBusy || emailBusy

  const handleGoogleSignIn = async () => {
    setGoogleBusy(true)
    try {
      const redirectUrl = new URL(INVITE_RETURN_PATH, window.location.origin)
      const queryParams: Record<string, string> = {}
      if (invitedEmail) queryParams.login_hint = invitedEmail
      if (selectAccount) queryParams.prompt = 'select_account'

      const { error } = await signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: redirectUrl.href,
          ...(Object.keys(queryParams).length > 0 ? { queryParams } : {}),
          scopes:
            'https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile'
        }
      })
      if (error) {
        toast.Error('Could not start Google sign-in. Please try again.')
        setGoogleBusy(false)
      }
    } catch {
      toast.Error("Couldn't start Google sign-in. Check your connection and try again.")
      setGoogleBusy(false)
    }
  }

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
    } catch {
      return true
    }
  }

  const sendMagicLink = async (email: string): Promise<boolean> => {
    onBeforeEmailSignIn()

    const redirectBase =
      process.env.NEXT_PUBLIC_SUPABASE_OTP_EMAIL_REDIRECT || window.location.origin
    const target = new URL(INVITE_RETURN_PATH, redirectBase)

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

    const problem = describeEmailLinkError(error)
    if (problem.retryInSeconds) {
      setEmailError('')
      setSentNotice(problem.message)
      setResendAt(Date.now() + problem.retryInSeconds * 1000)
      setEmailSent(true)
      return false
    }
    setEmailError(problem.message)
    return false
  }

  const handleSubmitEmail = async (e: FormEvent) => {
    e.preventDefault()
    const email = emailInput.trim()
    if (!email) {
      setEmailError('Enter your email.')
      return
    }

    setEmailBusy(true)
    try {
      if (!(await looksDeliverable(email))) {
        setEmailError('Enter a valid email. Check the spelling after the @.')
        return
      }
      await sendMagicLink(email)
    } finally {
      setEmailBusy(false)
    }
  }

  const handleResend = async () => {
    setEmailBusy(true)
    try {
      if (await sendMagicLink(emailInput.trim())) {
        toast.Success('New link sent. Check your inbox.')
      }
    } finally {
      setEmailBusy(false)
      backRef.current?.focus()
    }
  }

  if (emailSent) {
    return (
      <div className="flex flex-col gap-4" role="status">
        <div className="flex flex-col gap-1">
          <h2 className="text-base-content text-base font-semibold">Check your email</h2>
          <p className="text-base-content/70 text-sm">
            We sent a sign-in link to{' '}
            <span className="text-base-content font-semibold [overflow-wrap:anywhere]">
              {emailInput.trim()}
            </span>
            .
          </p>
        </div>
        {sentNotice ? <Banner tone="info">{sentNotice}</Banner> : null}
        <ul className="text-base-content/70 flex list-disc flex-col gap-1 ps-5 text-sm">
          <li>The link works once, for {LINK_LIFETIME}.</li>
          <li>After you sign in, you will return here to join the document.</li>
          <li>No email after a minute? Check your spam folder.</li>
        </ul>
        {emailError ? (
          <FieldHelp error role="alert">
            {emailError}
          </FieldHelp>
        ) : null}
        <Button
          shape="block"
          onClick={handleResend}
          loading={emailBusy}
          disabled={emailBusy || resendIn > 0}>
          {resendIn > 0 ? `Send a new link in ${resendIn} s` : 'Send a new link'}
        </Button>
        <div className="self-start">
          <Button
            ref={backRef}
            variant="quiet"
            onClick={() => {
              if (emailBusy) return
              setEmailSent(false)
              setSentNotice('')
              setEmailError('')
            }}
            aria-disabled={emailBusy || undefined}
            autoFocus>
            Use a different email
          </Button>
        </div>
      </div>
    )
  }

  const googleButton = (
    <Button
      shape="block"
      className="border-google-stroke focus-visible:outline-primary font-medium [--btn-color:var(--color-google-fill)] [--btn-fg:var(--color-google-ink)]"
      onClick={handleGoogleSignIn}
      loading={googleBusy}
      disabled={isAnyLoading}
      startIcon={<FcGoogle className="size-[18px]" aria-hidden />}>
      Continue with Google
    </Button>
  )

  const emailForm = (
    <form onSubmit={handleSubmitEmail} className="flex flex-col gap-4">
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
        className="text-base"
        value={emailInput}
        onChange={(e) => setEmailInput(e.target.value)}
        disabled={isAnyLoading}
        error={Boolean(emailError)}
        helperText={emailError || 'We will email you a sign-in link. No password.'}
      />
      <Button
        variant="primary"
        shape="block"
        loading={emailBusy}
        disabled={isAnyLoading}
        type="submit">
        Send magic link
      </Button>
    </form>
  )

  return (
    <div className="flex flex-col gap-4">
      {inAppBrowser ? (
        <>
          <Banner tone="info" role="note">
            Use the email link below — Google blocks sign-in inside in-app browsers.
          </Banner>
          {emailForm}
          <hr className="border-base-300" />
          {googleButton}
        </>
      ) : (
        <>
          {googleButton}
          <hr className="border-base-300" />
          {emailForm}
        </>
      )}
      <p className="text-meta text-base-content/60">
        By continuing you accept the <TextLink href="/terms">Terms</TextLink> and{' '}
        <TextLink href="/privacy">Privacy</TextLink>. Emails about documents you take part in can be
        changed in Settings or turned off in one click.
      </p>
    </div>
  )
}
