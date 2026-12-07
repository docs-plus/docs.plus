// Embedded social, messaging, and mail WebViews where Google OAuth is blocked or unreliable.
const IN_APP_BROWSER_RE =
  /\bWhatsApp\b|\bInstagram\b|\bFBAN\b|\bFBAV\b|\bFB_IAB\b|\bLine\/|\bGmail\b|\bGSA\/|;\s*wv\)|\bOutlook\b|\bMicrosoft Office\b/i

/** True when the browser appears to be an embedded in-app WebView. */
export function isInAppBrowser(userAgent?: string): boolean {
  const ua = userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '')
  return IN_APP_BROWSER_RE.test(ua)
}
