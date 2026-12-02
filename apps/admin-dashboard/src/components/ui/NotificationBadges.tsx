import { LuApple, LuGlobe, LuMail, LuMailX, LuSmartphone } from 'react-icons/lu'

import { Tooltip } from './Tooltip'

export interface NotificationBadgesProps {
  web?: boolean
  ios?: boolean
  android?: boolean
  email?: boolean
  emailSuppressed?: boolean
}

const PUSH_CHANNELS = [
  {
    key: 'web',
    icon: LuGlobe,
    label: 'Web Push enabled',
    tone: 'bg-primary/15 text-[var(--primary-ink)]'
  },
  {
    key: 'ios',
    icon: LuApple,
    label: 'iOS Push enabled',
    tone: 'bg-secondary/15 text-[var(--success-ink)]'
  },
  {
    key: 'android',
    icon: LuSmartphone,
    label: 'Android Push enabled',
    tone: 'bg-warning/15 text-[var(--warning-ink)]'
  }
] as const

const EMAIL_ENABLED_BADGE = {
  key: 'email',
  icon: LuMail,
  label: 'Email enabled',
  tone: 'bg-info/15 text-[var(--info-ink)]'
} as const

const EMAIL_SUPPRESSED_BADGE = {
  key: 'email-suppressed',
  icon: LuMailX,
  label: 'Email suppressed (bounced)',
  tone: 'bg-error/15 text-[var(--error-ink)]'
} as const

/** Renders active notification channels and bounce-suppressed email state with Floating UI tooltips. */
export function NotificationBadges({
  web,
  ios,
  android,
  email,
  emailSuppressed
}: NotificationBadgesProps) {
  const active: Array<{
    key: string
    icon: typeof LuGlobe
    label: string
    tone: string
  }> = PUSH_CHANNELS.filter((ch) => (ch.key === 'web' ? web : ch.key === 'ios' ? ios : android))

  if (emailSuppressed) {
    active.push(EMAIL_SUPPRESSED_BADGE)
  } else if (email) {
    active.push(EMAIL_ENABLED_BADGE)
  }

  if (active.length === 0) {
    return <span className="text-base-content/60 text-xs">Off</span>
  }

  return (
    <div className="flex items-center gap-1">
      {active.map(({ key, icon: Icon, label, tone }) => (
        <Tooltip key={key} title={label}>
          <span
            role="img"
            aria-label={label}
            tabIndex={0}
            className={`rounded-field inline-flex h-6 w-6 items-center justify-center ${tone}`}>
            <Icon className="h-3.5 w-3.5" aria-hidden />
          </span>
        </Tooltip>
      ))}
    </div>
  )
}
