/** Email clients ignore CSS variables — every value here is hardcoded hex. */

const DEFAULT_APP_URL = 'https://docs.plus'

function normalizeAppUrl(value?: string): string {
  if (!value) return ''
  const trimmed = value.trim()
  let end = trimmed.length
  while (end > 0 && trimmed.charCodeAt(end - 1) === 47) end -= 1
  return trimmed.slice(0, end)
}

export const APP_NAME = 'docs.plus'
export const APP_URL =
  normalizeAppUrl(process.env.NEXT_PUBLIC_APP_URL) ||
  normalizeAppUrl(process.env.APP_URL) ||
  DEFAULT_APP_URL

export const LEGAL_OPERATOR = 'Newspeak House'
export const LEGAL_POSTAL_ADDRESS = '133-135 Bethnal Green Road, London E2 7DG, UK'
export const LEGAL_REASON = 'You participated in this document'

export function resolveAppUrl(appUrl?: string): string {
  return normalizeAppUrl(appUrl) || APP_URL
}

export const COLORS = {
  primary: '#1a73e8', // --color-primary (docs blue, buttons & accents)
  primaryInk: '#155cc0', // AA 6.0:1 text link color on light grounds

  text: '#0f172a', // --color-base-content
  textMuted: '#475569', // secondary body copy (7.58:1 on white, 6.6:1 on padWell)
  // Footer and meta lines: at least 4.54:1 on every ground, down to padWell.
  textMeta: '#636a76',

  borderLight: '#eef1f6', // code chips / tag surface
  codeInk: '#334155',

  background: '#f8fafc', // inner subcards
  padWell: '#eef1f6', // base-200, the pad workspace well
  sheetBorder: '#dce3ed', // base-300, the document sheet edge

  white: '#ffffff',
  success: '#16a34a', // --color-success
  error: '#dc2626', // --color-error (unread badge & error ink)

  // History compare uses a light wash. Mail cannot mix colours, so these are fixed hex pairs.
  addedWash: '#d1fae5',
  addedInk: '#064e3b', // 8.57:1 on addedWash
  addedCalloutBg: '#f0fdf4',
  addedPillBg: '#dcfce7',
  addedPillInk: '#166534', // 6.49:1 on addedPillBg
  removedWash: '#fee2e2',
  removedInk: '#7f1d1d', // 8.20:1 on removedWash
  removedCalloutBg: '#fef2f2',
  removedPillInk: '#991b1b' // 6.80:1 on removedWash
} as const

/** docsplus-dark email theme overrides (`@media (prefers-color-scheme: dark)` and Outlook). */
export const DARK_COLORS = {
  well: '#070d18',
  sheet: '#0b1220',
  subcard: '#0f172a',
  border: '#2d3f57',
  text: '#e5e7eb',
  muted: '#94a3b8',
  primary: '#6ea8ff',
  primaryContent: '#0b1220',
  codeBg: '#1e293b',
  codeInk: '#cbd5e1',
  addedBg: '#14532d',
  addedInk: '#dcfce7',
  addedBorder: '#22c55e',
  addedCalloutBg: '#0c1f17',
  removedBg: '#450a0a',
  removedInk: '#fecaca',
  removedBorder: '#f87171',
  removedCalloutBg: '#231115',
  removedCalloutInk: '#cbd5e1'
} as const

export const RADIUS = {
  md: '8px', // --radius-field
  lg: '10px' // --radius-box
} as const

// The app type stack (--font-sans); already email-safe. No double quotes:
// base.eta writes it raw into a style attribute.
export const FONT_STACK = 'Helvetica, Arial, sans-serif'
