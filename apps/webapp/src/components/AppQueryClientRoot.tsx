import { FloatingTree } from '@floating-ui/react'
import { useProfileSync } from '@hooks/useProfileSync'
import { notifications } from '@services/notifications'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { getRoutePolicy } from '@utils/routePolicy'
import dynamic from 'next/dynamic'
import { useRouter } from 'next/router'
import { ReactNode, useEffect } from 'react'

// The gallery is closed at load, so its code loads after hydration. Accepted gap: it has no
// loader, so a failed chunk leaves the gallery unopenable. An error card here would show on
// every pad.
const ChatMediaGallery = dynamic(
  () =>
    import('@components/chatroom/components/ChatMediaGallery').then(
      (module) => module.ChatMediaGallery
    ),
  { ssr: false }
)

// Inside the provider but outside the document shell, because it runs on every route.
// Realtime topic subscription inside `useProfileSync` is gated on `documentShell` so Home
// opens zero WebSockets (`apps/webapp/CLAUDE.md:441`).
function ProfileSync({ documentShell }: { documentShell: boolean }) {
  useProfileSync({ documentShell })
  return null
}

interface AppQueryClientRootProps {
  children: ReactNode
  /** Persistent app-wide providers mounted outside the `documentShell` ternary so `/` <-> `/<slug>` never remounts them. */
  providers?: ReactNode
  queryClient: QueryClient
}

export function AppQueryClientRoot({ children, providers, queryClient }: AppQueryClientRootProps) {
  const router = useRouter()
  const { documentShell } = getRoutePolicy(router.pathname)

  useEffect(() => notifications.bindAppBadge(queryClient), [queryClient])

  return (
    <QueryClientProvider client={queryClient}>
      {providers}
      <ProfileSync documentShell={documentShell} />
      {documentShell ? (
        <>
          <ChatMediaGallery />
          <FloatingTree>{children}</FloatingTree>
        </>
      ) : (
        children
      )}
    </QueryClientProvider>
  )
}
