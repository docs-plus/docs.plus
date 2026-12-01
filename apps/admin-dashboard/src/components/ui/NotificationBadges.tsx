import { LuApple, LuGlobe, LuMail, LuSmartphone } from 'react-icons/lu'

import { Tooltip } from './Tooltip'

export interface NotificationBadgesProps {
  web?: boolean
  ios?: boolean
  android?: boolean
  email?: boolean
}

const CHANNELS = [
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
  },
  { key: 'email', icon: LuMail, label: 'Email enabled', tone: 'bg-info/15 text-[var(--info-ink)]' }
] as const

/** Renders only active notification channels with lightweight Floating UI tooltips. */
export function NotificationBadges({ web, ios, android, email }: NotificationBadgesProps) {
  const active = CHANNELS.filter((ch) =>
    ch.key === 'web' ? web : ch.key === 'ios' ? ios : ch.key === 'android' ? android : email
  )

  if (active.length === 0) {
    return <span className="text-base-content/50 text-xs">Off</span>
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
