import { replaceAppUrlThenNotifyHashChange } from '@components/pages/history/historyShareUrl'
import * as toast from '@components/toast'
import { captureUnknown } from '@utils/observability'
import { openInlineSignInDialog } from '@utils/openInlineSignInDialog'
import { supabaseClient } from '@utils/supabase'

import {
  describeCodeExchangeError,
  describeReturnErrorCode,
  describeTokenHashError
} from './signInErrors'

export const NEXT_HASH_PARAM = 'next_hash'

/**
 * Embedded social, messaging, and mail in-app WebViews where Google rejects OAuth with
 * `403 disallowed_useragent` (WhatsApp, Instagram, Facebook `FBAN`/`FBAV`/`FB_IAB`,
 * Line, Gmail, iOS Google Search App `GSA/`, Android WebView `; wv)`, Outlook/Office).
 */
const EMBEDDED_WEBVIEW_RE =
  /\bWhatsApp\b|\bInstagram\b|\bFBAN\b|\bFBAV\b|\bFB_IAB\b|\bLine\/|\bGmail\b|\bGSA\/|;\s*wv\)|\bOutlook\b|\bMicrosoft Office\b/i

export function isEmbeddedWebView(userAgent?: string): boolean {
  const ua = userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '')
  return EMBEDDED_WEBVIEW_RE.test(ua)
}

const ERROR_PARAMS = ['error', 'error_code', 'error_description']
const MAX_NEXT_HASH_LENGTH = 256
let codeChecked = false

const replaceUrl = (url: URL) =>
  window.history.replaceState(window.history.state, '', url.toString())

const capture = (error: unknown) => captureUnknown(error, { tags: { surface: 'auth-landing' } })

/**
 * Validates a target fragment carried across sign-in redirects (`#history?compare=since`,
 * `#settings?tab=notifications`, `#notifications`). Rejects auth tokens and control chars.
 */
export function sanitizeNextHash(raw: string | null | undefined): string {
  if (!raw) return ''
  const trimmed = raw.startsWith('#') ? raw.slice(1) : raw
  if (!trimmed || trimmed.length > MAX_NEXT_HASH_LENGTH) return ''
  if (/[\r\n\0]/.test(trimmed)) return ''
  if (/^(?:token_hash|access_token|refresh_token|error)=/i.test(trimmed)) return ''
  return trimmed
}

/**
 * Encodes a target URL's `#hash` fragment into `?next_hash=` and strips `#hash` so
 * OAuth callbacks and Supabase magic-link `#token_hash=` redirects never clobber it.
 */
export function encodeNextHashRedirect(targetInput: string, baseOrigin: string): URL {
  const target = new URL(targetInput, baseOrigin)
  const safeHash = sanitizeNextHash(target.hash)
  if (safeHash) {
    target.searchParams.set(NEXT_HASH_PARAM, safeHash)
  }
  target.hash = ''
  return target
}

/**
 * Moves `?next_hash=` back onto `url.hash` (unless `url.hash` already holds a non-auth fragment).
 * Always removes `next_hash` from the query string.
 */
export function restoreNextHashOnUrl(
  url: URL,
  options: { overwriteHash?: boolean } = {}
): { restoredHash: string; hadParam: boolean } {
  const hadParam = url.searchParams.has(NEXT_HASH_PARAM)
  const safeHash = sanitizeNextHash(url.searchParams.get(NEXT_HASH_PARAM))
  if (hadParam) {
    url.searchParams.delete(NEXT_HASH_PARAM)
  }
  if (safeHash && (options.overwriteHash || !sanitizeNextHash(url.hash))) {
    url.hash = safeHash
    return { restoredHash: `#${safeHash}`, hadParam }
  }
  return { restoredHash: '', hadParam }
}

/** One answer for every failed return. A reader already signed in gets a quiet note. */
async function explainFailedReturn(message: string): Promise<void> {
  const { data } = await supabaseClient.auth.getSession()
  if (data.session) {
    toast.Info("You're already signed in.")
    return
  }
  // It outlives the 5 s default, so a reader can follow the reason.
  toast.Error(message, {
    duration: 12_000,
    actionLabel: 'Sign in',
    onAction: () => openInlineSignInDialog()
  })
}

// The mail links back with `#token_hash=` (`packages/supabase/templates`). `verifyOtp`
// needs no PKCE verifier, so it works in any browser. Only this call spends the token.
async function signInWithTokenHash(tokenHash: string): Promise<void> {
  const { error } = await supabaseClient.auth.verifyOtp({ token_hash: tokenHash, type: 'email' })
  // A full load, as OAuth gives, so server props and deep-link params run signed in.
  if (!error) return window.location.reload()
  await explainFailedReturn(describeTokenHashError(error))
}

// supabase-js exchanges `?code=` itself, but strips it only on success and swallows the
// failure. `initialize()` is idempotent and resolves `{ error }`, so read the answer there.
async function explainFailedCodeExchange(): Promise<void> {
  const { error } = await supabaseClient.auth.initialize()
  if (!error) return
  capture(error)
  const url = new URL(window.location.href)
  url.searchParams.delete('code')
  replaceUrl(url)
  await explainFailedReturn(describeCodeExchangeError(error))
}

/**
 * Finishes or explains a return from sign-in: an email link's `#token_hash`, a PKCE
 * `?code=`, Auth's `?error_code=`, or a preserved `?next_hash=` fragment. `proxy.ts` never
 * runs on Next 15, so this is the only place that reads them. Each one-shot param leaves
 * the URL before any await.
 */
export function handleAuthLanding(): void {
  const url = new URL(window.location.href)

  const tokenHash = new URLSearchParams(url.hash.slice(1)).get('token_hash')
  if (tokenHash) {
    url.hash = ''
    restoreNextHashOnUrl(url, { overwriteHash: true })
    replaceUrl(url)
    signInWithTokenHash(tokenHash).catch(capture)
  } else if (url.searchParams.has(NEXT_HASH_PARAM)) {
    const { restoredHash } = restoreNextHashOnUrl(url)
    if (restoredHash) {
      replaceAppUrlThenNotifyHashChange(`${url.pathname}${url.search}${url.hash}`)
    } else {
      replaceUrl(url)
    }
  }

  const errorCode = url.searchParams.get('error_code')
  // /auth/error explains the same code on its own card.
  if (errorCode && url.pathname !== '/auth/error') {
    ERROR_PARAMS.forEach((key) => url.searchParams.delete(key))
    replaceUrl(url)
    explainFailedReturn(describeReturnErrorCode(errorCode)).catch(capture)
  }

  if (!codeChecked && url.searchParams.has('code')) {
    codeChecked = true
    explainFailedCodeExchange().catch(capture)
  }
}
