import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'

import { fetchUserConnectedApps } from '@/services/api'
import type { UserConnectedApp, UserConnectedApps } from '@/types'

export const USER_CONNECTED_APPS_QUERY_KEY = ['admin', 'users', 'connected-apps'] as const

export interface ConnectedAppsQueryState {
  data: UserConnectedApps | undefined
  isPending: boolean
  isError: boolean
}

/** Fetches the admin connected-apps map and returns a referentially stable query state projection. */
export function useUserConnectedApps(options?: { enabled?: boolean }): ConnectedAppsQueryState {
  const { data, isPending, isError } = useQuery({
    queryKey: USER_CONNECTED_APPS_QUERY_KEY,
    queryFn: fetchUserConnectedApps,
    enabled: options?.enabled
  })
  return useMemo(() => ({ data, isPending, isError }), [data, isPending, isError])
}

export type ConnectedAppsView =
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'unavailable' }
  | { kind: 'none' }
  | { kind: 'apps'; apps: UserConnectedApp[] }

/** Projects the connected-apps map and query state into the five display states for one user. */
export function resolveUserConnectedApps(
  query: ConnectedAppsQueryState,
  userId: string | null | undefined
): ConnectedAppsView {
  // Keep earlier data visible if a background refetch fails.
  if (query.data) {
    if (!query.data.available) return { kind: 'unavailable' }
    const apps =
      userId && Object.hasOwn(query.data.users, userId) ? query.data.users[userId] : undefined
    return apps && apps.length > 0 ? { kind: 'apps', apps } : { kind: 'none' }
  }
  if (query.isError) return { kind: 'error' }
  if (query.isPending) return { kind: 'loading' }
  return { kind: 'none' }
}

/** Joins redirect origins for tooltips and screen-reader trust text. */
export function formatConnectedAppOrigins(origins: readonly string[]): string {
  return origins.length > 0 ? origins.join(', ') : 'No redirect origin'
}

/** Builds a stable key separating same-name apps with distinct origins. */
export function connectedAppKey(app: UserConnectedApp): string {
  return `${app.name}\0${app.origins.join(',')}`
}
