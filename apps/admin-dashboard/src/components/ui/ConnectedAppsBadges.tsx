import {
  connectedAppKey,
  type ConnectedAppsView,
  formatConnectedAppOrigins
} from '@/lib/adminConnectedApps'

import { Tooltip } from './Tooltip'

export interface ConnectedAppsBadgesProps {
  view: ConnectedAppsView
  variant?: 'badges' | 'list'
}

/** Renders a user's live OAuth grants as compact table badges or a detailed drawer list. */
export function ConnectedAppsBadges({ view, variant = 'badges' }: ConnectedAppsBadgesProps) {
  if (view.kind === 'loading') {
    return <div className="skeleton h-5 w-16" aria-label="Loading connected apps" />
  }

  if (view.kind === 'error') {
    return <span className="block text-xs text-[var(--error-ink)]">Could not load</span>
  }

  if (view.kind === 'unavailable') {
    return <span className="text-base-content/60 block text-xs">Not available</span>
  }

  if (view.kind === 'none') {
    return <span className="text-base-content/60 block text-xs">None</span>
  }

  if (variant === 'list') {
    return (
      <ul className="divide-base-300/70 border-base-300 rounded-field divide-y border text-xs">
        {view.apps.map((app, index) => (
          <li key={`${connectedAppKey(app)}-${index}`} className="space-y-0.5 px-3 py-2">
            <div className="truncate font-medium">
              <bdi>{app.name}</bdi>
            </div>
            <div className="text-base-content/60 break-all">
              {formatConnectedAppOrigins(app.origins)}
            </div>
          </li>
        ))}
      </ul>
    )
  }

  return (
    <div className="flex flex-wrap items-center gap-1">
      {view.apps.map((app, index) => {
        const originsText = formatConnectedAppOrigins(app.origins)
        return (
          <Tooltip
            key={`${connectedAppKey(app)}-${index}`}
            title={originsText}
            placement="top"
            className="break-all">
            <span
              tabIndex={0}
              className="badge badge-ghost badge-sm focus-visible:ring-primary max-w-40 outline-none focus-visible:ring-2">
              <bdi className="min-w-0 truncate">{app.name}</bdi>
              <span className="sr-only"> ({originsText})</span>
            </span>
          </Tooltip>
        )
      })}
    </div>
  )
}
