import { QueryClient, QueryClientContext } from '@tanstack/react-query'
import { useContext, useRef } from 'react'

export interface OptionalQueryClientResult {
  /** Context `QueryClient` when inside a provider, otherwise a non-caching fallback (`gcTime: 0`). */
  queryClient: QueryClient
  /** Context `QueryClient`, or `undefined` outside a `QueryClientProvider`. */
  contextClient: QueryClient | undefined
  /** `true` when mounted inside a `QueryClientProvider`. */
  hasProvider: boolean
}

/**
 * Lets React Query hooks render safely outside a `QueryClientProvider` (e.g. unit tests
 * or isolated surfaces) while gating live fetches on `hasProvider`.
 */
export function useOptionalQueryClient(): OptionalQueryClientResult {
  const contextClient = useContext(QueryClientContext)
  const fallbackClientRef = useRef<QueryClient | null>(null)
  const queryClient =
    contextClient ??
    (fallbackClientRef.current ??= new QueryClient({
      defaultOptions: { queries: { gcTime: 0 }, mutations: { gcTime: 0 } }
    }))

  return {
    queryClient,
    contextClient,
    hasProvider: Boolean(contextClient)
  }
}
