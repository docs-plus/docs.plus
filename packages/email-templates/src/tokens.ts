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

  // History compare uses a light wash. Mail cannot mix colours, so these are the washes.
  addedWash: '#d1fae5',
  removedWash: '#fee2e2',
  // Close to History's base-content/70 on the wash; 6.2:1 on removedWash.
  removedInk: '#4b5563'
} as const

/** docsplus-dark email theme overrides (`@media (prefers-color-scheme: dark)`). */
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
  removedBg: '#450a0a',
  removedInk: '#fecaca'
} as const

export const SPACING = {
  xs: '4px',
  sm: '8px',
  md: '12px',
  lg: '16px',
  xl: '24px',
  xxl: '32px'
} as const

export const RADIUS = {
  md: '8px', // --radius-field
  lg: '10px' // --radius-box
} as const

// The app type stack (--font-sans); already email-safe. No double quotes:
// base.eta writes it raw into a style attribute.
export const FONT_STACK = 'Helvetica, Arial, sans-serif'
