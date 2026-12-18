export const APP_URL = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000'

export const API_URL = (
  process.env.NEXT_PUBLIC_API_URL ??
  (process.env.NODE_ENV === 'development' ? 'http://localhost:4000' : '')
)
  .trim()
  .replace(/\/+$/, '')

export interface ExternalOpsLink {
  label: string
  href: string
}

export const EXTERNAL_OPS_LINKS: ExternalOpsLink[] = [
  process.env.NEXT_PUBLIC_GRAFANA_URL
    ? { label: 'Grafana', href: process.env.NEXT_PUBLIC_GRAFANA_URL }
    : null,
  process.env.NEXT_PUBLIC_LOKI_URL
    ? { label: 'Loki Audit', href: process.env.NEXT_PUBLIC_LOKI_URL }
    : null,
  process.env.NEXT_PUBLIC_GLITCHTIP_URL
    ? { label: 'GlitchTip', href: process.env.NEXT_PUBLIC_GLITCHTIP_URL }
    : null
].filter((link): link is ExternalOpsLink => link !== null)
